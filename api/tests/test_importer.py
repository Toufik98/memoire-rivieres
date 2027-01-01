"""Import : contrat de Hub'Eau, répétition, reprise, source abîmée, bascule et retour en arrière. B15."""
import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import API, LAY, NOW, REFERENCE, settings
from fastapi.testclient import TestClient

from app import importer
from app.main import app


def content(folder: Path) -> dict[str, bytes]:
    return {str(file.relative_to(folder)): file.read_bytes() for file in folder.rglob("*")
            if file.is_file() and file.name != "meta.json"}


def meta(folder: Path) -> dict:
    return json.loads((folder / "current/meta.json").read_text())


@pytest.fixture(scope="module")
def ready(tmp_path_factory, lay):
    """Un import du Lay, fait une fois puis copié pour chaque test."""
    folder = tmp_path_factory.mktemp("lay")
    with pytest.MonkeyPatch.context() as patch:
        settings(patch, lay)
        importer.publish(folder, NOW)
    return folder


@pytest.fixture
def served(data, producer, ready):
    shutil.copytree(ready, data, symlinks=True, dirs_exist_ok=True)
    return data


def test_reads_every_page(data, producer, monkeypatch):
    """Le curseur renvoyé en http:// vers un autre nom n'est jamais suivi tel quel."""
    monkeypatch.setattr(importer, "PAGE", 5000)
    importer.publish(data, NOW)
    assert meta(data)["rows"] == meta(data)["keys"] == 21549 and meta(data)["empty_rows"] == 21549 - 20916
    assert [query["cursor"] for query in producer.requests if "cursor" in query] == ["5000", "10000", "5000"]
    assert {query["code_entite"] for query in producer.requests} == {LAY}
    assert {query["grandeur_hydro_elab"] for query in producer.requests} == {"QmnJ"}


def test_b15_twice(served, producer):
    """Deux imports de suite : mêmes fichiers. Les tranches anciennes sans nouveauté ne sont pas relues."""
    first, before = (served / "current").resolve(), content(served / "current")
    importer.publish(served, NOW + timedelta(hours=1))
    assert (served / "current").resolve() != first and content(served / "current") == before
    assert meta(served)["rows"] == meta(served)["keys"] == 21549 and meta(served)["checked_at"] == "2026-12-31T12:00:00+00:00"
    assert producer.full_reads() == 1 and [q["date_debut_prod"] for q in producer.requests if "date_debut_prod" in q] == ["2026-12-31"] * 2
    importer.publish(served, NOW + timedelta(days=14))
    assert len(list(served.glob("[0-9]*Z"))) == 2 and not list(served.glob("*.partial"))


def test_republished_slice_is_read_again(served, producer):
    row = next(row for row in producer.rows[LAY] if row["date_obs_elab"] == "1976-08-15")
    row |= {"resultat_obs_elab": 123.0, "date_prod": "2027-01-02T00:00:00Z"}
    url = f"{API}/stations/{LAY}/years/1976"
    client = TestClient(app)
    revision, etag = client.get(url).json()["revision"], client.get(url).headers["etag"]
    importer.publish(served, NOW + timedelta(days=7))
    assert producer.full_reads() == 2
    answer = client.get(url)
    assert next(d["m3s"] for d in answer.json()["days"] if d["date"] == "1976-08-15") == 0.123
    assert answer.json()["revision"] != revision and answer.headers["etag"] != etag


def test_everything_is_read_again_once_a_year(served, producer):
    """Une ligne retirée par le producteur ne se voit pas dans les dates de production."""
    importer.publish(served, NOW + timedelta(days=366))
    assert producer.full_reads() == 3


def test_damaged_slice_is_read_again(served, producer):
    (served / f"current/sources/{LAY}-1960.json.gz").write_bytes(b"x")
    importer.publish(served, NOW)
    assert producer.full_reads() == 2


def test_new_year(served):
    """2026 devient une année finie, sans que ses jours encore révisables soient cachés."""
    importer.publish(served, NOW + timedelta(days=7))
    summary = TestClient(app).get(f"{API}/stations/{LAY}/years/2026").json()["summary"]
    assert not summary["in_progress"] and summary["complete"] and summary["revisable"]


def test_short_outage_is_retried(data, producer):
    """Indisponible, trop d'appels, réponse coupée en route : trois essais par appel."""
    producer.failures = {1: 503, 2: 429, 4: "cut"}
    importer.publish(data, NOW)
    assert meta(data)["rows"] == 21549


@pytest.mark.parametrize("failure", [400, 403, 404, 500, 503])
def test_outage_keeps_the_snapshot(served, producer, failure):
    before, files = (served / "current").resolve(), content(served / "current")
    producer.failures = {"all": failure}
    with pytest.raises(OSError):
        importer.publish(served, NOW)
    assert len(producer.requests) == (1 if failure < 500 else 3)
    assert (served / "current").resolve() == before and content(before) == files and not list(served.glob("*.partial"))
    assert TestClient(app).get(f"{API}/stations/{LAY}/years/2022").status_code == 200


def test_b15_interrupted(served, producer, monkeypatch):
    """Coupé au milieu de l'écriture : l'ancien reste servi, et l'import suivant réussit."""
    before = (served / "current").resolve()

    def interrupted(*_):
        raise KeyboardInterrupt
    with monkeypatch.context() as patch:
        patch.setattr(importer, "landscape", interrupted)
        with pytest.raises(KeyboardInterrupt):
            importer.publish(served, NOW)
    assert (served / "current").resolve() == before and not list(served.glob("*.partial"))
    (served / "20270101T000000Z.partial").mkdir()  # laissé par une coupure de courant
    importer.publish(served, NOW)
    assert (served / "current").resolve() != before and not list(served.glob("*.partial"))


