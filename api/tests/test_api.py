"""Contrat de l'API et tests d'acceptation B2 à B9, B11, B12 sur l'extrait."""
import csv
import io
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import pytest
from conftest import API, BOURBRE, DOUBS, LAY, NOW, OYAPOCK, REFERENCE, RHONE, SAONE
from fastapi.testclient import TestClient

from app import features
from app.main import app

STATES = {"normale": "normal", "partielle": "partial", "désactivée": "disabled"}


def test_contract_example(day):
    """L'exemple de la définition produit, B1 et B2."""
    assert day(DOUBS, "2022-08-15") == {
        "date": "2022-08-15", "m3s": 8.688, "p10": 11.9964, "median": 22.4295, "p90": 98.3732,
        "class": "below_p10", "status": "validated", "method": "computed", "quality": "good"}
    assert day(DOUBS, "2022-08-16")["m3s"] == 8.813  # B12


def test_b2_thresholds(day):
    for ref, key in (("1991-2020", "seuils_m3s"), ("1971-2000", "seuils_1971_2000_m3s")):
        for mmdd, expected in REFERENCE[key].items():
            if mmdd != "donnees":
                found = day(DOUBS, f"2020-{mmdd}", ref)
                assert (found["p10"], found["median"], found["p90"]) == (expected["p10"], expected["mediane"], expected["p90"])


def test_b3_leap_day(get, day):
    found = day(DOUBS, "2020-02-29")
    assert found["m3s"] == 217.611 and found["class"] == "usual"
    ordinary = get(f"/stations/{DOUBS}/years/2022")
    assert len(ordinary["days"]) == ordinary["summary"]["days"] == 365 and "2022-02-29" not in {d["date"] for d in ordinary["days"]}
    # La coupe du 29 février ne contient que des années bissextiles.
    years = [entry["year"] for entry in get(f"/stations/{DOUBS}/dates/02-29")["years"]]
    assert years == list(range(1924, 2025, 4))


def test_b4_unit(get, client):
    """257 000 L/s font 257,0 m³/s : la source et la réponse sont comparées jour par jour."""
    from conftest import sample
    source = {row["date_obs_elab"]: row["resultat_obs_elab"] for row in sample(DOUBS)}
    assert 257_000.0 in source.values()
    for entry in get(f"/stations/{DOUBS}/years/2005")["days"]:
        assert round(entry["m3s"] * 1000) == source[entry["date"]]


def test_b5_summer_2022(get):
    summer = [d for d in get(f"/stations/{DOUBS}/years/2022")["days"] if "2022-06-01" <= d["date"] <= "2022-09-30"]
    assert len(summer) == REFERENCE["ete_2022"]["jours"] == 122
    assert sum(d["class"] == "below_p10" for d in summer) == REFERENCE["ete_2022"]["sous_p10"] == 76


def test_b6_reference_change(get):
    stations = {station["code"]: station for station in get("/stations")}
    references = stations[DOUBS]["references"]
    # Valeurs exactes ; la définition produit les arrondit à 28,528 et 29,395.
    assert references["1971-2000"]["june_to_september_median_m3s"] == 28.5275
    assert references["1991-2020"]["june_to_september_median_m3s"] == 29.3945
    answer = get(f"/stations/{DOUBS}/years/2022", ref="1971-2000")
    assert answer["reference"] == {"from": 1971, "to": 2000, "window_days": 15, "status": "normal", "min_percent": 100}
    # Le Lay : 82,22 % autour du 7 août en 1971-2000.
    assert stations[LAY]["references"]["1971-2000"] == {
        "status": "partial", "min_percent": 82, "least_covered_date": "08-07", "june_to_september_median_m3s": None}


