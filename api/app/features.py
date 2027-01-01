"""API de lecture. Chaque requête lit /data/current : une bascule est visible tout de suite."""
import hashlib
import json
import os
import re
import zlib
from calendar import isleap
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi import Path as PathParameter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from . import hydro
from .importer import COMPLETE_DAYS, METHOD, PANEL, QUALITY, STATUS

VERSION = os.environ.get("APP_VERSION", "dev")
STALE_AFTER = timedelta(days=14)
# Les fichiers changent une fois par semaine ; après cinq minutes, l'ETag évite de les renvoyer.
CACHE = "public, max-age=300"
# Un export à la fois, hors du groupe de fils qui sert les autres réponses.
EXPORTS = CapacityLimiter(1)
router = APIRouter()

ReferenceName = Literal["1991-2020", "1971-2000"]
State = Literal["normal", "partial", "disabled"]
FlowClass = Literal["below_p10", "usual", "above_p90"]
Status = Literal["raw", "corrected", "prevalidated", "validated", "unknown"]
Method = Literal["reconstituted", "computed", "expert", "unknown"]
Quality = Literal["doubtful", "unqualified", "good", "unknown"]
Influence = Literal["unknown", "none", "low_flows", "strong", "high_flows"]
Flow = Annotated[float | None, Field(description="m³/s. null : pas de valeur publiée. 0 : débit nul publié")]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Period(Model):
    """Premier et dernier jour qui ont une valeur."""
    from_: Annotated[date, Field(alias="from")]
    to: date


class Gap(Period):
    """Premier et dernier jour sans valeur."""
    days: int


class FlatRun(Period):
    """Au moins 30 jours de suite au même débit, non nul."""
    days: int
    m3s: float


class Availability(Model):
    status: Annotated[State, Field(description="90 % ou plus : normal. De 80 à moins de 90 % : partial. Moins : disabled")]
    min_percent: Annotated[int, Field(description="Part des valeurs à la date la moins fournie, arrondie vers le bas")]
    least_covered_date: str
    june_to_september_median_m3s: Annotated[float | None, Field(description="null sous 90 % des jours de ces quatre mois")]


class StationInfluence(Model):
    local: Influence
    general: Influence


class Station(Model):
    code: str
    name: str
    site: Annotated[str, Field(description="Code du site : jamais accepté comme station")]
    region: str
    lat: float
    lon: float
    basin_km2: float
    group: Literal["regional", "large_river"]
    influence: StationInfluence
    period: Period
    filled_days: int
    zero_days: int
    complete_years: Annotated[int, Field(description="Années finies d'au moins 350 jours renseignés")]
    gap_count: int
    longest_gap: Gap | None
    flat_runs: list[FlatRun]
    low_month: Annotated[int | None, Field(description="Mois au débit médian le plus bas, 1991-2020")]
    high_month: int | None
    default_reference: Annotated[ReferenceName, Field(description="Référence servie sans ref : la première qui n'est pas désactivée")]
    references: dict[ReferenceName, Availability]


class Reference(Model):
    from_: Annotated[int, Field(alias="from")]
    to: int
    window_days: int
    status: Annotated[State, Field(description="disabled : seuils et classes valent tous null")]
    min_percent: int


class Day(Model):
    date: date
    m3s: Flow
    p10: float | None
    median: float | None
    p90: float | None
    class_: Annotated[FlowClass | None, Field(alias="class", description="Calculée avant tout arrondi ; un débit égal au seuil est usual")]
    status: Status | None
    method: Method | None
    quality: Quality | None


class Summary(Model):
    days: int
    filled: int
    complete: Annotated[bool, Field(description="Année finie d'au moins 350 jours renseignés")]
    in_progress: Annotated[bool, Field(description="L'année n'était pas finie à l'extraction")]
    revisable: Annotated[bool, Field(description="Année en cours, ou année précédente avec des jours non validés")]
    unvalidated_days: Annotated[int, Field(description="Jours renseignés que le producteur n'a pas encore validés")]
    status_days: dict[Status, int]
    flat_runs: list[FlatRun]


class Year(Model):
    station: str
    year: int
    period: Period
    reference: Reference
    days: Annotated[list[Day], Field(description="Tous les jours du calendrier, 365 ou 366")]
    summary: Summary
    revision: Annotated[str, Field(description="Empreinte du contenu : ne change que si ces valeurs changent")]


class Thresholds(Model):
    p10: float | None
    median: float | None
    p90: float | None
    values: int
    possible: int


