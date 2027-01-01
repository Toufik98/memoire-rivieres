"""Station vidée par le producteur : sa copie en service reste, les autres avancent, et cela se voit."""
import json
import shutil
from datetime import date, timedelta

import pytest
from conftest import API, BOURBRE, LAY, NOW, Producer, settings
from fastapi.testclient import TestClient

from app import features, importer
from app.main import app

WEEK = NOW + timedelta(days=7)
PUBLISHED = "2027-01-02T00:00:00Z"


@pytest.fixture(scope="module")
def pair():
    """Le Lay entier et la Bourbre depuis 1990, pour des essais courts."""
    producer = Producer(LAY, BOURBRE)
    producer.original[BOURBRE] = [row for row in producer.original[BOURBRE] if row["date_obs_elab"] >= "1990"]
    producer.reset()
    yield producer
    producer.server.shutdown()
    producer.server.server_close()


@pytest.fixture(scope="module")
def ready(tmp_path_factory, pair):
    folder = tmp_path_factory.mktemp("pair")
    with pytest.MonkeyPatch.context() as patch:
        settings(patch, pair)
        importer.publish(folder, NOW)
    return folder


@pytest.fixture
def producer(pair, monkeypatch):
    """Une semaine plus tard, la Bourbre a une valeur révisée."""
    pair.reset()
    settings(monkeypatch, pair)
    revise(pair, BOURBRE, lambda day: day == "2022-08-15", 777.0)
    return pair


@pytest.fixture
def served(data, producer, ready, monkeypatch):
    shutil.copytree(ready, data, symlinks=True, dirs_exist_ok=True)
    monkeypatch.setattr(features, "now", lambda: WEEK)
    return data


def revise(producer, code, chosen, flow=None):
    for row in producer.rows[code]:
        if chosen(row["date_obs_elab"]):
            row |= {"resultat_obs_elab": flow, "date_prod": PUBLISHED}


def read(path):
    return TestClient(app).get(f"{API}{path}").json()


def files(data, code):
    return {path: (data / "current" / path).read_bytes() for path in (
        f"stations/{code}.json", f"landscapes/{code}.json", *(f"sources/{code}-{begin}.json.gz" for begin in (1800, 1960, 2000)))}


def revised(code=BOURBRE):
    return next(day["m3s"] for day in read(f"/stations/{code}/years/2022")["days"] if day["date"] == "2022-08-15")


YEAR, TOTAL, RECENT, OLD = "jours perdus en", "valeurs perdues sur", "référence 1991-2020", "référence 1971-2000"
# Jours perdus par le Lay, et motifs attendus.
EMPTIED = {
    "une année": (lambda day: day[:4] == "1990", [TOTAL, "365 jours perdus en 1990", OLD]),
    "31 jours d'une année": (lambda day: "2010-03-01" <= day <= "2010-03-31", ["31 jours perdus en 2010"]),
    "une tranche ancienne": (lambda day: "1960" <= day[:4] <= "1999", [TOTAL, YEAR, RECENT, OLD]),
    "la tranche récente": (lambda day: day >= "2000", [TOTAL, YEAR, RECENT, OLD]),
    "une valeur sur deux": (lambda day: day[-1] in "02468", [TOTAL, YEAR, RECENT, OLD]),
    "un jour par mois": (lambda day: day >= "2001" and day[-2:] == "15", [TOTAL]),
    "la station": (lambda day: True, [TOTAL, YEAR, RECENT, OLD]),
    # 60 jours en tout, 15 par an : seule la période de référence change d'état.
    "la référence": (lambda day: day[:4] in ("2012", "2014", "2016", "2018") and "08-01" <= day[5:] <= "08-15",
                     ["référence 1991-2020 : normal en service, partial dans la réponse"]),
}


@pytest.fixture(scope="module")
def lay(pair):
    """Lignes du Lay et son fichier préparé, tels que le premier import les a lus."""
    rows = {date.fromisoformat(row["date_obs_elab"]): (row["resultat_obs_elab"] and int(row["resultat_obs_elab"]), 16, 8, 20)
            for row in pair.original[LAY]}
    return rows, importer.prepare(rows, NOW)


def lost(lay, chosen, absent):
    """Motifs de refus quand ces jours perdent leur valeur, ou leur ligne."""
    rows, before = lay
    left = {day: row for day, row in rows.items() if not chosen(day.isoformat())}
    emptied = left if absent else left | {day: (None, 16, 8, 20) for day in rows.keys() - left.keys()}
    return importer.losses(before, emptied, importer.prepare(emptied, WEEK))


@pytest.mark.parametrize("absent", [False, True], ids=["valeurs vides", "lignes absentes"])
@pytest.mark.parametrize(("chosen", "reasons"), EMPTIED.values(), ids=EMPTIED)
def test_what_is_refused(lay, chosen, reasons, absent):
    found = lost(lay, chosen, absent)
    assert len(found) == len(reasons) and all(reason in text for reason, text in zip(reasons, found, strict=True)), found