def test_reference_states(get):
    """Règle du pilote, comparée aux attendus pour les six stations de l'extrait."""
    for station in get("/stations"):
        for ref, expected in REFERENCE["etat_des_references"]["stations"][station["code"]].items():
            found = station["references"][ref]
            assert found["status"] == STATES[expected["etat"]] and found["least_covered_date"] == expected["date_la_moins_fournie"]
            assert found["min_percent"] == int(expected["pct"])


def test_disabled_reference_gives_flows_without_comparison(get):
    """L'Oyapock n'a que 74 % des valeurs à une date de 1991-2020."""
    answer = get(f"/stations/{OYAPOCK}/years/2022", ref="1991-2020")
    assert answer["reference"]["status"] == "disabled" and answer["reference"]["min_percent"] == 74
    assert any(d["m3s"] for d in answer["days"])
    assert all(d[key] is None for d in answer["days"] for key in ("p10", "median", "p90", "class"))
    dates = get(f"/stations/{OYAPOCK}/dates/08-15", ref="1991-2020")
    assert dates["thresholds"] is None and all(entry["class"] is None for entry in dates["years"])


def test_default_reference(get):
    """Sans ref, chaque station s'ouvre sur sa première référence utilisable : l'interface n'a rien à deviner."""
    defaults = {station["code"]: station["default_reference"] for station in get("/stations")}
    assert defaults == dict.fromkeys(defaults, "1991-2020") | {OYAPOCK: "1971-2000"}
    for code, ref in defaults.items():
        for path in ("years/2000", "dates/08-15"):
            answer = get(f"/stations/{code}/{path}")
            assert answer == get(f"/stations/{code}/{path}", ref=ref) and answer["reference"]["status"] != "disabled"


def test_validation_state(get):
    """« Encore révisables » : année en cours et précédente. Avant, seulement le nombre de jours non validés."""
    def state(code, year):
        summary = get(f"/stations/{code}/years/{year}")["summary"]
        return summary["revisable"], summary["unvalidated_days"], summary["filled"] - summary["status_days"].get("validated", 0)
    found = {(code, year): state(code, year) for code in (DOUBS, SAONE, LAY, OYAPOCK) for year in range(1990, 2027)}
    assert all(unvalidated == expected for _, unvalidated, expected in found.values())
    assert not any(revisable for (_, year), (revisable, *_) in found.items() if year < 2025)
    assert all(revisable == (unvalidated > 0) for (_, year), (revisable, unvalidated, _) in found.items() if year == 2025)
    assert all(revisable for (_, year), (revisable, *_) in found.items() if year == 2026)
    assert found[OYAPOCK, 2022] == (False, 1, 1) and found[DOUBS, 2025] == (False, 0, 0)
    assert {revisable for (_, year), (revisable, *_) in found.items() if year == 2025} == {True, False}


def test_excluded_station_is_named(get):
    found = get("/meta")["findings"]["lowest_summers"]
    assert found["stations"] == 5 and found["excluded"] == [
        {"code": OYAPOCK, "name": "L'Oyapock à Saint-Georges [Saut Maripa]", "reason": "reference_disabled"}]


def test_b7_site_code(get):
    for path in ("years/2016", "dates/02-20", "landscape", "export.csv"):
        detail = get(f"/stations/K4180010/{path}", 422)["detail"]
        assert detail["code"] == "site_code" and "station" in detail["message"] and detail["stations"] == []
    assert get("/stations/U2512010/years/2022", 422)["detail"]["stations"] == [DOUBS]
    assert "K4180010" not in {station["code"] for station in get("/stations")}


@pytest.mark.parametrize(("code", "gap"), [(SAONE, {"from": "1985-01-01", "to": "1986-12-31", "days": 730}),
                                           (BOURBRE, {"from": "1911-01-01", "to": "1963-11-13", "days": 19310})])
