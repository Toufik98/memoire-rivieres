"""Import des débits journaliers de Hub'Eau dans un instantané neuf.

  python -m app.importer                    import
  python -m app.importer --accept CODE...   import qui prend ces stations même si elles ont beaucoup perdu
  python -m app.importer --restore [nom]    remet en service l'autre instantané gardé, après contrôle

SOURCE_URL : adresse de l'API ; « sample », l'extrait de six stations de l'image ; ou « file:///dossier »,
des réponses déjà téléchargées par analyse/explorer.py. Une erreur, quelle qu'elle soit, laisse en service
l'instantané précédent. Une station qui a trop perdu garde sa copie en service, et les autres avancent.
Chaque instantané garde les réponses reçues : l'import suivant ne relit que la tranche récente et celles
que le producteur a republiées, et relit tout une fois par an.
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
from collections import Counter
from collections.abc import Callable, Collection, Iterator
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
# Premier import, sans rien à comparer : 732 873 valeurs le 31 décembre 2026.
MIN_VALUES = 725_000
# Ensuite, ce qu'une station peut perdre face à sa copie en service. Le producteur ne publie pas l'historique de ses
# retraits. Repères : un trou de plus de 30 jours est rare (19 années sur 674 depuis 2000, dans 4 stations), et aucune
# valeur n'a disparu entre les lectures du 31 décembre 2026 et du 1er janvier 2027.
MAX_LOST_DAYS = 30  # dans une même année
MAX_LOSS_PERCENT = 1  # de toutes ses valeurs
REFERENCE_STATES = ("normal", "partial", "disabled")  # une référence ne recule jamais sans refus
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
        before = json.loads((previous / "meta.json").read_text()) if (previous / "meta.json").exists() else {}
        self.known = before["sources"] if not self.folder and before.get("source") == self.url else {}
        # L'extrait et les 26 stations ne se comparent pas.
        self.before = before if before.get("sample") == self.sample else {}
        # Des réponses déjà téléchargées n'ont été vérifiées qu'à la date de leur extraction.
        read = [entry["extrait_le"] for name, entry in self.manifest.items() if name.startswith("QmnJ/")]
        self.checked_at = datetime.fromisoformat(min(read)) if read else now

    def panel(self) -> list[dict]:
        return [s for s in PANEL if any(SAMPLE.glob(f"QmnJ/{s['code_station']}-*"))] if self.sample else PANEL

    def read_all(self, code: str, begin: str, end: str) -> tuple[bytes, dict]:
        """Comme read, sans rien reprendre de l'instantané : des lignes effacées ne changent aucune date de publication."""
        return self.read(code, begin, end, entire=True)

    def read(self, code: str, begin: str, end: str, entire: bool = False) -> tuple[bytes, dict]:
        name = f"{code}-{begin[:4]}"
        if self.folder:
            raw = (self.folder / f"QmnJ/{name}.json.gz").read_bytes()
            entry = self.manifest.get(f"QmnJ/{name}", {})
            if entry and entry["sha256"] != digest(raw):
                raise ValueError(f"{name} : fichier différent de son empreinte")
            return raw, {"fetched_at": entry.get("extrait_le", self.now.isoformat(timespec="seconds")), "sha256": digest(raw)}
        kept, known = self.previous / f"sources/{name}.json.gz", None if entire else self.known.get(name)
        if known and not (kept.exists() and digest(kept.read_bytes()) == known["sha256"]
                          and self.now - datetime.fromisoformat(known["fetched_at"]) < FULL_READ):
            known = None
        rows = download(self.url, code, begin, end, known if end < f"{self.now:%Y-%m-%d}" else None, self.deadline)
        if rows is None:
            return kept.read_bytes(), known
        raw = gzip.compress(json.dumps(rows, separators=(",", ":")).encode(), 6, mtime=0)
        return raw, {"fetched_at": self.now.isoformat(timespec="seconds"), "sha256": digest(raw)}

    def in_service(self, code: str) -> dict | None:
        """Fichier préparé de la station en service, ou None s'il n'y en a pas ou s'il est abîmé."""
        path = f"stations/{code}.json"
        expected, file = self.before.get("files", {}).get(path), self.previous / path
        raw = file.read_bytes() if expected and file.exists() else b""
        return json.loads(raw) if raw and digest(raw) == expected else None

    def kept(self, code: str, begin: str, end: str) -> tuple[bytes, dict]:
        """Comme read, depuis la copie en service. Sa date de lecture ne change pas : la tranche sera redemandée."""
        name = f"{code}-{begin[:4]}"
        file, known = self.previous / f"sources/{name}.json.gz", self.before["sources"][name]
        raw = file.read_bytes() if file.exists() else b""
        if digest(raw) != known["sha256"]:
            raise ValueError(f"{name} : copie en service différente de son empreinte")
        return raw, known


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