class DateEntry(Model):
    year: int
    m3s: Flow
    class_: Annotated[FlowClass | None, Field(alias="class")]
    status: Status | None
    method: Method | None
    quality: Quality | None


class Dates(Model):
    station: str
    date: Annotated[str, Field(description="mm-jj")]
    period: Period
    reference: Reference
    thresholds: Thresholds | None
    years: Annotated[list[DateEntry], Field(description="Années de la période où cette date existe. m3s null : un vrai trou")]
    revision: str


class Landscape(Model):
    """Grille année x 366 jours.

    m3s[a][j] est le débit de l'année first_year + a, au rang j d'un calendrier bissextile : 0 le 1er janvier,
    59 le 29 février, 60 le 1er mars, 365 le 31 décembre. Aucune année n'est sautée, même vide.
    null : pas de valeur. 0 : débit nul publié. Le rang 59 vaut toujours null hors année bissextile, car la date
    n'existe pas : relier alors les rangs 58 et 60. Avant period.from et après period.to, null n'est pas un trou.
    """
    station: str
    unit: Literal["m3/s"]
    first_year: int
    last_year: int
    leap_day_index: Literal[59]
    period: Period
    max_m3s: float
    m3s: list[Annotated[list[float | None], Field(min_length=366, max_length=366)]]


class Summer(Model):
    year: int
    station_days: int
    below_p10: int
    percent: float


class Excluded(Model):
    code: str
    name: str
    reason: Literal["reference_disabled"]


class LowestSummers(Model):
    """Les quatre étés (juin à septembre) où la part de jours sous le 10e centile est la plus forte, par date et sans classement."""
    reference: ReferenceName
    from_year: int
    to_year: int
    stations: Annotated[int, Field(description="Dénominateur : stations dont la référence n'est pas désactivée")]
    excluded: list[Excluded]
    years: list[Summer]


class ReferenceChange(Model):
    """Débit médian de juin à septembre, 1991-2020 comparé à 1971-2000."""
    stations: int
    lower: int
    median_percent: float | None
    min_percent: float | None
    max_percent: float | None


class Findings(Model):
    lowest_summers: LowestSummers
    low_months: Annotated[dict[str, int], Field(description="Mois le plus bas vers nombre de stations")]
    reference_change: ReferenceChange


class Rules(Model):
    window_days: int
    normal_percent: int
    partial_percent: int
    complete_year_days: int
    flat_run_days: int
    stale_after_days: int


class RefusedStation(Model):
    code: str
    checked_at: Annotated[datetime, Field(description="Dernière vérification acceptée de cette station")]


class Meta(Model):
    snapshot: str
    checked_at: Annotated[datetime, Field(description="Dernier import réussi, même si des stations y ont été refusées : chacune a sa date dans refused_stations")]
    stale: Annotated[bool, Field(description="Vrai après 14 jours sans vérification réussie")]
    sample: Annotated[bool, Field(description="Vrai si l'application sert l'extrait de test")]
    period: Period
    stations: int
    rows: int
    empty_rows: int
    rules: Rules
    findings: Findings
    refused_stations: Annotated[list[RefusedStation], Field(
        description="Stations dont la dernière réponse avait trop perdu : leur copie précédente reste servie")]
    attribution: str
    source: str


class Problem(Model):
    code: str
    message: str


# ------------------------------------------------------------------ instantané
def now() -> datetime:
    return datetime.now(UTC)


def current() -> Path:
    return (Path(os.environ.get("DATA_DIR", "/data")) / "current").resolve()


def read_meta() -> tuple[str, dict] | None:
    folder = current()
    try:
        return folder.name, json.loads((folder / "meta.json").read_text())
    except FileNotFoundError:
        return None


def is_stale(meta: dict) -> bool:
    return now() - datetime.fromisoformat(meta["checked_at"]) > STALE_AFTER


def snapshot() -> dict | None:
    """Pour /health. extracted_at est la dernière vérification réussie."""
    found = read_meta()
    if not found:
        return None
    name, meta = found
    return {"snapshot": name, "extracted_at": meta["checked_at"], "stale": is_stale(meta)}


def problem(status: int, code: str, message: str, **more) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message} | more, {"Cache-Control": "no-store"} if status == 503 else None)


def missing() -> HTTPException:
    return problem(503, "no_snapshot", "Aucune donnée importée")