def test_b8_gaps(get, code, gap):
    """Un trou reste vide partout : ni zéro, ni raccord."""
    assert next(s for s in get("/stations") if s["code"] == code)["longest_gap"] == gap
    first, last = date.fromisoformat(gap["from"]), date.fromisoformat(gap["to"])
    landscape = get(f"/stations/{code}/landscape")
    year = first.year
    assert set(landscape["m3s"][year - landscape["first_year"]]) == {None}
    answer = get(f"/stations/{code}/years/{year}")
    assert answer["summary"]["filled"] == 0 and {d["m3s"] for d in answer["days"]} == {None}
    assert {(d["class"], d["status"], d["method"], d["quality"]) for d in answer["days"]} == {(None,) * 4}
    entries = {entry["year"]: entry["m3s"] for entry in get(f"/stations/{code}/dates/06-15")["years"]}
    assert all(entries[y] is None for y in range(first.year, last.year)) and entries[last.year + 1] is not None


def test_b8_published_zero(get):
    """Les 43 débits nuls du Lay sont des 0, distincts des absences."""
    assert next(s for s in get("/stations") if s["code"] == LAY)["zero_days"] == 43
    landscape = get(f"/stations/{LAY}/landscape")
    assert sum(value == 0 for row in landscape["m3s"] for value in row if value is not None) == 43
    assert any(value is None for row in landscape["m3s"] for value in row)


def test_b9_end_of_series(get):
    detail = get(f"/stations/{RHONE}/years/2025", 404)["detail"]
    assert detail == {"code": "no_data_in_year", "from": "1920-01-01", "to": "2024-12-31",
                      "message": "Pas de données en 2025. Cette station : 1920-01-01 à 2024-12-31."}
    summary = get(f"/stations/{DOUBS}/years/2026")["summary"]
    assert summary["filled"] == 364 and summary["in_progress"] and summary["revisable"] and not summary["complete"]
    old = get(f"/stations/{DOUBS}/years/1991")["summary"]
    assert old["complete"] and not old["in_progress"] and not old["revisable"]


def test_b11_quality(day):
    found = day(DOUBS, "2005-08-15")
    assert found["m3s"] == 15.390 and found["quality"] == "doubtful"


def test_b10_vocabulary(client):
    texts = client.get("/api/openapi.json").text + client.get(f"{API}/meta").text + client.get(f"{API}/stations").text
    assert not re.search("record|sécheresse|drought|jamais vu|climat|rivières françaises", texts, re.IGNORECASE)


def test_dates(get, day):
    """La coupe « date » et la coupe « année » donnent les mêmes valeurs."""
    answer = get(f"/stations/{DOUBS}/dates/08-15")
    assert answer["thresholds"] == {"p10": 11.9964, "median": 22.4295, "p90": 98.3732, "values": 450, "possible": 450}
    assert [entry["year"] for entry in answer["years"]] == list(range(1921, 2027))
    for year in (1976, 2005, 2022):
        entry = next(entry for entry in answer["years"] if entry["year"] == year)
        assert entry == {"year": year} | {key: value for key, value in day(DOUBS, f"{year}-08-15").items() if key in entry}
    # Hors de la période de la station, l'année n'est pas un trou : elle n'apparaît pas.
    assert get(f"/stations/{DOUBS}/dates/12-31")["years"][-1]["year"] == 2025


def test_landscape_format(get):
    answer = get(f"/stations/{DOUBS}/landscape")
    assert {key: answer[key] for key in answer if key != "m3s"} == {
        "station": DOUBS, "unit": "m3/s", "first_year": 1921, "last_year": 2026, "leap_day_index": 59,
        "period": {"from": "1921-01-01", "to": "2026-12-30"}, "max_m3s": max(v for row in answer["m3s"] for v in row if v is not None)}
    assert len(answer["m3s"]) == 106 and {len(row) for row in answer["m3s"]} == {366}
    assert answer["m3s"][2020 - 1921][59] == 217.611 and answer["m3s"][2022 - 1921][59] is None
    start = date(2000, 1, 1)
    for year in (2020, 2022):
        days = {d["date"][5:]: d["m3s"] for d in get(f"/stations/{DOUBS}/years/{year}")["days"]}
        assert answer["m3s"][year - 1921] == [days.get(f"{start + timedelta(n):%m-%d}") for n in range(366)]