def test_what_is_accepted(lay):
    """Trente jours invalidés dans une année, ou un jour par mois pendant dix ans."""
    assert lost(lay, lambda day: "2010-03-01" <= day <= "2010-03-30", False) == []
    assert lost(lay, lambda day: "1980" <= day[:4] <= "1989" and day[-2:] == "15", False) == []


@pytest.mark.parametrize("name", ["la station", "la référence"])
def test_emptied_station_is_refused(served, producer, capsys, name):
    before, stations = files(served, LAY), {s["code"]: s for s in read("/stations")}
    revise(producer, LAY, EMPTIED[name][0])
    importer.publish(served, WEEK)
    assert files(served, LAY) == before and {s["code"]: s for s in read("/stations")}[LAY] == stations[LAY]
    assert revised() == 0.777
    meta = read("/meta")
    assert meta["refused_stations"] == [{"code": LAY, "checked_at": "2026-12-31T11:00:00Z"}]
    assert meta["checked_at"] == "2027-01-07T11:00:00Z"
    journal = capsys.readouterr().err
    assert journal.count("\n") == 1 and f"{LAY} refusée" in journal and "2026-12-31" in journal
    assert ("panel" if name == "la station" else f"--accept {LAY}") in journal


def test_usual_changes_are_accepted(served, producer, capsys):
    """Trente jours invalidés, une valeur corrigée et un jour de plus : rien n'est refusé."""
    revise(producer, LAY, lambda day: "2010-03-01" <= day <= "2010-03-30")
    revise(producer, LAY, lambda day: day == "2022-08-15", 55.0)
    producer.rows[LAY].append(producer.rows[LAY][-1] | {"date_obs_elab": "2026-12-31", "date_prod": PUBLISHED})
    importer.publish(served, WEEK)
    meta = read("/meta")
    assert meta["refused_stations"] == [] and meta["checked_at"] == "2027-01-07T11:00:00Z" and revised(LAY) == 0.055
    assert not capsys.readouterr().err


def test_refusal_lasts_until_the_producer_is_back(served, producer):
    good = [dict(row) for row in producer.rows[LAY]]
    revise(producer, LAY, EMPTIED["une tranche ancienne"][0])
    for delay in (0, 7):
        importer.publish(served, WEEK + timedelta(days=delay))
        assert read("/meta")["refused_stations"] == [{"code": LAY, "checked_at": "2026-12-31T11:00:00Z"}]
    producer.rows[LAY] = [row | {"date_prod": "2027-01-15T00:00:00Z"} for row in good]
    importer.publish(served, WEEK + timedelta(days=14))
    assert read("/meta")["refused_stations"] == [] and read("/meta")["checked_at"] == "2027-01-21T11:00:00Z"


def test_refused_station_does_not_make_the_others_late(served, producer, monkeypatch):
    """Le retard compte depuis le dernier import réussi ; la station refusée garde sa propre date."""
    revise(producer, LAY, EMPTIED["la station"][0])
    importer.publish(served, WEEK)
    monkeypatch.setattr(features, "now", lambda: WEEK + timedelta(days=14))
    assert read("/meta")["stale"] is False and read("/meta")["refused_stations"][0]["checked_at"] == "2026-12-31T11:00:00Z"
    assert TestClient(app).get("/health").json()["data"]["extracted_at"] == read("/meta")["checked_at"].replace("Z", "+00:00")
    monkeypatch.setattr(features, "now", lambda: WEEK + timedelta(days=14, seconds=1))
    assert read("/meta")["stale"] is True and TestClient(app).get("/health").json()["data"]["stale"] is True


def test_refused_station_does_not_finish_the_year(served, producer):
    """2026 est finie pour la Bourbre, vérifiée en janvier, pas pour le Lay, vérifié en décembre."""
    revise(producer, LAY, EMPTIED["une année"][0])
    importer.publish(served, WEEK)
    assert read(f"/stations/{LAY}/years/2026")["summary"]["in_progress"] is True
    assert read(f"/stations/{BOURBRE}/years/2026")["summary"]["in_progress"] is False


def run(monkeypatch, *arguments):
    monkeypatch.setattr("sys.argv", ["importer", *arguments])
    importer.main()


def test_refusal_can_be_lifted(served, producer, monkeypatch, capsys):
    revise(producer, LAY, EMPTIED["une année"][0])
    run(monkeypatch)
    assert json.loads(capsys.readouterr().out)["refused"] == [LAY]
    run(monkeypatch, "--accept", LAY)
    assert json.loads(capsys.readouterr().out)["refused"] == [] and read("/meta")["refused_stations"] == []
    assert read(f"/stations/{LAY}/years/1990")["summary"]["filled"] == 0
    run(monkeypatch)  # la station acceptée sert maintenant de référence
    assert read("/meta")["refused_stations"] == []