def gather(station: dict, read: Callable) -> tuple[dict[str, tuple[bytes, dict]], dict[date, tuple], int]:
    """Réponse de chaque tranche, lignes contrôlées de la station et nombre de lignes reçues."""
    code, slices, rows, received = station["code_station"], {}, {}, 0
    for begin, end in SLICES:
        answer = slices[f"{code}-{begin[:4]}"] = read(code, begin, end)
        found = parse(answer[0], station, begin, end)
        received += len(found)
        rows |= found
    return slices, rows, received


def losses(before: dict, rows: dict[date, tuple], file: dict | None) -> list[str]:
    """Ce que la station perdrait de trop face à sa copie en service. Liste vide : elle est acceptée."""
    cells, first = before["flows"], before["first_year"]
    filled = [date.fromisoformat(day) for index, day in hydro.dates(first, first + len(cells) // 366 - 1) if cells[index] is not None]
    lost = [day for day in filled if rows.get(day, (None,))[0] is None]
    found = []
    if 100 * len(lost) > MAX_LOSS_PERCENT * len(filled):
        found.append(f"{len(lost)} valeurs perdues sur {len(filled)}")
    for year, days in Counter(day.year for day in lost).most_common(1):
        if days > MAX_LOST_DAYS:
            found.append(f"{days} jours perdus en {year}")
    for name, reference in before["references"].items():
        old, new = reference["status"], file["references"][name]["status"] if file else "disabled"
        if REFERENCE_STATES.index(new) > REFERENCE_STATES.index(old):
            found.append(f"référence {name} : {old} en service, {new} dans la réponse")
    return found


# ------------------------------------------------------------------ fichiers préparés
def prepare(rows: dict[date, tuple], checked: datetime) -> dict | None:
    """Tout ce que l'API lit pour une station, ou None sans aucune valeur. Seul un nouveau contenu change ce fichier."""
    if not any(row[0] is not None for row in rows.values()):
        return None
    ended_year = checked.astimezone(PARIS).year - 1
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
    # Une station sans valeur de 1991 à 2020 n'a pas de mois le plus bas.
    months = [station["low_month"] for station in stations if station["low_month"]]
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


def write(folder: Path, previous: Path, now: datetime, accepted: Collection[str] = ()) -> dict:
    source = Source(previous, now)
    # Un instantané de la version 1.0.2 n'a qu'une date pour toutes ses stations.
    verified = source.before.get("station_checked_at", {})
    files, sources, stations, station_checked_at, refused, totals = {}, {}, [], {}, [], {}
    counts = {"rows": 0, "keys": 0, "empty_rows": 0, "zero_days": 0, "unknown_codes": 0}

    def save(path: str, raw: bytes) -> None:
        (folder / path).parent.mkdir(exist_ok=True)
        (folder / path).write_bytes(raw)
        files[path] = digest(raw)

    for station in source.panel():
        code, checked = station["code_station"], source.checked_at
        before = source.in_service(code)
        # Une perte, ou une station acceptée à la main, se juge sur la série entière, pas sur la seule tranche récente.
        for read in (source.read_all,) if code in accepted else (source.read, source.read_all):
            slices, rows, received = gather(station, read)
            file = prepare(rows, checked)
            lost = losses(before, rows, file) if before else []
            if not lost:
                break
        # Sans aucune valeur, il n'y a rien à publier : la copie reste, même avec --accept.
        if code in accepted and file:
            lost = []
        if lost:
            checked = datetime.fromisoformat(verified.get(code, source.before["checked_at"]))
            advice = f"--accept {code}" if file else "retirer la station du panel"
            print(f"{code} refusée ({' ; '.join(lost)}) : sa copie vérifiée le {checked:%Y-%m-%d} reste en service. "
                  f"Si le producteur a vraiment changé : {advice}", file=sys.stderr)
            refused.append(code)
            slices, rows, received = gather(station, source.kept)
            file = prepare(rows, checked)
        if file is None:
            raise ValueError(f"{code} : aucune valeur")
        for name, (raw, provenance) in slices.items():
            save(f"sources/{name}.json.gz", raw)
            sources[name] = provenance
        save(f"stations/{code}.json", dump(file))
        save(f"landscapes/{code}.json", dump(landscape(code, file)))
        stations.append(describe(station, file))
        station_checked_at[code] = checked.astimezone(UTC).isoformat(timespec="seconds")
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
    if len(refused) == len(stations):
        raise ValueError("toutes les stations sont refusées, rien à publier")
    values = counts["rows"] - counts["empty_rows"]
    if not source.sample and not source.before and values < MIN_VALUES:
        raise ValueError(f"source incomplète : {values} valeurs")
    save("stations.json", dump(stations))
    # Date de cet import. Une station refusée garde la sienne dans station_checked_at, et la page la donne.
    meta = {"checked_at": source.checked_at.astimezone(UTC).isoformat(timespec="seconds"), "sample": source.sample, "source": source.url,
            "period": {"from": min(s["period"]["from"] for s in stations), "to": max(s["period"]["to"] for s in stations)},
            "stations": len(stations), **counts, "findings": findings(stations, totals),
            "station_checked_at": station_checked_at, "refused": refused, "sources": sources, "files": files}
    (folder / "meta.json").write_bytes(dump(meta))
    return meta


def dump(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


# ------------------------------------------------------------------ publication
@contextmanager
def exclusive(data: Path) -> Iterator[None]:
    """Un seul import ou retour en arrière à la fois ; le suivant s'arrête aussitôt. Le fichier est dans le volume, donc commun à tous
    les conteneurs ; le verrou appartient au programme, et disparaît avec lui même s'il est tué."""
    with open(data / ".lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Un autre import ou retour en arrière est déjà en cours : rien n'a changé. À relancer quand il sera fini.") from None
        yield


def publish(data: Path, now: datetime, accepted: Collection[str] = ()) -> dict:
    """Commande lancée à la main : même bascule que run-jobs. Il efface les dossiers .partial avant chaque tâche :
    ceux d'ici ont un autre nom, pour qu'aucun n'efface ceux de l'autre."""
    with exclusive(data):
        name = f"{datetime.now(UTC):%Y%m%dT%H%M%S%f}Z"
        for left in data.glob("*.local"):
            shutil.rmtree(left)
        partial = data / f"{name}.local"
        partial.mkdir()
        try:
            meta = write(partial, (data / "current").resolve(), now, accepted)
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
    following = data / ".next.local"  # run-jobs a le sien, .next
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
    accepted = sys.argv[2:] if sys.argv[1:2] == ["--accept"] else []
    if sys.argv[1:] and (not accepted or set(accepted) - {station["code_station"] for station in PANEL}):
        raise SystemExit("Usage : --accept suivi d'un ou plusieurs codes de stations du panel, ou --restore [nom]")
    target = os.environ.get("SNAPSHOT")
    if target:  # run-jobs fournit le dossier et bascule lui-même
        with exclusive(data):
            meta = write(Path(target), (data / "current").resolve(), now, accepted)
    else:
        meta = publish(data, now, accepted)
    read = sum(source["fetched_at"] == now.isoformat(timespec="seconds") for source in meta["sources"].values())
    print(json.dumps({key: meta[key] for key in ("stations", "rows", "keys", "empty_rows", "unknown_codes", "checked_at", "refused")} | {
        "slices_read": read, "seconds": round(time.monotonic() - started, 1),
        "peak_mb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024}))


if __name__ == "__main__":
    main()