def test_csv(client, get):
    answer = client.get(f"{API}/stations/{DOUBS}/export.csv", params={"from": "2004-12-31", "to": "2005-12-31"})
    assert answer.headers["content-type"] == "text/csv; charset=utf-8"
    assert answer.headers["content-disposition"] == f'attachment; filename="debits-{DOUBS}-2004-12-31-2005-12-31.csv"'
    rows = list(csv.DictReader(io.StringIO(answer.content.decode("utf-8-sig"))))
    assert len(rows) == 366 and [row["date"] for row in rows] == sorted(row["date"] for row in rows)
    for row, entry in zip(rows[1:], get(f"/stations/{DOUBS}/years/2005")["days"], strict=True):
        assert (row["date"], float(row["m3s"]), row["status"], row["method"], row["quality"]) == (
            entry["date"], entry["m3s"], entry["status"], entry["method"], entry["quality"])
    assert next(row for row in rows if row["date"] == "2005-08-15") == {
        "station": DOUBS, "date": "2005-08-15", "m3s": "15.390", "status_code": "16", "status": "validated",
        "method_code": "10", "method": "expert", "quality_code": "12", "quality": "doubtful"}


def test_csv_whole_period_and_gaps(client):
    rows = list(csv.DictReader(io.StringIO(client.get(f"{API}/stations/{LAY}/export.csv").content.decode("utf-8-sig"))))
    assert (rows[0]["date"], rows[-1]["date"]) == ("1968-01-01", "2026-12-30") and len(rows) == 21549
    assert sum(row["m3s"] == "" for row in rows) == 21549 - 20916 and sum(row["m3s"] == "0.000" for row in rows) == 43


def test_csv_encodings(client):
    """Même contenu avec ou sans gzip, et une empreinte par encodage."""
    url = f"{API}/stations/{DOUBS}/export.csv"
    answers = {asked: client.get(url, headers={"Accept-Encoding": asked}) for asked in ("gzip, br", "identity", "gzip;q=0", "br;q=1, GZIP;q=0.5")}
    assert [answer.headers.get("content-encoding") for answer in answers.values()] == ["gzip", None, None, "gzip"]
    assert len({answer.content for answer in answers.values()}) == 1 and {a.headers["vary"] for a in answers.values()} == {"Accept-Encoding"}
    packed, plain = answers["gzip, br"], answers["identity"]
    assert int(packed.headers["content-length"]) * 5 < len(plain.content) and packed.headers["etag"] != plain.headers["etag"]
    for asked, answer in (("gzip", packed), ("identity", plain)):
        again = client.get(url, headers={"Accept-Encoding": asked, "If-None-Match": answer.headers["etag"]})
        assert again.status_code == 304 and again.headers["vary"] == "Accept-Encoding"


def test_exports_wait_without_blocking_the_rest(client, monkeypatch):
    """Un export à la fois ; cinquante en attente n'occupent aucun des 40 fils qui servent les autres réponses."""
    running, most, gate, original = [], [], threading.Event(), features.table

    def slow(*args):
        running.append(1)
        most.append(len(running))
        gate.wait(20)
        running.pop()
        return original(*args)
    monkeypatch.setattr(features, "table", slow)
    url = f"{API}/stations/{DOUBS}/export.csv?from=2022-01-01&to=2022-01-31"
    with client, ThreadPoolExecutor(60) as pool:
        exports = [pool.submit(client.get, url) for _ in range(50)]
        try:
            while not most:
                time.sleep(0.01)
            others = [pool.submit(client.get, f"{API}/stations/{DOUBS}/{path}") for path in ("years/2022", "landscape", "dates/08-15")]
            assert [other.result(timeout=10).status_code for other in others] == [200] * 3
            assert client.get(url + "x").status_code == 422  # un refus n'attend pas son tour
        finally:
            gate.set()
        assert {export.result(timeout=20).status_code for export in exports} == {200} and max(most) == 1 and len(most) == 50