@lru_cache(maxsize=len(PANEL))
def parsed(file: Path) -> tuple[dict, str]:
    """Fichier d'une station et son empreinte. Un instantané ne change jamais : le chemin suffit comme clé."""
    raw = file.read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def located(code: str, kind: str) -> Path:
    """Fichier préparé de la station. Un code de site est refusé avec son explication."""
    if re.fullmatch("[0-9A-Z]{8}", code):
        raise problem(422, "site_code", f"{code} est un code de site. Un site peut réunir plusieurs stations et compter plusieurs "
                      "fois le même jour. Utilisez le code d'une station, en 10 caractères.",
                      stations=[s["code_station"] for s in PANEL if s["code_site"] == code])
    if not re.fullmatch("[0-9A-Z]{10}", code):
        raise problem(422, "invalid_parameter", "Le code d'une station a 10 caractères, chiffres ou majuscules.", parameter="code")
    folder = current()
    if not (folder / "meta.json").exists():
        raise missing()
    file = folder / kind / f"{code}.json"
    if not file.exists():
        raise problem(404, "unknown_station", f"La station {code} ne fait pas partie du panel.")
    return file


def cached(request: Request, seed: str) -> tuple[dict, bool]:
    """En-têtes de cache, avec un ETag tiré des données, de la version et de la question ; vrai si le client l'a déjà."""
    etag = f'"{hashlib.sha256(f"{VERSION}|{seed}|{request.url.path}?{request.url.query}".encode()).hexdigest()[:32]}"'
    asked = [tag.strip().removeprefix("W/") for tag in request.headers.get("if-none-match", "").split(",")]
    return {"ETag": etag, "Cache-Control": CACHE}, etag in asked or "*" in asked


def answer(request: Request, seed: str, build) -> Response:
    """Réponse JSON, ou 304 sans rien calculer."""
    headers, known = cached(request, seed)
    return Response(status_code=304, headers=headers) if known else Response(build(), media_type="application/json", headers=headers)


def prepared(request: Request, file: Path) -> Response:
    try:
        content = file.read_bytes()
    except FileNotFoundError:
        raise missing() from None
    return answer(request, hashlib.sha256(content).hexdigest(), lambda: content)


def dump(value: dict) -> bytes:
    """JSON compact, avec l'empreinte du contenu pour les liens partagés."""
    raw = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    return raw[:-1] + f',"revision":"{hashlib.sha256(raw).hexdigest()[:12]}"}}'.encode()


# ------------------------------------------------------------------ lecture d'une station
def flow_fields(file: dict, index: int) -> dict:
    flow = file["flows"][index]
    if flow is None:
        return {"m3s": None, "status": None, "method": None, "quality": None}
    status, method, quality = file["kinds"][file["codes"][index]]
    return {"m3s": flow / 1000, "status": STATUS.get(status, "unknown"), "method": METHOD.get(method, "unknown"),
            "quality": QUALITY.get(quality, "unknown")}


def reference_of(file: dict, ref: str) -> tuple[dict, list | None]:
    """Description de la référence, et ses seuils si elle n'est pas désactivée."""
    found, (begin, end) = file["references"][ref], hydro.REFERENCES[ref]
    described = {"from": begin, "to": end, "window_days": 2 * hydro.HALF_WINDOW + 1,
                 "status": found["status"], "min_percent": found["min_percent"]}
    return described, None if found["status"] == "disabled" else found["thresholds"]


def m3s(threshold: list | None) -> dict:
    values = threshold[:3] if threshold else [None] * 3
    return {name: value if value is None else value / 10_000 for name, value in zip(("p10", "median", "p90"), values, strict=True)}


def year_of(code: str, file: dict, year: int, ref: str) -> bytes:
    start = (year - file["first_year"]) * 366
    reference, limits = reference_of(file, ref)
    days, status_days = [], {}
    for rank, mmdd in enumerate(hydro.MMDD):
        if rank == hydro.LEAP_RANK and not isleap(year):
            continue
        fields, limit = flow_fields(file, start + rank), limits and limits[rank]
        days.append({"date": f"{year}-{mmdd}", "m3s": fields.pop("m3s"), **m3s(limit),
                     "class": hydro.flow_class(file["flows"][start + rank], limit), **fields})
        if fields["status"]:
            status_days[fields["status"]] = status_days.get(fields["status"], 0) + 1
    filled, in_progress = sum(status_days.values()), year > file["ended_year"]
    unvalidated = filled - status_days.get("validated", 0)
    return dump({
        "station": code, "year": year, "period": {"from": file["from"], "to": file["to"]}, "reference": reference, "days": days,
        "summary": {"days": len(days), "filled": filled, "complete": filled >= COMPLETE_DAYS and not in_progress,
                    "in_progress": in_progress, "revisable": in_progress or (year == file["ended_year"] and unvalidated > 0),
                    "unvalidated_days": unvalidated, "status_days": status_days,
                    "flat_runs": [run for run in file["flat_runs"] if run["from"] <= f"{year}-12-31" and run["to"] >= f"{year}-01-01"]}})