def test_accepting_one_station_does_not_accept_the_others(served, producer, monkeypatch):
    revise(producer, LAY, EMPTIED["une année"][0])
    revise(producer, BOURBRE, EMPTIED["une année"][0])
    run(monkeypatch, "--accept", BOURBRE)
    assert [s["code"] for s in read("/meta")["refused_stations"]] == [LAY]


def test_accept_takes_several_known_stations(served, producer, monkeypatch):
    for code in (LAY, BOURBRE):
        revise(producer, code, EMPTIED["une année"][0])
    before = (served / "current").resolve()
    for arguments in ([], ["U251201001X"], [LAY, "ailleurs"]):
        with pytest.raises(SystemExit):
            run(monkeypatch, "--accept", *arguments)
    assert (served / "current").resolve() == before
    run(monkeypatch, "--accept", LAY, BOURBRE)
    assert read("/meta")["refused_stations"] == []


@pytest.mark.parametrize("accepted", [[], ["--accept", LAY]], ids=["import", "accept"])
def test_station_without_any_value_keeps_its_copy(served, producer, monkeypatch, capsys, accepted):
    """Rien à publier pour elle, même acceptée : elle ne bloque pas les autres, et le journal dit comment en sortir."""
    before = files(served, LAY)
    revise(producer, LAY, EMPTIED["la station"][0])
    run(monkeypatch, *accepted)
    assert files(served, LAY) == before and revised() == 0.777
    assert [s["code"] for s in read("/meta")["refused_stations"]] == [LAY]
    assert "panel" in capsys.readouterr().err


@pytest.mark.parametrize("accepted", [[], ["--accept", LAY]], ids=["import", "accept"])
def test_station_whose_rows_are_all_deleted(served, producer, monkeypatch, capsys, accepted):
    """Lignes effacées : aucune date de publication ne change. Les vieilles tranches en service ne comptent pas comme reçues."""
    before = files(served, LAY)
    producer.rows[LAY] = []
    run(monkeypatch, *accepted)
    assert files(served, LAY) == before and [s["code"] for s in read("/meta")["refused_stations"]] == [LAY]
    journal = capsys.readouterr().err
    assert "panel" in journal and "--accept" not in journal


def test_station_without_its_reference_can_be_accepted(served, producer, monkeypatch):
    """Il ne reste que 2021 à 2026 : pas de mois le plus bas, et l'import passe."""
    revise(producer, LAY, lambda day: day < "2021")
    run(monkeypatch, "--accept", LAY)
    found = {s["code"]: s for s in read("/stations")}
    assert read("/meta")["refused_stations"] == [] and found[LAY]["low_month"] is None
    assert sum(read("/meta")["findings"]["low_months"].values()) == 1
    assert read(f"/stations/{LAY}/years/2022")["reference"]["status"] == "disabled"


def test_accepting_does_not_lift_the_other_checks(served, producer, monkeypatch):
    before = (served / "current").resolve()
    revise(producer, LAY, lambda day: day == "2022-08-15", -1.0)
    with pytest.raises(ValueError, match="débit inattendu"):
        run(monkeypatch, "--accept", LAY)
    assert (served / "current").resolve() == before


def test_every_station_refused_is_a_failure(served, producer):
    """Rien à faire avancer : l'import échoue, et run-jobs le signale."""
    before = (served / "current").resolve()
    for code in (LAY, BOURBRE):
        revise(producer, code, EMPTIED["la tranche récente"][0])
    with pytest.raises(ValueError, match="toutes les stations"):
        importer.publish(served, WEEK)
    assert (served / "current").resolve() == before


def test_damaged_copy_is_never_kept(served, producer):
    """La copie à garder ne correspond plus à son empreinte : l'import s'arrête."""
    (served / f"current/sources/{LAY}-1800.json.gz").write_bytes(b"x")
    revise(producer, LAY, EMPTIED["une année"][0])
    with pytest.raises(ValueError, match="empreinte"):
        importer.publish(served, WEEK)


def test_snapshot_written_by_1_0_2(served, producer):
    """Sans date par station : celle de l'import vaut pour toutes."""
    file = served / "current/meta.json"
    old = json.loads(file.read_text())
    del old["station_checked_at"]
    file.write_text(json.dumps(old))
    assert read("/meta")["refused_stations"] == []
    revise(producer, LAY, EMPTIED["une année"][0])
    importer.publish(served, WEEK)
    assert read("/meta")["refused_stations"] == [{"code": LAY, "checked_at": "2026-12-31T11:00:00Z"}]


def test_emptied_source_is_refused_at_first_import(data, producer):
    """Rien en service à comparer : le nombre de valeurs compte, pas celui des lignes."""
    revise(producer, LAY, EMPTIED["une valeur sur deux"][0])
    revise(producer, BOURBRE, EMPTIED["une valeur sur deux"][0])
    with pytest.raises(ValueError, match="incomplète"):
        importer.publish(data, NOW)