@pytest.mark.parametrize(("path", "params", "status", "code"), [
    ("years/2022", {"ref": "1981-2010"}, 422, "invalid_parameter"), ("years/2022", {"ref": ""}, 422, "invalid_parameter"),
    ("years/abc", {}, 422, "invalid_parameter"), ("years/99999", {}, 422, "invalid_parameter"),
    ("years/1920", {}, 404, "no_data_in_year"), ("years/2027", {}, 404, "no_data_in_year"),
    ("dates/02-30", {}, 422, "invalid_date"), ("dates/13-01", {}, 422, "invalid_date"), ("dates/8-15", {}, 422, "invalid_date"),
    ("dates/08-15", {"ref": "x"}, 422, "invalid_parameter"), ("export.csv", {"from": "2022-02-29"}, 422, "invalid_date"),
    ("export.csv", {"from": "1660521600"}, 422, "invalid_date"), ("export.csv", {"from": "2022-02-02", "to": "2022-02-01"}, 422, "invalid_date"),
    ("export.csv", {"to": "1900-01-01"}, 404, "no_data_in_period")])
def test_refusals(get, path, params, status, code):
    assert get(f"/stations/{DOUBS}/{path}", status, **params)["detail"]["code"] == code


def test_unknown_path(client):
    """Même forme que les autres refus, dans l'API comme en dehors."""
    for path in (f"{API}/rien", f"{API}/stations/{DOUBS}/rien", "/rien"):
        answer = client.get(path)
        assert answer.status_code == 404
        assert answer.json() == {"detail": {"code": "unknown_path", "message": "Cette adresse n'existe pas."}}


def test_refused_method(client):
    """Même forme que les autres refus, et l'en-tête Allow reste."""
    for method, path in (("POST", f"{API}/meta"), ("DELETE", f"{API}/stations/{DOUBS}/years/2022"), ("PUT", "/health")):
        answer = client.request(method, path)
        assert answer.status_code == 405
        assert answer.json() == {"detail": {"code": "method_not_allowed", "message": "Cette adresse accepte seulement GET et HEAD."}}
        assert answer.headers["allow"] == "GET, HEAD"
        assert client.head(path).status_code == 200


@pytest.mark.parametrize(("code", "status"), [("U251201002", 404), ("u251201001", 422), ("U25120100", 422), ("..", 404),
                                              ("%2e%2e%2fmeta", 404), ("U251201001x", 422)])
def test_station_codes(client, code, status):
    assert client.get(f"{API}/stations/{code}/years/2022").status_code == status


def test_meta(get):
    meta = get("/meta")
    assert (meta["checked_at"], meta["stale"], meta["sample"]) == ("2026-12-31T11:00:00Z", False, True)
    assert meta["period"] == {"from": "1909-01-01", "to": "2026-12-30"} and meta["stations"] == 6
    assert meta["rows"] == 169_494 and meta["attribution"] == "Hub'Eau, base PHyC, Licence ouverte"
    assert meta["rules"] == {"window_days": 15, "normal_percent": 90, "partial_percent": 80, "complete_year_days": 350,
                             "flat_run_days": 30, "stale_after_days": 14}
    years = [summer["year"] for summer in meta["findings"]["lowest_summers"]["years"]]
    assert len(years) == 4 and years == sorted(years)  # par date, jamais classées


def test_stale_after_fourteen_days(client, monkeypatch):
    for delay, stale in ((timedelta(days=14), False), (timedelta(days=14, seconds=1), True)):
        monkeypatch.setattr(features, "now", lambda delay=delay: NOW + delay)
        assert client.get(f"{API}/meta").json()["stale"] is stale and client.get("/health").json()["data"]["stale"] is stale
    assert client.get(f"{API}/stations/{DOUBS}/years/2022").status_code == 200