def dates_of(code: str, file: dict, mmdd: str, ref: str) -> bytes:
    rank, first = hydro.RANK[mmdd], file["first_year"]
    reference, limits = reference_of(file, ref)
    limit = limits and limits[rank]
    years = []
    for index in range(rank, len(file["flows"]), 366):
        year = first + index // 366
        if file["from"] <= f"{year}-{mmdd}" <= file["to"] and (rank != hydro.LEAP_RANK or isleap(year)):
            fields = flow_fields(file, index)
            years.append({"year": year, "m3s": fields.pop("m3s"), "class": hydro.flow_class(file["flows"][index], limit), **fields})
    return dump({"station": code, "date": mmdd, "period": {"from": file["from"], "to": file["to"]}, "reference": reference,
                 "thresholds": limit and m3s(limit) | {"values": limit[3], "possible": limit[4]}, "years": years})


def table(code: str, file: dict, begin: str, end: str) -> Iterator[str]:
    """CSV par année, une ligne par jour du calendrier ; débit et codes vides quand rien n'est publié."""
    yield "\ufeffstation,date,m3s,status_code,status,method_code,method,quality_code,quality\r\n"
    for year in range(int(begin[:4]), int(end[:4]) + 1):
        lines = []
        for index, day in hydro.dates(year, year):
            if begin <= day <= end:
                flow = file["flows"][(year - file["first_year"]) * 366 + index]
                if flow is None:
                    lines.append(f"{code},{day},,,,,,,\r\n")
                    continue
                kind = file["kinds"][file["codes"][(year - file["first_year"]) * 366 + index]]
                names = (STATUS.get(kind[0], "unknown"), METHOD.get(kind[1], "unknown"), QUALITY.get(kind[2], "unknown"))
                lines.append(f"{code},{day},{flow // 1000}.{flow % 1000:03},{kind[0]},{names[0]},{kind[1]},{names[1]},{kind[2]},{names[2]}\r\n")
        yield "".join(lines)


# ------------------------------------------------------------------ accès
NO_DATA = {503: {"model": Problem, "description": "Aucune donnée importée"}}
REFUSED = NO_DATA | {404: {"model": Problem, "description": "Station inconnue, ou aucune donnée dans cette période (bornes jointes)"},
                     422: {"model": Problem, "description": "Paramètre invalide, ou code de site à la place d'un code de station"}}
Code = Annotated[str, PathParameter(description="Code de station Hub'Eau, 10 caractères")]
Ref = Annotated[ReferenceName | None, Query(description="Période de référence ; sinon, default_reference de la station")]


@router.get("/meta", response_model=Meta, responses=NO_DATA)
def meta(response: Response) -> dict:
    found = read_meta()
    if not found:
        raise missing()
    name, data = found
    response.headers["Cache-Control"] = "no-cache"
    return {
        "snapshot": name, "stale": is_stale(data),
        **{key: data[key] for key in ("checked_at", "sample", "period", "stations", "rows", "empty_rows", "findings")},
        "rules": {"window_days": 2 * hydro.HALF_WINDOW + 1, "normal_percent": hydro.NORMAL_PERCENT,
                  "partial_percent": hydro.PARTIAL_PERCENT, "complete_year_days": COMPLETE_DAYS,
                  "flat_run_days": hydro.FLAT_DAYS, "stale_after_days": STALE_AFTER.days},
        # Absent d'un instantané de la version 1.0.2.
        "refused_stations": [{"code": code, "checked_at": data["station_checked_at"][code]} for code in data.get("refused", [])],
        "attribution": "Hub'Eau, base PHyC, Licence ouverte", "source": "https://hubeau.eaufrance.fr/page/api-hydrometrie",
    }


@router.get("/stations", response_model=list[Station], responses=NO_DATA)
def stations(request: Request) -> Response:
    return prepared(request, current() / "stations.json")


