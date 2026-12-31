"""Import des débits journaliers de Hub'Eau dans un instantané neuf.

  python -m app.importer                    import
  python -m app.importer --restore [nom]    remet en service l'autre instantané gardé, après contrôle

SOURCE_URL : adresse de l'API ; « sample », l'extrait de six stations de l'image ; ou « file:///dossier »,
des réponses déjà téléchargées par analyse/explorer.py. Une erreur, quelle qu'elle soit, laisse en service
l'instantané précédent. Chaque instantané garde les réponses reçues : l'import suivant ne relit que la
tranche récente et celles que le producteur a republiées, et relit tout une fois par an.
"""
import fcntl
import gzip
import hashlib
import json
import os
import resource
import shutil
import sys
import time
import urllib.error
import urllib.request
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from http.client import HTTPException
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from zoneinfo import ZoneInfo

from . import hydro

SOURCE = "https://hubeau.eaufrance.fr/api/v2/hydrometrie"
SAMPLE = Path(__file__).with_name("sample")
PANEL = json.loads(Path(__file__).with_name("panel.json").read_text())["stations"]
FIELDS = "code_site,code_station,date_obs_elab,resultat_obs_elab,date_prod,code_statut,code_methode,code_qualification"
# La dernière tranche change chaque semaine ; les autres rarement.
SLICES = [("1800-01-01", "1959-12-31"), ("1960-01-01", "1999-12-31"), ("2000-01-01", "2099-12-31")]
PARIS = ZoneInfo("Europe/Paris")
PAGE = 20_000
PAUSE = 0.3  # secondes entre deux appels, jamais deux à la fois
RETRY_AFTER = (5, 15)
MAX_BYTES = 20_000_000  # une page de 20 000 lignes en fait environ 4
MAX_SECONDS = 1500
FULL_READ = timedelta(days=365)
MIN_ROWS = 730_000  # 735 491 lignes le 31 décembre 2026
MAX_LOSS_PERCENT = 1
# Débit moyen en L/s par km² de bassin : de 4,9 à 40 dans le panel. Au-delà, l'unité a changé.
SPECIFIC_FLOW = (1, 200)

STATUS = {4: "raw", 8: "corrected", 12: "prevalidated", 16: "validated"}
METHOD = {4: "reconstituted", 8: "computed", 10: "expert"}
QUALITY = {12: "doubtful", 16: "unqualified", 20: "good"}
INFLUENCE = {0: "unknown", 1: "none", 2: "low_flows", 3: "strong", 4: "high_flows"}
COMPLETE_DAYS = 350