def test_health(client, imported):
    assert client.get("/health").json() == {"status": "ok", "version": "dev", "data": {
        "snapshot": (imported / "current").resolve().name, "extracted_at": "2026-12-31T11:00:00+00:00", "stale": False}}


def test_without_data(data):
    client = TestClient(app)
    assert client.get("/health").json()["data"] is None
    for path in ("meta", "stations", *(f"stations/{DOUBS}/{end}" for end in ("years/2022", "dates/08-15", "landscape", "export.csv"))):
        answer = client.get(f"{API}/{path}")
        assert answer.status_code == 503 and answer.headers["cache-control"] == "no-store"
        assert answer.json()["detail"]["code"] == "no_snapshot"


def test_schemas(client):
    """Les réponses sont écrites à la main : elles doivent suivre le schéma publié."""
    features.Meta.model_validate(client.get(f"{API}/meta").json())
    stations = client.get(f"{API}/stations").json()
    for station in stations:
        features.Station.model_validate(station)
        base = f"{API}/stations/{station['code']}"
        for ref in ("1991-2020", "1971-2000"):
            features.Year.model_validate(client.get(f"{base}/years/2000", params={"ref": ref}).json())
            features.Dates.model_validate(client.get(f"{base}/dates/02-29", params={"ref": ref}).json())
        features.Landscape.model_validate(client.get(f"{base}/landscape").json())
    schema = client.get("/api/openapi.json").json()
    assert schema["servers"] == [{"url": "/projects/memoire-rivieres/"}]
    assert set(schema["paths"]) == {"/health", *(API + path for path in (
        "/meta", "/stations", "/stations/{code}/years/{year}", "/stations/{code}/dates/{mmdd}",
        "/stations/{code}/landscape", "/stations/{code}/export.csv"))}


@pytest.mark.parametrize("path", ["stations", f"stations/{DOUBS}/years/2022", f"stations/{DOUBS}/dates/08-15",
                                  f"stations/{DOUBS}/landscape", f"stations/{DOUBS}/export.csv"])
def test_cache(client, path):
    first = client.get(f"{API}/{path}")
    assert first.headers["cache-control"] == "public, max-age=300"
    again = client.get(f"{API}/{path}", headers={"If-None-Match": f'"autre", {first.headers["etag"]}'})
    assert again.status_code == 304 and not again.content and again.headers["etag"] == first.headers["etag"]
    assert client.get(f"{API}/{path}", headers={"If-None-Match": '"autre"'}).status_code == 200


def test_etag_depends_on_the_question(client):
    base = f"{API}/stations/{DOUBS}"
    asked = [f"{base}/years/2022", f"{base}/years/2021", f"{base}/years/2022?ref=1971-2000", f"{base}/dates/08-15",
             f"{base}/export.csv", f"{base}/export.csv?from=2022-01-01"]
    assert len({client.get(url).headers["etag"] for url in asked}) == len(asked)


def test_revision_identifies_the_content(get):
    """Pour le lien partagé : la même année et la même référence gardent leur empreinte tant que rien n'est révisé."""
    first, other = get(f"/stations/{DOUBS}/years/2022"), get(f"/stations/{DOUBS}/years/2022", ref="1971-2000")
    assert re.fullmatch("[0-9a-f]{12}", first["revision"]) and first["revision"] != other["revision"]
    assert get(f"/stations/{DOUBS}/years/2022", ref="1991-2020")["revision"] == first["revision"]


def test_no_shared_json_mistakes(client):
    """Ni NaN ni Infinity, que JSON.parse refuse."""
    for path in ("meta", "stations", f"stations/{LAY}/landscape", f"stations/{OYAPOCK}/dates/02-29"):
        json.loads(client.get(f"{API}/{path}").text, parse_constant=lambda name: pytest.fail(name))
