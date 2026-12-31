"""Les 26 stations, sur les réponses brutes déjà téléchargées : RAW_DIR=data/raw ANALYSE_DIR=analyse.

Ces fichiers ne sont pas dans Git. Sans eux, ces tests sont omis et test.sh l'écrit.
"""
import json
import os
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import NOW, REFERENCE
from fastapi.testclient import TestClient
from test_api import STATES
from test_importer import content

from app import importer
from app.main import app

pytestmark = pytest.mark.skipif(not os.environ.get("RAW_DIR"), reason="RAW_DIR absent : 26 stations non vérifiées")


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    folder = tmp_path_factory.mktemp("full")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("DATA_DIR", str(folder))
        patch.setenv("SOURCE_URL", f"file://{Path(os.environ['RAW_DIR']).resolve()}")
        importer.publish(folder, NOW)
        yield folder


@pytest.fixture(scope="module")
def results():
    return json.loads(Path(os.environ["ANALYSE_DIR"], "resultats.json").read_text())


def read(path):
    return TestClient(app).get(f"/api/v1{path}").json()


def test_b15_rows_and_keys(full):
    first = content(full / "current")
    assert importer.publish(full, NOW + timedelta(hours=1))["rows"] == 735_491
    meta = json.loads((full / "current/meta.json").read_text())
    assert meta["rows"] == meta["keys"] == 735_491 and meta["empty_rows"] == 2618 and meta["zero_days"] == 43
    assert content(full / "current") == first and not meta["sample"]


def test_reference_states(full):
    stations = {station["code"]: station["references"] for station in read("/stations")}
    expected = REFERENCE["etat_des_references"]["stations"]
    assert stations.keys() == expected.keys() and len(stations) == 26
    for code, references in expected.items():
        for ref, state in references.items():
            found = stations[code][ref]
            assert (found["status"], found["min_percent"], found["least_covered_date"]) == (
                STATES[state["etat"]], int(state["pct"]), state["date_la_moins_fournie"]), code


def test_stations_match_the_exploration(full, results):
    stations = {station["code"]: station for station in read("/stations")}
    for expected in results["stations"]:
        found = stations[expected["station"]]
        assert (found["filled_days"], found["gap_count"], found["complete_years"]) == (
            expected["jours"], expected["trous"], expected["annees_completes"])
        assert (found["longest_gap"] or {"days": 0})["days"] == expected["plus_long_trou_jours"]
    runs = {(code, run["from"], run["to"], run["m3s"]) for code, station in stations.items() for run in station["flat_runs"]}
    assert runs == {(run["station"], run["debut"], run["fin"], run["m3s"]) for run in results["valeurs_figees"]}


def test_findings(full, results):
    months, change = (finding["resultat"] for finding in results["constats"][1:])
    found = read("/meta")["findings"]
    # L'Oyapock, dont la référence 1991-2020 est désactivée, est écarté : parts publiées dans docs/donnees.md.
    assert found["lowest_summers"]["stations"] == 25 and [s["code"] for s in found["lowest_summers"]["excluded"]] == ["6020000101"]
    assert {s["code"] for s in read("/stations") if s["default_reference"] != "1991-2020"} == {"6020000101"}
    assert {s["year"]: s["percent"] for s in found["lowest_summers"]["years"]} == {1976: 52.5, 1990: 33.3, 2003: 31.2, 2022: 49.9}
    assert found["low_months"] == {"8": 11, "9": 13, "11": 2}
    stations = {station["code"]: station for station in read("/stations")}
    for row in months:
        assert (stations[row["station"]]["low_month"], stations[row["station"]]["high_month"]) == (row["mois_bas"], row["mois_haut"])
    assert (found["reference_change"]["stations"], found["reference_change"]["lower"]) == (24, 21)
    assert [found["reference_change"][key] for key in ("median_percent", "min_percent", "max_percent")] == [-11.8, -31.6, 7.1]
    for row in change:
        references = stations[row["station"]]["references"]
        assert references["1971-2000"]["june_to_september_median_m3s"] == pytest.approx(row["median_ete_1971_2000"], abs=0.00051)
        assert references["1991-2020"]["june_to_september_median_m3s"] == pytest.approx(row["median_ete_1991_2020"], abs=0.00051)