# ------------------------------------------------------------------ source
def call(url: str, deadline: float):
    """Une réponse JSON. Trois essais si le producteur est indisponible ou demande d'attendre."""
    request = urllib.request.Request(url, headers={"User-Agent": "open-data-import/1.0", "Accept-Encoding": "gzip"})
    for wait in (*RETRY_AFTER, None):
        if time.monotonic() > deadline:
            raise ValueError("import trop long")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                raw = response.read(MAX_BYTES + 1)
                if len(raw) <= MAX_BYTES and response.headers.get("Content-Encoding") == "gzip":
                    raw = zlib.decompressobj(31).decompress(raw, MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                raise ValueError("réponse trop grande")
            time.sleep(PAUSE)
            return json.loads(raw)
        except (OSError, HTTPException, zlib.error, json.JSONDecodeError) as error:
            # Une réponse coupée en route se présente comme un JSON incomplet.
            refused = isinstance(error, urllib.error.HTTPError) and error.code < 500 and error.code != 429
            if refused or wait is None:
                raise
            time.sleep(wait)


def ask(url: str, deadline: float) -> tuple[int, list[dict], str | None]:
    """Total annoncé, lignes de la page et page suivante."""
    answer = call(url, deadline)
    match answer:
        case {"count": int(count), "data": list(rows)}:
            return count, rows, answer.get("next")
    raise ValueError("réponse inattendue du producteur")


def download(source: str, code: str, begin: str, end: str, known: dict | None, deadline: float) -> list[dict] | None:
    """Lignes de la tranche, ou None si rien n'y a été publié depuis la dernière lecture."""
    query = {"code_entite": code, "grandeur_hydro_elab": "QmnJ", "date_debut_obs_elab": begin, "date_fin_obs_elab": end}
    if known:
        since = {"date_debut_prod": known["fetched_at"][:10], "fields": "code_station", "size": 1}
        if ask(f"{source}/obs_elab?{urlencode(query | since)}", deadline)[0] == 0:
            return None
    query |= {"fields": FIELDS, "size": PAGE}
    count, rows, following = ask(f"{source}/obs_elab?{urlencode(query)}", deadline)
    while following and len(rows) < count:
        # Seul le curseur est repris : l'adresse reçue peut désigner un autre site.
        cursor = parse_qs(urlsplit(following).query).get("cursor", [""])[0]
        _, page, following = ask(f"{source}/obs_elab?{urlencode(query | {'cursor': cursor})}", deadline)
        if not page:
            break
        rows += page
    if len(rows) != count:
        raise ValueError(f"{code} : {len(rows)} lignes reçues pour {count} annoncées")
    return rows


class Source:
    """Fournit chaque tranche en JSON compressé, avec sa provenance."""

    def __init__(self, previous: Path, now: datetime):
        self.url = os.environ.get("SOURCE_URL") or SOURCE
        self.previous, self.now, self.deadline = previous, now, time.monotonic() + MAX_SECONDS
        self.sample = self.url == "sample"
        self.folder = SAMPLE if self.sample else Path(self.url[7:]) if self.url.startswith("file://") else None
        manifest = self.folder / "manifeste.json" if self.folder else None
        self.manifest = json.loads(manifest.read_text()) if manifest and manifest.exists() else {}
        self.known = {}
        if not self.folder and (previous / "meta.json").exists():
            meta = json.loads((previous / "meta.json").read_text())
            self.known = meta["sources"] if meta["source"] == self.url else {}
        # Des réponses déjà téléchargées n'ont été vérifiées qu'à la date de leur extraction.
        read = [entry["extrait_le"] for name, entry in self.manifest.items() if name.startswith("QmnJ/")]
        self.checked_at = datetime.fromisoformat(min(read)) if read else now

    def panel(self) -> list[dict]:
        return [s for s in PANEL if any(SAMPLE.glob(f"QmnJ/{s['code_station']}-*"))] if self.sample else PANEL

    def read(self, code: str, begin: str, end: str) -> tuple[bytes, dict]:
        name = f"{code}-{begin[:4]}"
        if self.folder:
            raw = (self.folder / f"QmnJ/{name}.json.gz").read_bytes()
            entry = self.manifest.get(f"QmnJ/{name}", {})
            if entry and entry["sha256"] != digest(raw):
                raise ValueError(f"{name} : fichier différent de son empreinte")
            return raw, {"fetched_at": entry.get("extrait_le", self.now.isoformat(timespec="seconds")), "sha256": digest(raw)}
        kept, known = self.previous / f"sources/{name}.json.gz", self.known.get(name)
        if known and not (kept.exists() and digest(kept.read_bytes()) == known["sha256"]
                          and self.now - datetime.fromisoformat(known["fetched_at"]) < FULL_READ):
            known = None
        rows = download(self.url, code, begin, end, known if end < f"{self.now:%Y-%m-%d}" else None, self.deadline)
        if rows is None:
            return kept.read_bytes(), known
        raw = gzip.compress(json.dumps(rows, separators=(",", ":")).encode(), 6, mtime=0)
        return raw, {"fetched_at": self.now.isoformat(timespec="seconds"), "sha256": digest(raw)}


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


# ------------------------------------------------------------------ contrôle
def parse(raw: bytes, station: dict, begin: str, end: str) -> dict[date, tuple]:
    """Jour vers (litres par seconde ou None, statut, méthode, qualification). Toute ligne inattendue arrête l'import."""
    code, found = station["code_station"], {}
    rows = json.loads(gzip.decompress(raw))
    try:
        for row in rows:
            text, flow = row["date_obs_elab"], row["resultat_obs_elab"]
            codes = (row["code_statut"], row["code_methode"], row["code_qualification"])
            # Une ligne du site entier (code_station vide) ou d'une station voisine compterait deux fois le même jour.
            if row["code_station"] != code or row["code_site"] != station["code_site"]:
                raise ValueError(f"ligne d'une autre série ({row['code_station']}, {row['code_site']})")
            if not begin <= text <= end:
                raise ValueError(f"{text} hors de la tranche demandée")
            if flow is not None:
                if type(flow) not in (int, float) or flow < 0 or flow != int(flow):
                    raise ValueError(f"{text} : débit inattendu {flow!r}")
                if not all(type(value) is int for value in codes):
                    raise ValueError(f"{text} : débit sans code qualité")
                flow = int(flow)
            day = date.fromisoformat(text)
            if day in found:
                raise ValueError(f"{text} en double")
            found[day] = (flow, *codes)
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f"{code} : {error!r}") from error
    flows = [row[0] for row in found.values() if row[0] is not None]
    if len(flows) > 366:
        specific = sum(flows) / len(flows) / station["surface_bv"]
        if not SPECIFIC_FLOW[0] <= specific <= SPECIFIC_FLOW[1]:
            raise ValueError(f"{code} : {specific:.3f} L/s par km² depuis {begin}, unité changée ?")
    return found


