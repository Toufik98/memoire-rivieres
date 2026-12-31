"""Calculs : calendrier, seuils, classes, disponibilité."""
from datetime import date

import pytest
from conftest import DOUBS, REFERENCE, sample

from app import hydro


@pytest.fixture(scope="module")
def doubs():
    return hydro.grid({date.fromisoformat(row["date_obs_elab"]): row["resultat_obs_elab"] and int(row["resultat_obs_elab"])
                       for row in sample(DOUBS)})


@pytest.mark.parametrize(("reference", "key"), [("1991-2020", "seuils_m3s"), ("1971-2000", "seuils_1971_2000_m3s")])
def test_b2_thresholds(doubs, reference, key):
    """B2, 29 février compris, pour les deux périodes."""
    thresholds = hydro.thresholds(*doubs, *hydro.REFERENCES[reference])
    for mmdd, expected in REFERENCE[key].items():
        if mmdd == "donnees":
            continue
        low, median, high, count, possible = thresholds[hydro.RANK[mmdd]]
        assert (low / 10_000, median / 10_000, high / 10_000) == (expected["p10"], expected["mediane"], expected["p90"])
        assert count == possible == expected["valeurs"]


def test_calendar():
    assert len(hydro.MMDD) == 366 and hydro.RANK["02-29"] == hydro.LEAP_RANK == 59 and hydro.RANK["12-31"] == 365
    assert hydro.position(date(1901, 3, 1), 1900) == 366 + 60


def test_months(doubs):
    medians = hydro.monthly_medians(*doubs, 1991, 2020)
    assert {str(month): value / 10_000 for month, value in medians.items()} == REFERENCE["mediane_par_mois_1991_2020_m3s"]


@pytest.mark.parametrize(("flow", "expected"), [
    (0, "below_p10"), (9, "below_p10"), (10, "usual"), (20, "usual"), (21, "above_p90"), (None, None)])
def test_class_limits(flow, expected):
    """Un débit égal au seuil reste dans la plage habituelle."""
    assert hydro.flow_class(flow, [100, 150, 200, 450, 450]) == expected
    assert hydro.flow_class(flow, None) is None


@pytest.mark.parametrize(("count", "state", "percent"), [
    (450, "normal", 100), (405, "normal", 90), (404, "partial", 89), (360, "partial", 80), (359, "disabled", 79), (0, "disabled", 0)])
def test_availability(count, state, percent):
    """La date la moins fournie décide ; le pourcentage est arrondi vers le bas (89,98 devient 89)."""
    full = [[1, 1, 1, 450, 450] for _ in range(366)]
    full[100] = [1, 1, 1, count, 450]
    found = hydro.availability(full)
    assert (found["status"], found["min_percent"]) == (state, percent)
    assert found["least_covered_date"] == (hydro.MMDD[100] if count < 450 else "01-01")


def test_window_wraps_and_ignores_missing():
    """Le 1er janvier compte les derniers jours de décembre ; une absence ne vaut pas zéro."""
    flows = {date(year, 12, 31): 1000 for year in range(1991, 2021)} | {date(1995, 1, 1): None}
    low, median, high, count, possible = hydro.thresholds(*hydro.grid(flows), 1991, 2020)[0]
    assert (low, median, high, count, possible) == (10_000, 10_000, 10_000, 30, 450)
    assert hydro.thresholds(*hydro.grid(flows), 1991, 2020)[180][:4] == [None, None, None, 0]


def test_gaps_and_flat_runs():
    flows = {date(2021, 1, 1): 5, date(2021, 3, 1): 5} | {date.fromordinal(date(2021, 3, 1).toordinal() + n): 5 for n in range(31)}
    flows |= {date.fromordinal(date(2021, 5, 1).toordinal() + n): 0 for n in range(40)}
    # Le 29 février 2021 n'existe pas : il n'allonge ni un trou ni un palier.
    assert hydro.gaps(*hydro.grid(flows)) == [{"from": "2021-01-02", "to": "2021-02-28", "days": 58},
                                              {"from": "2021-04-01", "to": "2021-04-30", "days": 30}]
    assert hydro.flat_runs(*hydro.grid(flows)) == [{"from": "2021-03-01", "to": "2021-03-31", "days": 31, "m3s": 0.005}]