def change(**values):
    def edit(answer):
        if len(answer["data"]) > 5:
            answer["data"][5] = answer["data"][5] | values
        return answer
    return edit


def truncated(answer):
    return answer | {"data": answer["data"][:-1]}


def repeated(answer):
    return answer | {"data": answer["data"][:-1] + answer["data"][:1]}


def thousandth(answer):
    return answer | {"data": [r | {"resultat_obs_elab": r["resultat_obs_elab"] and float(round(r["resultat_obs_elab"] / 1000))}
                              for r in answer["data"]]}


BAD = {
    "ligne perdue": truncated, "clé en double": repeated, "autre unité": thousandth,
    "vide": lambda answer: answer | {"count": 0, "data": [], "next": None}, "autre forme": lambda answer: {"message": "maintenance"},
    "autre station": change(code_station="K418001010"), "série du site": change(code_station=None),
    "hors tranche": change(date_obs_elab="1950-01-01"), "date impossible": change(date_obs_elab="2021-02-29"),
    "négatif": change(resultat_obs_elab=-1.0), "décimales": change(resultat_obs_elab=1.5), "texte": change(resultat_obs_elab="12"),
    "sans statut": change(resultat_obs_elab=12.0, code_statut=None),
    "curseur sans fin": lambda answer: answer | {"count": answer["count"] and 50_000, "next": "http://x/?cursor=0"},
}


@pytest.mark.parametrize("edit", BAD.values(), ids=BAD)
def test_bad_source_keeps_the_snapshot(served, producer, edit):
    before = (served / "current").resolve()
    producer.edit = edit
    with pytest.raises(ValueError):
        importer.publish(served, NOW)
    assert (served / "current").resolve() == before and not list(served.glob("*.partial"))


def test_shrinking_station_is_refused(served, producer):
    """Plus de 1 % des valeurs disparaissent, sans autre station à faire avancer : on garde l'ancien instantané."""
    producer.rows[LAY] = producer.rows[LAY][:-300]
    with pytest.raises(ValueError, match="toutes les stations"):
        importer.publish(served, NOW)


def test_oversized_answer(data, producer, monkeypatch):
    monkeypatch.setattr(importer, "MAX_BYTES", 1000)
    with pytest.raises(ValueError, match="trop"):
        importer.publish(data, NOW)


def test_unknown_quality_code(data, producer):
    """Un code nouveau est gardé, nommé « unknown » et compté, jamais remplacé."""
    row = next(row for row in producer.rows[LAY] if row["date_obs_elab"] == "2020-01-06")
    row["code_methode"] = 77
    importer.publish(data, NOW)
    client = TestClient(app)
    assert client.get(f"{API}/stations/{LAY}/years/2020").json()["days"][5]["method"] == "unknown"
    assert ",77,unknown," in client.get(f"{API}/stations/{LAY}/export.csv?from=2020-01-06&to=2020-01-06").text
    assert meta(data)["unknown_codes"] == 1


def test_other_source_is_not_reused(served, producer, monkeypatch):
    """Passer de l'extrait à Hub'Eau relit tout."""
    monkeypatch.setenv("SOURCE_URL", "sample")
    importer.publish(served, NOW)
    producer.requests.clear()
    monkeypatch.setenv("SOURCE_URL", producer.url)
    importer.publish(served, NOW)
    assert producer.full_reads() == 3 and meta(served)["sample"] is False


def test_two_imports_wait_for_each_other(served):
    with ThreadPoolExecutor() as pool:
        assert [m["rows"] for m in pool.map(importer.publish, [served] * 2, [NOW] * 2)] == [21549] * 2
    assert len(list(served.glob("[0-9]*Z"))) == 2 and meta(served)["rows"] == 21549


def test_server_mode_writes_only_in_its_folder(served, monkeypatch):
    """Sur le serveur, run-jobs fournit un dossier vide et bascule lui-même."""
    before = (served / "current").resolve()
    target = served / "20270101T000000Z.partial"
    target.mkdir()
    monkeypatch.setenv("SNAPSHOT", str(target))
    monkeypatch.setattr("sys.argv", ["importer"])
    importer.main()
    assert (served / "current").resolve() == before
    assert {file.name for file in target.iterdir()} == {"landscapes", "meta.json", "sources", "stations", "stations.json"}


def test_restore(served):
    first = (served / "current").resolve().name
    importer.publish(served, NOW)
    second = (served / "current").resolve().name
    assert importer.restore(served) == first
    assert TestClient(app).get("/health").json()["data"]["snapshot"] == first
    for damage in (lambda file: file.write_bytes(b"x"), lambda file: file.unlink()):
        damage(served / second / f"landscapes/{LAY}.json")
        for name in (second, "20200101T000000Z", "../ailleurs"):
            with pytest.raises(SystemExit):
                importer.restore(served, name)
    assert (served / "current").resolve().name == first


def test_sample_matches_the_reference(imported):
    """Les comptes de l'exploration, obtenus par un autre programme."""
    station = json.loads((imported / "current/stations/U251201001.json").read_text())
    flows = station["flows"][(1991 - station["first_year"]) * 366:(2021 - station["first_year"]) * 366]
    filled = [flow for flow in flows if flow is not None]
    assert len(filled) == REFERENCE["jours_renseignes_1991_2020"]
    assert round(sum(filled) / len(filled) / 1000, 3) == REFERENCE["module_1991_2020_m3s"]