# ------------------------------------------------------------------ fichiers préparés
def prepare(rows: dict[date, tuple], ended_year: int) -> dict:
    """Tout ce que l'API lit pour une station. Seul un nouveau contenu change ce fichier."""
    cells, first = hydro.grid({day: row[0] for day, row in rows.items()})
    filled = [day for day, row in rows.items() if row[0] is not None]
    kinds: dict[tuple, int] = {}
    codes = [None] * len(cells)
    for day in filled:
        codes[hydro.position(day, first)] = kinds.setdefault(rows[day][1:], len(kinds))
    references = {}
    for name, period in hydro.REFERENCES.items():
        found = hydro.thresholds(cells, first, *period)
        median = hydro.summer_median(cells, first, *period)
        references[name] = hydro.availability(found) | {
            "june_to_september_median_m3s": None if median is None else median / 10_000, "thresholds": found}
    return {"from": min(filled).isoformat(), "to": max(filled).isoformat(), "first_year": first, "ended_year": ended_year,
            "flows": cells, "codes": codes, "kinds": list(kinds), "flat_runs": hydro.flat_runs(cells, first), "references": references}


def describe(station: dict, file: dict) -> dict:
    """Fiche publique de la station."""
    cells, first = file["flows"], file["first_year"]
    gaps = hydro.gaps(cells, first)
    filled = [sum(flow is not None for flow in cells[start:start + 366]) for start in range(0, len(cells), 366)]
    months = hydro.monthly_medians(cells, first, *hydro.REFERENCES["1991-2020"])
    return {
        "code": station["code_station"], "name": station["libelle_station"], "site": station["code_site"],
        "region": station["libelle_region"], "lat": round(station["latitude_station"], 5), "lon": round(station["longitude_station"], 5),
        "basin_km2": station["surface_bv"], "group": "large_river" if station["groupe"] == "grand_cours_eau" else "regional",
        "influence": {"local": INFLUENCE.get(station["influence_locale_station"], "unknown"),
                      "general": INFLUENCE.get(station["influence_generale_site"], "unknown")},
        "period": {"from": file["from"], "to": file["to"]}, "filled_days": sum(filled), "zero_days": cells.count(0),
        "complete_years": sum(days >= COMPLETE_DAYS and first + n <= file["ended_year"] for n, days in enumerate(filled)),
        "gap_count": len(gaps), "longest_gap": max(gaps, key=lambda gap: gap["days"], default=None), "flat_runs": file["flat_runs"],
        "default_reference": hydro.default_reference(file["references"]),
        "low_month": min(months, key=months.get, default=None), "high_month": max(months, key=months.get, default=None),
        "references": {name: {key: value for key, value in reference.items() if key != "thresholds"}
                       for name, reference in file["references"].items()}}