@router.get("/stations/{code}/years/{year}", response_model=Year, responses=REFUSED)
def year(request: Request, code: Code, year: Annotated[int, PathParameter(ge=1, le=9999)], ref: Ref = None) -> Response:
    """Profil d'une année. Une année sans aucune valeur au milieu de la période est rendue vide, pas refusée."""
    file, seed = parsed(located(code, "stations"))
    if not int(file["from"][:4]) <= year <= int(file["to"][:4]):
        raise problem(404, "no_data_in_year", f"Pas de données en {year}. Cette station : {file['from']} à {file['to']}.",
                      **{"from": file["from"], "to": file["to"]})
    return answer(request, seed, lambda: year_of(code, file, year, ref or hydro.default_reference(file["references"])))


@router.get("/stations/{code}/dates/{mmdd}", response_model=Dates, responses=REFUSED)
def dates(request: Request, code: Code, mmdd: Annotated[str, PathParameter(description="mm-jj, 02-29 compris")],
          ref: Ref = None) -> Response:
    """La même date, année après année."""
    file, seed = parsed(located(code, "stations"))
    if mmdd not in hydro.RANK:
        raise problem(422, "invalid_date", "La date s'écrit mm-jj, par exemple 08-15.", parameter="mmdd")
    return answer(request, seed, lambda: dates_of(code, file, mmdd, ref or hydro.default_reference(file["references"])))


@router.get("/stations/{code}/landscape", response_model=Landscape, responses=REFUSED)
def landscape(request: Request, code: Code) -> Response:
    return prepared(request, located(code, "landscapes"))


def day_of(text: str, name: str) -> str:
    try:
        return date.fromisoformat(text if re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", text) else "").isoformat()
    except ValueError:
        raise problem(422, "invalid_date", "La date s'écrit aaaa-mm-jj et doit exister.", parameter=name) from None


def asked_days(code: Code, begin: Annotated[str | None, Query(alias="from", description="aaaa-mm-jj")] = None,
               end: Annotated[str | None, Query(alias="to", description="aaaa-mm-jj")] = None) -> tuple[dict, str, str, str]:
    """Fichier de la station, son empreinte et les bornes ramenées à sa période."""
    file, seed = parsed(located(code, "stations"))
    first = day_of(begin, "from") if begin is not None else file["from"]
    last = day_of(end, "to") if end is not None else file["to"]
    if begin is not None and end is not None and first > last:
        raise problem(422, "invalid_date", "La première date doit précéder la dernière.", parameter="from")
    first, last = max(first, file["from"]), min(last, file["to"])
    if first > last:
        raise problem(404, "no_data_in_period", f"Pas de données. Cette station : {file['from']} à {file['to']}.",
                      **{"from": file["from"], "to": file["to"]})
    return file, seed, first, last


def packed(code: str, file: dict, first: str, last: str) -> bytes:
    """CSV compressé : dix fois moins de mémoire que le texte tant que le client le reçoit."""
    deflate = zlib.compressobj(6, wbits=31)
    return b"".join([*(deflate.compress(lines.encode()) for lines in table(code, file, first, last)), deflate.flush()])


def unpacked(raw: bytes) -> Iterator[bytes]:
    inflate = zlib.decompressobj(31)
    while raw:
        yield inflate.decompress(raw, 65536)
        raw = inflate.unconsumed_tail


def accepts_gzip(header: str) -> bool:
    found = re.search(r"(?:^|,)\s*gzip\s*(?:;\s*q=([0-9.]+))?\s*(?:,|$)", header.lower())
    return bool(found) and (found[1] or "1").strip("0.") != ""


@router.get("/stations/{code}/export.csv", response_class=Response,
            responses=REFUSED | {200: {"content": {"text/csv": {}}, "description": "Une ligne par jour, m³/s et codes qualité"}})
async def export(request: Request, code: Code, asked: Annotated[tuple, Depends(asked_days)]) -> Response:
    """Débits de la station. Les bornes sont ramenées à sa période."""
    file, seed, first, last = asked
    gzip = accepts_gzip(request.headers.get("accept-encoding", ""))
    headers, known = cached(request, f"{seed}|{gzip}")
    headers |= {"Vary": "Accept-Encoding", "Content-Disposition": f'attachment; filename="debits-{code}-{first}-{last}.csv"'}
    if known:
        return Response(status_code=304, headers=headers)
    raw = await to_thread.run_sync(packed, code, file, first, last, limiter=EXPORTS)
    if gzip:
        return Response(raw, media_type="text/csv; charset=utf-8", headers=headers | {"Content-Encoding": "gzip"})
    return StreamingResponse(unpacked(raw), media_type="text/csv; charset=utf-8", headers=headers)
