"""Calendrier de 366 rangs, seuils, classes et disponibilité des références.

Tout est en entiers : débits en litres par seconde, seuils en dixièmes de litre par seconde. Une grille est
une liste d'années de 366 rangs mises bout à bout, avec None pour toute absence, et sa première année.
"""
from calendar import isleap
from collections.abc import Iterator
from datetime import date, timedelta
from fractions import Fraction

MMDD = [f"{date(2000, 1, 1) + timedelta(n):%m-%d}" for n in range(366)]
RANK = {mmdd: rank for rank, mmdd in enumerate(MMDD)}
LEAP_RANK = RANK["02-29"]
REFERENCES = {"1991-2020": (1991, 2020), "1971-2000": (1971, 2000)}
HALF_WINDOW = 7
NORMAL_PERCENT, PARTIAL_PERCENT = 90, 80
FLAT_DAYS = 30
SUMMER = range(RANK["06-01"], RANK["09-30"] + 1)

type Threshold = list[int | None]  # p10, médiane, p90, valeurs présentes, valeurs possibles


def position(day: date, first_year: int) -> int:
    return (day.year - first_year) * 366 + RANK[f"{day:%m-%d}"]


def dates(first_year: int, last_year: int) -> Iterator[tuple[int, str]]:
    """Position dans la grille et date de chaque jour qui existe."""
    for year in range(first_year, last_year + 1):
        for rank, mmdd in enumerate(MMDD):
            if rank != LEAP_RANK or isleap(year):
                yield (year - first_year) * 366 + rank, f"{year}-{mmdd}"


def grid(flows: dict[date, int | None]) -> tuple[list[int | None], int]:
    """Grille du premier au dernier jour qui a une valeur."""
    filled = [day for day, flow in flows.items() if flow is not None]
    first = min(filled).year
    cells = [None] * ((max(filled).year - first + 1) * 366)
    for day in filled:
        cells[position(day, first)] = flows[day]
    return cells, first


def quantile(ordered: list[int], tenths: int) -> int:
    """Quantile à interpolation linéaire, exact en dixièmes d'unité."""
    low, part = divmod(tenths * (len(ordered) - 1), 10)
    return 10 * ordered[low] + (part * (ordered[low + 1] - ordered[low]) if part else 0)


def columns(cells: list[int | None], first_year: int, begin: int, end: int) -> list[list[int]]:
    """Pour chaque rang, les valeurs présentes des années demandées."""
    start, stop = max(begin - first_year, 0) * 366, max(end + 1 - first_year, 0) * 366
    return [[flow for flow in cells[start + rank:stop:366] if flow is not None] for rank in range(366)]


def thresholds(cells: list[int | None], first_year: int, begin: int, end: int) -> list[Threshold]:
    """Seuils de chaque date sur 15 jours glissants ; le 1er janvier suit le 31 décembre."""
    found = columns(cells, first_year, begin, end)
    possible = [sum(rank != LEAP_RANK or isleap(year) for year in range(begin, end + 1)) for rank in range(366)]
    result = []
    for rank in range(366):
        window = [(rank + shift) % 366 for shift in range(-HALF_WINDOW, HALF_WINDOW + 1)]
        ordered = sorted(flow for near in window for flow in found[near])
        values = [quantile(ordered, tenths) for tenths in (1, 5, 9)] if ordered else [None] * 3
        result.append([*values, len(ordered), sum(possible[near] for near in window)])
    return result


def availability(found: list[Threshold]) -> dict:
    """Règle du pilote : la date la moins fournie de l'année décide. Le pourcentage est arrondi vers le bas."""
    rank = min(range(366), key=lambda r: (Fraction(found[r][3], found[r][4]), r))
    count, possible = found[rank][3:]
    status = ("normal" if 100 * count >= NORMAL_PERCENT * possible else
              "partial" if 100 * count >= PARTIAL_PERCENT * possible else "disabled")
    return {"status": status, "min_percent": 100 * count // possible, "least_covered_date": MMDD[rank]}


def default_reference(references: dict[str, dict]) -> str:
    """Première période qui n'est pas désactivée. À défaut, 1991-2020 et son état « disabled »."""
    return next((name for name in REFERENCES if references[name]["status"] != "disabled"), next(iter(REFERENCES)))


def flow_class(flow: int | None, threshold: Threshold | None) -> str | None:
    """Comparaison avant tout arrondi. Un débit égal au seuil est dans la plage habituelle."""
    if flow is None or threshold is None or threshold[0] is None:
        return None
    return "below_p10" if 10 * flow < threshold[0] else "above_p90" if 10 * flow > threshold[2] else "usual"


def monthly_medians(cells: list[int | None], first_year: int, begin: int, end: int) -> dict[int, int]:
    months = {}
    for rank, flows in enumerate(columns(cells, first_year, begin, end)):
        months.setdefault(int(MMDD[rank][:2]), []).extend(flows)
    return {month: quantile(sorted(flows), 5) for month, flows in months.items() if flows}


def summer_median(cells: list[int | None], first_year: int, begin: int, end: int) -> int | None:
    """Médiane de juin à septembre, si au moins 90 % des jours ont une valeur."""
    found = columns(cells, first_year, begin, end)
    flows = sorted(flow for rank in SUMMER for flow in found[rank])
    enough = 100 * len(flows) >= NORMAL_PERCENT * len(SUMMER) * (end - begin + 1)
    return quantile(flows, 5) if enough else None


def gaps(cells: list[int | None], first_year: int) -> list[dict]:
    """Suites de jours sans valeur entre la première et la dernière valeur."""
    found, missing = [], None
    for index, day in dates(first_year, first_year + len(cells) // 366 - 1):
        if cells[index] is not None:
            if missing:
                found.append(missing)
            missing = {"from": None, "to": None, "days": 0}
        elif missing:
            missing |= {"from": missing["from"] or day, "to": day, "days": missing["days"] + 1}
    return [gap for gap in found if gap["days"]]


def flat_runs(cells: list[int | None], first_year: int) -> list[dict]:
    """Suites d'au moins 30 jours au débit identique et non nul."""
    found, run = [], {"m3s": None}
    for index, day in dates(first_year, first_year + len(cells) // 366 - 1):
        if cells[index] and cells[index] == run["m3s"]:
            run |= {"to": day, "days": run["days"] + 1}
        else:
            run = {"from": day, "to": day, "days": 1, "m3s": cells[index]}
            found.append(run)
    return [run | {"m3s": run["m3s"] / 1000} for run in found if run["m3s"] and run["days"] >= FLAT_DAYS]