def landscape(code: str, file: dict) -> dict:
    """Grille complète : une ligne par année, sans en sauter, et 366 rangs par ligne. Format décrit dans features.py."""
    cells, first = file["flows"], file["first_year"]
    values = [None if flow is None else flow / 1000 for flow in cells]
    return {"station": code, "unit": "m3/s", "first_year": first, "last_year": first + len(cells) // 366 - 1,
            "leap_day_index": hydro.LEAP_RANK, "period": {"from": file["from"], "to": file["to"]},
            "max_m3s": max(value for value in values if value is not None),
            "m3s": [values[start:start + 366] for start in range(0, len(values), 366)]}


def summers(file: dict) -> Iterator[tuple[int, int, int]]:
    """Année, jours de juin à septembre avec une valeur, et jours sous le 10e centile de 1991-2020."""
    limits = file["references"]["1991-2020"]["thresholds"]
    for year in range(max(1970, file["first_year"]), file["ended_year"] + 1):
        start = (year - file["first_year"]) * 366
        days = [(flow, rank) for rank in hydro.SUMMER for flow in file["flows"][start + rank:start + rank + 1] if flow is not None]
        yield year, len(days), sum(hydro.flow_class(flow, limits[rank]) == "below_p10" for flow, rank in days)


def findings(stations: list[dict], totals: dict[int, list[int]]) -> dict:
    """Constats recalculés à chaque import, pour ne jamais contredire les graphiques."""
    excluded = [station for station in stations if station["references"]["1991-2020"]["status"] == "disabled"]
    lowest = sorted(totals, key=lambda year: -totals[year][1] / totals[year][0])[:4]
    months = [station["low_month"] for station in stations]
    change = []
    for station in stations:
        old, new = (station["references"][ref]["june_to_september_median_m3s"] for ref in ("1971-2000", "1991-2020"))
        if old and new is not None:
            change.append(100 * (new / old - 1))
    change.sort()
    middle = (change[(len(change) - 1) // 2] + change[len(change) // 2]) / 2 if change else None
    return {
        "lowest_summers": {
            "reference": "1991-2020", "from_year": min(totals), "to_year": max(totals),
            "stations": len(stations) - len(excluded),
            "excluded": [{"code": station["code"], "name": station["name"], "reason": "reference_disabled"} for station in excluded],
            "years": [{"year": year, "station_days": totals[year][0], "below_p10": totals[year][1],
                       "percent": round(100 * totals[year][1] / totals[year][0], 1)} for year in sorted(lowest)]},
        "low_months": {str(month): months.count(month) for month in sorted(set(months))},
        "reference_change": {
            "stations": len(change), "lower": sum(value < 0 for value in change),
            "median_percent": change and round(middle, 1) or None, "min_percent": round(change[0], 1) if change else None,
            "max_percent": round(change[-1], 1) if change else None}}


def write(folder: Path, previous: Path, now: datetime) -> dict:
    source = Source(previous, now)
    checked = source.checked_at
    before = json.loads((previous / "meta.json").read_text()) if (previous / "meta.json").exists() else {}
    before = before.get("station_rows", {}) if before.get("sample") == source.sample else {}
    ended = checked.astimezone(PARIS).year - 1
    files, sources, stations, station_rows, totals = {}, {}, [], {}, {}
    counts = {"rows": 0, "keys": 0, "empty_rows": 0, "zero_days": 0, "unknown_codes": 0}

    def save(path: str, raw: bytes) -> None:
        (folder / path).parent.mkdir(exist_ok=True)
        (folder / path).write_bytes(raw)
        files[path] = digest(raw)

    for station in source.panel():
        code, rows, received = station["code_station"], {}, 0
        for begin, end in SLICES:
            raw, sources[f"{code}-{begin[:4]}"] = source.read(code, begin, end)
            found = parse(raw, station, begin, end)
            save(f"sources/{code}-{begin[:4]}.json.gz", raw)
            received += len(found)
            rows |= found
        if not any(row[0] is not None for row in rows.values()):
            raise ValueError(f"{code} : aucune valeur")
        if 100 * received < (100 - MAX_LOSS_PERCENT) * before.get(code, 0):
            raise ValueError(f"{code} : {received} lignes, contre {before[code]} dans l'instantané en service")
        file = prepare(rows, ended)
        save(f"stations/{code}.json", dump(file))
        save(f"landscapes/{code}.json", dump(landscape(code, file)))
        stations.append(describe(station, file))
        station_rows[code] = received
        counts["rows"] += received
        counts["keys"] += len(rows)
        counts["empty_rows"] += sum(row[0] is None for row in rows.values())
        counts["zero_days"] += file["flows"].count(0)
        counts["unknown_codes"] += sum(row[0] is not None and not (row[1] in STATUS and row[2] in METHOD and row[3] in QUALITY)
                                       for row in rows.values())
        if file["references"]["1991-2020"]["status"] != "disabled":
            for year, days, below in summers(file):
                if days:
                    total = totals.setdefault(year, [0, 0])
                    total[0] += days
                    total[1] += below
    if not source.sample and counts["rows"] < MIN_ROWS:
        raise ValueError(f"source incomplète : {counts['rows']} lignes")
    save("stations.json", dump(stations))
    meta = {"checked_at": checked.astimezone(UTC).isoformat(timespec="seconds"), "sample": source.sample, "source": source.url,
            "period": {"from": min(s["period"]["from"] for s in stations), "to": max(s["period"]["to"] for s in stations)},
            "stations": len(stations), **counts, "findings": findings(stations, totals),
            "station_rows": station_rows, "sources": sources, "files": files}
    (folder / "meta.json").write_bytes(dump(meta))
    return meta


def dump(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


# ------------------------------------------------------------------ publication
@contextmanager
def exclusive(data: Path) -> Iterator[None]:
    """Un seul import ou retour en arrière à la fois ; le suivant attend."""
    with open(data / ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def publish(data: Path, now: datetime) -> dict:
    """Sur le poste : même bascule que run-jobs, qui s'en charge lui-même sur le serveur."""
    with exclusive(data):
        name = f"{datetime.now(UTC):%Y%m%dT%H%M%S%f}Z"
        for left in data.glob("*.partial"):
            shutil.rmtree(left)
        partial = data / f"{name}.partial"
        partial.mkdir()
        try:
            meta = write(partial, data / "current", now)
        except BaseException:
            shutil.rmtree(partial)
            raise
        os.sync()
        partial.rename(data / name)
        activate(data, name)
        for old in sorted(data.glob("[0-9]*Z"))[:-2]:
            shutil.rmtree(old)
    return meta


def activate(data: Path, name: str) -> None:
    """Remplace le lien current d'un seul coup."""
    following = data / ".next"
    following.unlink(missing_ok=True)
    following.symlink_to(name)
    following.replace(data / "current")


def restore(data: Path, name: str | None = None) -> str:
    """Remet en service un instantané gardé, si chacun de ses fichiers correspond à son empreinte."""
    with exclusive(data):
        others = [folder.name for folder in sorted(data.glob("[0-9]*Z")) if folder != (data / "current").resolve()]
        name = name or (others[-1] if others else "")
        if name not in others:
            raise SystemExit(f"Aucun autre instantané de ce nom. Disponibles : {', '.join(others) or 'aucun'}")
        for path, expected in json.loads((data / name / "meta.json").read_text())["files"].items():
            file = data / name / path
            if not file.exists() or digest(file.read_bytes()) != expected:
                raise SystemExit(f"{name} : {path} absent ou altéré, rien n'a changé")
        activate(data, name)
    return name


def main() -> None:
    started, now = time.monotonic(), datetime.now(UTC)
    data = Path(os.environ.get("DATA_DIR", "/data"))
    if sys.argv[1:2] == ["--restore"]:
        print(f"{restore(data, *sys.argv[2:3])} : en service")
        return
    target = os.environ.get("SNAPSHOT")
    meta = write(Path(target), data / "current", now) if target else publish(data, now)
    read = sum(source["fetched_at"] == now.isoformat(timespec="seconds") for source in meta["sources"].values())
    print(json.dumps({key: meta[key] for key in ("stations", "rows", "keys", "empty_rows", "unknown_codes", "checked_at")} | {
        "slices_read": read, "seconds": round(time.monotonic() - started, 1),
        "peak_mb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024}))


if __name__ == "__main__":
    main()
