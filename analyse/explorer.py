# /// script
# requires-python = ">=3.12"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Exploration reproductible des données de « Mémoire des rivières ».

    uv run analyse/explorer.py                télécharge ce qui a changé, puis analyse
    uv run analyse/explorer.py --hors-ligne   analyse les fichiers déjà présents
    uv run analyse/explorer.py --panel        remesure les candidates et refait le panel (environ 250 appels)
    uv run analyse/explorer.py --reference    régénère aussi analyse/reference/

Écrit analyse/resultats.json, analyse/panel.json et data/derive/. Aucun résultat n'est saisi à la main.
"""
import argparse, datetime as dt, gzip, hashlib, json, pathlib, time, urllib.error, urllib.parse, urllib.request, zlib

import duckdb

RACINE = pathlib.Path(__file__).resolve().parent.parent
BRUT, DERIVE, TMP, REF = RACINE / "data/raw", RACINE / "data/derive", RACINE / "data/tmp", RACINE / "analyse/reference"
MANIFESTE, PANEL = BRUT / "manifeste.json", RACINE / "analyse/panel.json"
HUB = "https://hubeau.eaufrance.fr/api/v2/hydrometrie"
PORTAIL = "https://www.hydro.eaufrance.fr/stationhydro/ajax/{}/series"
FICHE = "https://www.data.gouv.fr/api/1/datasets/donnees-aux-stations-hydrometriques/"
AGENT = {"User-Agent": "exploration-donnees-ouvertes/1.0", "Accept-Encoding": "gzip"}
PAUSE = 0.3  # secondes entre deux appels, sans parallélisme
TRANCHES = [("1800-01-01", "1959-12-31"), ("1960-01-01", "1999-12-31"), ("2000-01-01", "2099-12-31")]  # évite de relire l'ancien quand seul le récent change
CHAMPS = "code_site,code_station,date_obs_elab,resultat_obs_elab,date_prod,code_statut,code_methode,code_qualification"
FENETRE = ("1970-01-01", "2025-12-31")
ANNEES_CONTROLE = (1976, 2020)
REFERENCE = "U251201001"

CRITERES = {
    "fenetre": FENETRE,
    "socle": "station en service, type STD ou DEB, ouverte avant 1970",
    "jour_renseigne": "ligne QmnJ dont le résultat n'est pas vide ; le nombre de lignes ne suffit pas, l'API sert aussi des lignes sans valeur",
    "paliers": "au plus 2 % des jours de la fenêtre dans une suite d'au moins 30 jours de débit identique et non nul",
    "regional": "influence locale et générale nulle ou faible ; 8 plus anciennes par région hydrographique (1er caractère du code) ; "
                "au moins 95 % de jours renseignés dans la fenêtre ; candidates essayées par nombre de lignes décroissant, puis par bassin décroissant ; la première conforme est gardée",
    "grand_cours_eau": "bassin d'au moins 14 000 km², au moins 90 % de jours renseignés, cours d'eau absent du groupe régional ; "
                       "on garde le plus grand bassin conforme par cours d'eau, influence indiquée",
}


# ---------------------------------------------------------------- acquisition
def appel(url, **params):
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for essai in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=120) as r:
                b = r.read(80_000_000)
            time.sleep(PAUSE)
            return json.loads(gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b)
        except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code < 500 or essai == 2:
                raise
            time.sleep(5 * (essai + 1))


def tout_lire(q):
    """Suit le curseur au-delà de 20 000 lignes et vérifie le compte annoncé."""
    r = page = appel(f"{HUB}/obs_elab", **q, size=20000, fields=CHAMPS)
    while page["next"]:
        page = appel(page["next"].replace("http://", "https://"))
        r["data"] += page["data"]
    if r["count"] != len(r["data"]):
        raise SystemExit(f"{q} : {len(r['data'])} lignes reçues pour {r['count']} annoncées")
    return r


def deposer(nom, donnees, manifeste, **infos):
    b = gzip.compress(json.dumps(donnees, ensure_ascii=False, separators=(",", ":")).encode(), mtime=0)
    chemin = BRUT / f"{nom}.json.gz"
    chemin.parent.mkdir(parents=True, exist_ok=True)
    chemin.write_bytes(b)
    manifeste[nom] = {"fichier": f"{nom}.json.gz", "octets": len(b), "sha256": hashlib.sha256(b).hexdigest(),
                      "extrait_le": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), **infos}
    MANIFESTE.write_text(json.dumps(manifeste, ensure_ascii=False, indent=1))


def frais(nom, manifeste, heures=24):
    v = manifeste.get(nom)
    return v and (BRUT / v["fichier"]).exists() and dt.datetime.now(dt.UTC) - dt.datetime.fromisoformat(v["extrait_le"]) < dt.timedelta(hours=heures)


def lire(nom):
    return json.loads(gzip.decompress((BRUT / f"{nom}.json.gz").read_bytes()))


def referentiels(manifeste):
    for nom in ("stations", "sites"):
        if frais(nom, manifeste, 24 * 7):
            continue
        r = appel(f"{HUB}/referentiel/{nom}", size=10000)
        if r["count"] != len(r["data"]):
            raise SystemExit(f"{nom} : {len(r['data'])} lignes reçues pour {r['count']} annoncées")
        # commentaires et descriptifs libres écartés dès la réception : inutiles ici et susceptibles de nommer des personnes
        L = [{k: v for k, v in x.items() if not k.startswith(("commentaire", "descriptif", "geometry", "uri"))} for x in r["data"]]
        deposer(nom, L, manifeste, url=f"{HUB}/referentiel/{nom}?size=10000", lignes=len(L))


def etat_archives():
    """Teste les liens de la fiche data.gouv.fr sans télécharger les archives."""
    R = []
    for r in appel(FICHE)["resources"]:
        if "mdrive" not in r["url"] and "attachments" not in r["url"]:
            continue
        url = r["url"] + ("/download" if "mdrive" in r["url"] else "")
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT | {"Range": "bytes=0-1023"}), timeout=60) as x:
                b = x.read(1024)
                if x.headers.get("Content-Encoding") == "gzip":
                    b = zlib.decompressobj(31).decompress(b)
                refus = b.lstrip()[:9].lower().startswith((b"<!doctype", b"<html"))
                code, constat = x.status, "page HTML à la place du fichier (« Requête non autorisée »)" if refus else "fichier servi"
        except urllib.error.HTTPError as e:
            code, constat = e.code, "partage introuvable" if e.code == 404 else "erreur"
        R.append({"ressource": r["id"], "titre": r["title"], "description": r.get("description"), "url": r["url"], "modifiee_le": r["last_modified"], "http": code, "constat": constat})
        time.sleep(PAUSE)
    return R


def ouvrir_base():
    c = duckdb.connect()
    TMP.mkdir(parents=True, exist_ok=True)
    c.execute(f"set threads=4; set memory_limit='1500MB'; set TimeZone='UTC'; set temp_directory='{TMP}'")
    c.execute(f"""create table stations as select * from read_json('{BRUT}/stations.json.gz', sample_size=-1)""")
    c.execute(f"""create table sites as select * from read_json('{BRUT}/sites.json.gz', sample_size=-1)""")
    return c


def qualite(station, jours):
    """Part de jours réellement renseignés et part de jours figés, lues sur les valeurs."""
    L = sorted((x["date_obs_elab"], x["resultat_obs_elab"]) for x in tout_lire(dict(code_entite=station, grandeur_hydro_elab="QmnJ", date_debut_obs_elab=FENETRE[0], date_fin_obs_elab=FENETRE[1]))["data"]
               if x["resultat_obs_elab"] is not None)
    figes = suite = 0
    for i, (j, v) in enumerate(L):
        suite = suite + 1 if i and v == L[i - 1][1] and (dt.date.fromisoformat(j[:10]) - dt.date.fromisoformat(L[i - 1][0][:10])).days == 1 else 1
        if v > 0 and suite >= 30:
            figes += 30 if suite == 30 else 1
    return {"renseignes_pct": round(100 * len(L) / jours, 2), "figes_pct": round(100 * figes / jours, 2)}


def choisir_panel(c, manifeste):
    base = """select s.code_station, s.libelle_station, s.code_site, s.libelle_region, s.longitude_station, s.latitude_station, s.influence_locale_station,
        i.influence_generale_site, i.surface_bv, s.code_cours_eau, s.libelle_cours_eau, left(s.code_site,1) as region_hydro, s.date_ouverture_station::date::varchar as ouverte_le
        from stations s join sites i using (code_site) where s.en_service and s.type_station in ('STD','DEB') and s.date_ouverture_station < '1970-01-01'"""
    lignes = lambda q: [dict(zip([d[0] for d in r.description], x)) for r in [c.execute(q)] for x in r.fetchall()]
    A = lignes(f"select * from ({base}) where influence_locale_station=1 and influence_generale_site=1 qualify row_number() over (partition by region_hydro order by ouverte_le, code_station) <= 8 order by code_station")
    B = lignes(f"select * from ({base}) where surface_bv >= 14000 order by surface_bv desc, code_station")
    jours = (dt.date.fromisoformat(FENETRE[1]) - dt.date.fromisoformat(FENETRE[0])).days + 1
    compte = {}
    for x in A + B:
        if x["code_station"] not in compte:
            compte[x["code_station"]] = appel(f"{HUB}/obs_elab", code_entite=x["code_station"], grandeur_hydro_elab="QmnJ", size=1, date_debut_obs_elab=FENETRE[0],
                                              date_fin_obs_elab=FENETRE[1], fields="code_station")["count"]
        x["lignes_pct"] = round(100 * compte[x["code_station"]] / jours, 2)
    regional, grands, ecartees = {}, {}, []

    def essayer(x, cle, groupe, seuil, retenues):
        if cle in retenues or x["lignes_pct"] < seuil:
            return
        x = x | {"groupe": groupe} | qualite(x["code_station"], jours)
        if x["renseignes_pct"] >= seuil and x["figes_pct"] <= 2:
            retenues[cle] = x
        else:
            ecartees.append({k: x[k] for k in ("code_station", "libelle_station", "groupe", "lignes_pct", "renseignes_pct", "figes_pct")})

    for x in sorted(A, key=lambda x: (-x["lignes_pct"], -(x["surface_bv"] or 0), x["code_station"])):
        essayer(x, x["region_hydro"], "regional", 95, regional)
    pris = {x["code_cours_eau"] for x in regional.values()}
    for x in B:
        if x["code_cours_eau"] not in pris:
            essayer(x, x["code_cours_eau"], "grand_cours_eau", 90, grands)
    P = sorted([*regional.values(), *grands.values()], key=lambda x: x["code_station"])
    PANEL.write_text(json.dumps({"criteres": CRITERES, "candidates_mesurees": len(compte), "etabli_le": dt.date.today().isoformat(),
                                 "regions_sans_station": sorted({x["region_hydro"] for x in A} - set(regional)), "ecartees_apres_lecture": ecartees, "stations": P}, ensure_ascii=False, indent=1) + "\n")
    return P


def series(panel, manifeste):
    codes = {x["code_station"] for x in panel}
    for nom in [n for n in manifeste if n.startswith("Qm") and n.split("/")[1].rsplit("-", 1)[0] not in codes]:  # stations sorties du panel
        (BRUT / manifeste.pop(nom)["fichier"]).unlink(missing_ok=True)
    MANIFESTE.write_text(json.dumps(manifeste, ensure_ascii=False, indent=1))
    for x in panel:
        s = x["code_station"]
        for g, tranches in (("QmnJ", TRANCHES), ("QmM", [("1800-01-01", "2099-12-31")])):
            for a, b in tranches:
                nom = f"{g}/{s}-{a[:4]}"
                if frais(nom, manifeste):
                    continue
                q = dict(code_entite=s, grandeur_hydro_elab=g, date_debut_obs_elab=a, date_fin_obs_elab=b)
                if nom in manifeste and appel(f"{HUB}/obs_elab", **q, size=1, date_debut_prod=manifeste[nom]["extrait_le"][:10], fields="code_station")["count"] == 0:
                    continue  # rien n'a été republié dans cette tranche depuis la dernière extraction
                r = tout_lire(q)
                deposer(nom, r["data"], manifeste, lignes=r["count"], url=f"{HUB}/obs_elab?" + urllib.parse.urlencode(q | {"size": 20000}))
        print(s, x["libelle_station"], flush=True)


def controle_portail(panel, manifeste):
    """Mêmes jours, lus sur HydroPortail (ressource citée par la fiche). Sert au contrôle, n'est pas redistribué."""
    codes = [x["code_station"] for x in panel]
    ancien = lire("hydroportail") if frais("hydroportail", manifeste, 24 * 30) else []
    L = [x for x in ancien if x["code_station"] in codes]
    lues = {x["code_station"] for x in L}
    if lues == set(codes) and len(L) == len(ancien):
        return
    for s in [s for s in codes if s not in lues]:
        for an in ANNEES_CONTROLE:
            r = appel(PORTAIL.format(s), **{"hydro_series[startAt]": f"01/01/{an}", "hydro_series[endAt]": f"31/12/{an}", "hydro_series[variableType]": "daily_variable",
                      "hydro_series[dailyVariable]": "QmnJ", "hydro_series[statusData]": "most_valid"})["series"]
            L += [{"code_station": s, "jour": p["t"][:10], "valeur": p["v"], "statut": p["s"], "qualification": p["q"], "unite": r["unit"]} for p in r["data"]]
            time.sleep(2)
    L.sort(key=lambda x: (x["code_station"], x["jour"]))
    deposer("hydroportail", L, manifeste, lignes=len(L), url=PORTAIL, annees=ANNEES_CONTROLE)


def piege_site(manifeste):
    if not frais("site_K4180010", manifeste, 24 * 30):
        r = appel(f"{HUB}/obs_elab", code_entite="K4180010", grandeur_hydro_elab="QmnJ", date_debut_obs_elab="1981-01-01", date_fin_obs_elab="2005-12-31", size=20000, fields=CHAMPS)
        s = appel(f"{HUB}/obs_elab", code_entite="K4180010", grandeur_hydro_elab="QmnJ", date_debut_obs_elab="2006-01-01", date_fin_obs_elab="2025-12-31", size=20000, fields=CHAMPS)
        deposer("site_K4180010", r["data"] + s["data"], manifeste, lignes=r["count"] + s["count"], url=f"{HUB}/obs_elab?code_entite=K4180010&grandeur_hydro_elab=QmnJ")


# ---------------------------------------------------------------- requêtes publiées avec leurs résultats
VUE = """create table debits as
select code_station as station, date_obs_elab::date as jour, resultat_obs_elab / 1000.0 as m3s, code_statut as statut, code_methode as methode, code_qualification as qualification, date_prod
from read_json('{brut}/{g}/*.json.gz', columns={{code_station:'VARCHAR', date_obs_elab:'VARCHAR', resultat_obs_elab:'DOUBLE', code_statut:'INT', code_methode:'INT', code_qualification:'INT', date_prod:'VARCHAR'}})"""
SEUILS = """create table seuils as  -- médiane et 10e centile des 15 jours autour de chaque date, sur 1991-2020
with cible as (select strftime(d, '%m-%d') as mmjj, row_number() over (order by d) as rang from (select unnest(generate_series(date '2000-01-01', date '2000-12-31', interval 1 day)) as d)),
     hist as (select station, m3s, rang from debits join cible on mmjj = strftime(jour, '%m-%d') where m3s is not null and year(jour) between 1991 and 2020)
select h.station, c.mmjj, count(*) as valeurs, quantile_cont(h.m3s, 0.1) as p10, median(h.m3s) as mediane, quantile_cont(h.m3s, 0.9) as p90
from cible c join hist h on least(abs(h.rang - c.rang), 366 - abs(h.rang - c.rang)) <= 7 group by all"""
SEUILS_ANCIENS = SEUILS.replace("table seuils", "table seuils_1971_2000").replace("1991-2020", "1971-2000").replace("1991 and 2020", "1971 and 2000")
DISPONIBILITE = """create table disponibilite as  -- part des valeurs possibles dans la fenêtre de 15 jours, par station, date et période de référence
with cible as (select strftime(d, '%m-%d') as mmjj, row_number() over (order by d) as rang from (select unnest(generate_series(date '2000-01-01', date '2000-12-31', interval 1 day)) as d)),
     possible as (select c.mmjj, sum(case when h.mmjj = '02-29' then 8 else 30 end) as n from cible c join cible h on least(abs(h.rang - c.rang), 366 - abs(h.rang - c.rang)) <= 7 group by all),
     s as (select '1971-2000' as periode, * from seuils_1971_2000 union all select '1991-2020', * from seuils)
select p.code_station as station, v.periode, possible.mmjj, coalesce(s.valeurs, 0) as valeurs, possible.n::int as possibles, 100.0 * coalesce(s.valeurs, 0) / possible.n as pct, s.p10, s.mediane, s.p90
from panel p cross join (values ('1971-2000'), ('1991-2020')) v(periode) cross join possible left join s on s.station = p.code_station and s.periode = v.periode and s.mmjj = possible.mmjj"""
ETATS = """select station, periode, round(min(pct),2) as pct, arg_min(mmjj, (pct, mmjj)) as date_la_moins_fournie,
  case when min(pct) >= 90 then 'normale' when min(pct) >= 80 then 'partielle' else 'désactivée' end as etat from disponibilite group by all order by station, periode"""
CONSTAT_1 = """
select year(d.jour) as annee, count(*) as jours_station, count(distinct d.station) as stations,
       count(*) filter (where d.m3s < s.p10) as sous_p10, round(100.0 * sous_p10 / jours_station, 1) as pct_sous_p10
from debits d join seuils s on s.station = d.station and s.mmjj = strftime(d.jour, '%m-%d')
where d.m3s is not null and month(d.jour) between 6 and 9 and year(d.jour) between 1970 and 2025
group by annee order by annee"""
CONSTAT_2 = """
with mois as (select station, month(jour) as mois, median(m3s) as m from debits where m3s is not null and year(jour) between 1991 and 2020 group by all)
select station, arg_max(mois, m) as mois_haut, arg_min(mois, m) as mois_bas, round(max(m), 2) as median_haut_m3s, round(min(m), 2) as median_bas_m3s,
       round(max(m) / nullif(min(m), 0), 1) as rapport
from mois group by station order by rapport desc, station"""
CONSTAT_3 = """
with p as (
  select station, case when year(jour) between 1971 and 2000 then 'a' end as p1, case when year(jour) between 1991 and 2020 then 'b' end as p2, m3s
  from debits where m3s is not null and month(jour) between 6 and 9 and year(jour) between 1971 and 2020
)
select station, round(median(m3s) filter (where p1 = 'a'), 3) as median_ete_1971_2000, round(median(m3s) filter (where p2 = 'b'), 3) as median_ete_1991_2020,
       round(100.0 * (median(m3s) filter (where p2 = 'b') / median(m3s) filter (where p1 = 'a') - 1), 1) as ecart_pct
from p group by station having count(*) filter (where p1 = 'a') >= 3294 and count(*) filter (where p2 = 'b') >= 3294 order by ecart_pct, station"""


def stabilite(lignes, stations):
    """Classement des étés quand on retire une station à la fois."""
    P = lignes(CONSTAT_1.replace("select year(d.jour) as annee", "select d.station, year(d.jour) as annee").replace("group by annee", "group by all"))
    rangs = []
    for s in stations:
        T = {}
        for x in P:
            if x["station"] != s:
                a = T.setdefault(x["annee"], [0, 0]); a[0] += x["sous_p10"]; a[1] += x["jours_station"]
        rangs.append(sorted(T, key=lambda a: (-T[a][0] / T[a][1], a)))
    return {"essais": len(rangs), "memes_quatre_premiers": sum(set(r[:4]) == {1976, 1990, 2003, 2022} for r in rangs), "1976_avant_2022": sum(r.index(1976) < r.index(2022) for r in rangs),
            "1990_avant_2003": sum(r.index(1990) < r.index(2003) for r in rangs), "cinquieme": {str(a): sum(r[4] == a for r in rangs) for a in sorted({r[4] for r in rangs})}}


def analyser(c, panel):
    def lignes(sql):
        r = c.execute(sql)
        cols = [d[0] for d in r.description]
        return [dict(zip(cols, x)) for x in r.fetchall()]
    un = lambda sql: lignes(sql)[0]
    c.execute(VUE.format(brut=BRUT, g="QmnJ"))
    c.execute(VUE.format(brut=BRUT, g="QmM").replace("table debits", "table mensuels"))
    c.execute(f"create table panel as select unnest(stations, recursive := true) from read_json('{PANEL}')")
    for q in (SEUILS, SEUILS_ANCIENS, DISPONIBILITE):
        c.execute(q)
    R = {}
    R["schema"] = lignes("select column_name as colonne, column_type as type from (describe debits)")
    R["grain"] = "débit moyen journalier (QmnJ) : une ligne par station et par jour (fuseau du jour non précisé par la documentation de l'API) ; clé (code_station, date_obs_elab, grandeur)"
    R["referentiel"] = {**un("select count(*) as stations, count(distinct code_site) as sites, count(*) filter (where en_service) as en_service from stations"),
                        "sites_a_plusieurs_stations": un("select count(*) as n from (select code_site from stations group by 1 having count(*)>1)")["n"]}
    R["volumes"] = un("""select count(*) as lignes, count(distinct station) as stations, count(distinct (station,jour)) as cles, count(*)-count(m3s) as valeurs_vides,
        count(*) filter (where m3s<0) as negatives, count(*) filter (where m3s=0) as nulles, min(jour)::varchar as debut, max(jour)::varchar as fin, min(date_prod) as production_min, max(date_prod) as production_max from debits""")
    R["codes"] = lignes("select statut, methode, qualification, count(*) as jours, count(distinct station) as stations, max(jour)::varchar as dernier from debits group by all order by jours desc, statut, methode, qualification")
    R["statut_par_periode"] = lignes("""select case when year(jour)<2020 then 'avant 2020' else year(jour)::varchar end as periode, count(*) as jours, count(*) filter (where statut=16) as validees,
        count(*) filter (where statut=12) as pre_validees, count(*) filter (where m3s is null) as vides, count(*) filter (where statut in (4,8)) as brutes_ou_corrigees, count(*) filter (where qualification not in (20)) as qualification_autre_que_bonne from debits group by periode order by periode""")
    R["stations"] = lignes(f"""with j as (select station, min(jour) filter (where m3s is not null) as debut, max(jour) filter (where m3s is not null) as fin, count(m3s) as jours, avg(m3s) filter (where year(jour) between 1991 and 2020) as module, median(m3s) as mediane, max(m3s) as maximum from debits group by station),
          t as (select station, jour, date_diff('day', lag(jour) over (partition by station order by jour), jour)-1 as trou from debits where m3s is not null),
          f as (select station, count(*) filter (where strftime(jour,'%m-%d')='02-29') as j29 from debits where m3s is not null group by station),
          a as (select station, count(*) filter (where n>=350) as completes, count(*) filter (where n<350) as incompletes from (select station, year(jour) as an, count(m3s) as n from debits where year(jour)<2026 group by all) group by station)
        select p.code_station as station, p.libelle_station as libelle, p.groupe, p.surface_bv as bassin_km2, debut::varchar as debut, fin::varchar as fin, jours, max(trou) as plus_long_trou_jours, count(*) filter (where trou>0) as trous,
          any_value(completes) as annees_completes, any_value(incompletes) as annees_incompletes, any_value(j29) as fevrier_29,
          round(any_value(module),2) as module_1991_2020_m3s, round(1000*any_value(module)/any_value(p.surface_bv),2) as litres_par_s_par_km2, round(any_value(maximum)/nullif(any_value(mediane),0),1) as max_sur_mediane
        from panel p join j on j.station=p.code_station join t on t.station=j.station join f on f.station=j.station join a on a.station=j.station group by all order by station""")
    R["fevrier_29"] = un("""with b as (select station, year(jour) as an, count(*) filter (where strftime(jour,'%m-%d')='02-28' and m3s is not null) as j28, count(*) filter (where strftime(jour,'%m-%d')='02-29' and m3s is not null) as j29,
          count(*) filter (where strftime(jour,'%m-%d')='03-01' and m3s is not null) as m01 from debits group by all)
        select count(*) filter (where bissextile and j28+m01=2) as attendus, count(*) filter (where bissextile and j28+m01=2 and j29=1) as presents, count(*) filter (where not bissextile and j29>0) as dates_impossibles
        from (select *, (an%4=0 and (an%100<>0 or an%400=0)) as bissextile from b)""")
    R["valeurs_figees"] = lignes("""with g as (select station, jour, m3s, jour - (row_number() over (partition by station, m3s order by jour))::int as grp from debits where m3s is not null)
        select station, m3s, min(jour)::varchar as debut, max(jour)::varchar as fin, count(*) as jours from g group by station, m3s, grp having count(*)>=30 order by jours desc, station, debut""")
    R["mensuel_contre_journalier"] = un("""with j as (select station, date_trunc('month',jour) as mois, avg(m3s) as m, count(m3s) as n from debits group by all)
        select count(*) as mois_complets, count(*) filter (where abs(j.m-q.m3s) <= greatest(0.001, 0.005*abs(q.m3s))) as ecart_max_demi_pct_ou_1_l_s, count(*) filter (where abs(j.m-q.m3s) <= 0.005*abs(q.m3s)) as ecart_max_demi_pct_strict, round(max(abs(j.m/nullif(q.m3s,0)-1)*100),1) as ecart_max_pct, round(quantile_cont(abs(j.m/nullif(q.m3s,0)-1)*100,0.99),3) as p99_ecart_pct, round(median(j.m/nullif(q.m3s,0)),6) as rapport_median
        from j join mensuels q on q.station=j.station and date_trunc('month',q.jour)=j.mois where j.n=day(last_day(j.mois)) and q.m3s is not null""")
    R["accord_hydroportail"] = lignes(f"""with h as (select code_station as station, jour::date as jour, valeur::double as v, statut, qualification, unite from read_json('{BRUT}/hydroportail.json.gz')),
          d as (select * from debits where year(jour) in {ANNEES_CONTROLE} and m3s is not null)
        select year(coalesce(h.jour,d.jour)) as annee, any_value(unite) as unite_annoncee_portail, count(*) filter (where h.jour is not null and d.jour is not null) as jours_communs, count(*) filter (where d.jour is null) as portail_seul,
          count(*) filter (where h.jour is null) as hubeau_seul, count(*) filter (where abs(h.v/1000-d.m3s)<0.0005) as identiques, count(*) filter (where abs(h.v/1000-d.m3s) <= 0.5001*pow(10, floor(log10(greatest(d.m3s, 0.000001)))-2) + 0.000001) as identiques_a_3_chiffres, round(max(abs(h.v/1000/nullif(d.m3s,0)-1))*100,3) as ecart_max_pct,
          count(*) filter (where h.statut=d.statut and h.qualification=d.qualification) as memes_codes
        from (select * from h where v is not null) h full join d on d.station=h.station and d.jour=h.jour group by annee order by annee""")
    c.execute(f"create table site as select * from read_json('{BRUT}/site_K4180010.json.gz')")
    R["piege_site"] = {"code_site": "K4180010", "series": lignes("""select coalesce(code_station,'(série du site, sans station)') as code_station, count(*) as jours, min(date_obs_elab)::varchar as debut, max(date_obs_elab)::varchar as fin from site group by all order by debut, code_station"""),
        **un("select count(*) as lignes, count(distinct date_obs_elab) as jours_distincts from site"),
        "ecart_entre_stations": un("""select count(*) as jours_communs, count(*) filter (where a.resultat_obs_elab=b.resultat_obs_elab) as identiques, round(max(abs(a.resultat_obs_elab-b.resultat_obs_elab))/1000,1) as ecart_max_m3s
            from site a join site b using (date_obs_elab) where a.code_station='K418001010' and b.code_station='K418001020'""")}
    R["mensuel_plus_grands_ecarts"] = lignes("""with j as (select station, date_trunc('month',jour) as mois, avg(m3s) as m, count(m3s) as n from debits group by all)
        select j.station, strftime(j.mois,'%Y-%m') as mois, round(j.m,3) as moyenne_des_jours_m3s, round(q.m3s,3) as mensuel_publie_m3s, round(100*(j.m/nullif(q.m3s,0)-1),1) as ecart_pct
        from j join mensuels q on q.station=j.station and date_trunc('month',q.jour)=j.mois where j.n=day(last_day(j.mois)) and abs(j.m-q.m3s) > greatest(0.001, 0.005*abs(q.m3s)) order by abs(j.m/nullif(q.m3s,0)-1) desc, j.station, j.mois""")
    PIRES = """select station, periode, min(pct) as pire, arg_min(mmjj, (pct, mmjj)) as date_la_moins_fournie, count(*) filter (where pct<90) as dates_sous_90_pct from disponibilite group by all"""
    R["disponibilite_seuils"] = {
        "regle": "pour chacune des 366 dates de l'année, la fenêtre de 15 jours doit contenir au moins X % des valeurs possibles (450, ou 428 si elle contient le 29 février)",
        "etats": lignes(ETATS),
        "stations_gardees": lignes(f"""with s as ({PIRES}), d as (select a.station, a.pire as p71, b.pire as p91 from s a join s b using (station) where a.periode='1971-2000' and b.periode='1991-2020')
            select x as exigence_pct, count(*) filter (where p71>=x) as reference_1971_2000, count(*) filter (where p91>=x) as reference_1991_2020, count(*) filter (where least(p71,p91)>=x) as les_deux,
              coalesce(string_agg(station, ',' order by station) filter (where least(p71,p91)<x),'') as ecartees_pour_les_deux from d cross join (select unnest([80,85,90,95]) as x) group by x order by x"""),
        "stations_a_trous": lignes(f"""with s as ({PIRES}), j as (select station, v.periode, count(m3s) as n from debits join (values ('1971-2000',1971,2000),('1991-2020',1991,2020)) v(periode,a,b) on year(jour) between a and b group by all)
            select station, libelle_station as libelle, periode, round(100.0*n/10958,2) as jours_renseignes_pct, round(pire,2) as date_la_moins_fournie_pct, date_la_moins_fournie, dates_sous_90_pct from s join j using (station, periode) join panel p on p.code_station=station where pire<90 order by station, periode""")}
    noms = {x["code_station"]: x["libelle_station"] for x in panel}
    avec = lambda L: [{"libelle": noms[x["station"]], **x} for x in L]
    R["constats"] = [
        {"titre": "Les étés où le débit est tombé le plus souvent sous son 10e centile", "denominateur": "jours x stations renseignés, de juin à septembre ; seuil 1991-2020 par station et par date (15 jours glissants)", "requete": SEUILS + ";\n" + CONSTAT_1.strip(), "resultat": lignes(CONSTAT_1),
         "sensibilite": {"qualification_bonne_seulement": lignes(CONSTAT_1.replace("d.m3s is not null", "d.m3s is not null and d.qualification = 20 and year(d.jour) in (1976, 2022)")),
                         "sans_la_guyane": lignes(CONSTAT_1.replace("d.m3s is not null", "d.m3s is not null and left(d.station, 1) not in ('5', '6') and year(d.jour) in (1976, 2022)")),
                         "sans_l_oyapock": lignes(CONSTAT_1.replace("d.m3s is not null", "d.m3s is not null and d.station <> '6020000101' and year(d.jour) in (1976, 1990, 2003, 2011, 2019, 2022)")),
                         "seuil_1971_2000": un(f"select list({{annee: annee, pct: pct_sous_p10}} order by pct_sous_p10 desc, annee)[1:6] as v from ({CONSTAT_1.replace('join seuils s', 'join seuils_1971_2000 s')})")["v"],
                         "une_station_retiree_a_la_fois": stabilite(lignes, [x["code_station"] for x in panel]),
                         "moyenne_1991_2020_pct": un(f"select round(100.0 * sum(sous_p10) / sum(jours_station), 1) as v from ({CONSTAT_1}) where annee between 1991 and 2020")["v"]}},
        {"titre": "Le même mois n'a pas le même sens d'une rivière à l'autre", "denominateur": "débits journaliers renseignés de 1991 à 2020, par station", "requete": CONSTAT_2.strip(), "resultat": avec(lignes(CONSTAT_2))},
        {"titre": "La période de référence change la comparaison", "denominateur": "stations ayant au moins 90 % des jours de juin à septembre dans chaque période", "requete": CONSTAT_3.strip(), "resultat": avec(lignes(CONSTAT_3))},
    ]
    return R


def deriver(c):
    DERIVE.mkdir(parents=True, exist_ok=True)
    cible = DERIVE / "debits.parquet"
    c.execute(f"copy (select station, jour, m3s::float as m3s, statut::tinyint as statut, methode::tinyint as methode, qualification::tinyint as qualification from debits order by station, jour) to '{cible}' (format parquet, compression zstd)")
    seuils = DERIVE / "seuils.parquet"
    c.execute(f"copy (select station, periode, mmjj, valeurs, possibles, round(pct,2)::float as pct, p10::float as p10, mediane::float as mediane, p90::float as p90 from disponibilite order by station, periode, mmjj) to '{seuils}' (format parquet, compression zstd)")
    decrire = lambda f: {"fichier": str(f.relative_to(RACINE)), "octets": f.stat().st_size, "lignes": c.execute(f"select count(*) from read_parquet('{f}')").fetchone()[0]}
    return {**decrire(cible), "seuils": decrire(seuils)}


def ecrire_reference(c):
    REF.mkdir(parents=True, exist_ok=True)
    c.execute(f"copy (select jour as date_obs_elab, round(m3s*1000,1) as resultat_l_s, statut, methode, qualification from debits where station='{REFERENCE}' and year(jour) between 1991 and 2022 order by jour) to '{REF}/{REFERENCE}.csv' (header)")
    c.execute(f"copy (select code_station, date_obs_elab, resultat_obs_elab as resultat_l_s from site where date_obs_elab between '2016-02-20' and '2016-03-10' order by date_obs_elab, code_station nulls first) to '{REF}/site_K4180010.csv' (header)")
    c.execute(f"copy (select jour as date_obs_elab, round(m3s*1000,1) as resultat_l_s, statut, methode, qualification from debits where station='{REFERENCE}' and year(jour) between 1971 and 1990 order by jour) to '{REF}/{REFERENCE}_1971-1990.csv' (header)")
    S71 = c.execute(f"select mmjj, valeurs, round(p10,4), round(mediane,4), round(p90,4) from seuils_1971_2000 where station='{REFERENCE}' and mmjj in ('01-01','02-28','02-29','03-01','08-15') order by mmjj").fetchall()
    S = c.execute(f"select mmjj, valeurs, round(p10,4), round(mediane,4), round(p90,4) from seuils where station='{REFERENCE}' and mmjj in ('01-01','02-28','02-29','03-01','08-15') order by mmjj").fetchall()
    b = f"from debits where station='{REFERENCE}' and year(jour)"
    x = lambda q: c.execute(q).fetchone()
    A = {"regles": {"unite": "resultat_l_s est en litres par seconde ; diviser par 1000 pour des m³/s", "valeur_vide": "une ligne sans résultat ne compte pas comme un jour renseigné",
                    "seuils": "années 1991 à 2020 ; pour chaque date, tous les jours à 7 rangs ou moins dans un calendrier bissextile de 366 rangs (le 29 février est le rang 60, le 1er janvier suit le 31 décembre) ; quantiles à interpolation linéaire, m³/s",
                    "ete": "du 1er juin au 30 septembre", "site_K4180010": "code_station vide = série rattachée au site entier"},
         "station": REFERENCE,
         "jours_renseignes_1991_2020": x(f"select count(m3s) {b} between 1991 and 2020")[0], "fevrier_29_renseignes_1991_2022": x(f"select count(*) {b} between 1991 and 2022 and m3s is not null and strftime(jour,'%m-%d')='02-29'")[0],
         "module_1991_2020_m3s": x(f"select round(avg(m3s),4) {b} between 1991 and 2020")[0],
         "mediane_par_mois_1991_2020_m3s": {str(m): round(v, 4) for m, v in c.execute(f"select month(jour), median(m3s) {b} between 1991 and 2020 group by 1 order by 1").fetchall()},
         "seuils_m3s": {m: {"valeurs": n, "p10": a, "mediane": d, "p90": e} for m, n, a, d, e in S},
         "seuils_1971_2000_m3s": {"donnees": f"{REFERENCE}_1971-1990.csv, puis {REFERENCE}.csv jusqu'en 2000 ; même règle", **{m: {"valeurs": n, "p10": a, "mediane": d, "p90": e} for m, n, a, d, e in S71}},
         "ete_2022": dict(zip(("jours", "sous_p10"), x(f"select count(*), count(*) filter (where d.m3s<s.p10) from debits d join seuils s on s.station=d.station and s.mmjj=strftime(d.jour,'%m-%d') where d.station='{REFERENCE}' and year(d.jour)=2022 and month(d.jour) between 6 and 9 and d.m3s is not null"))),
         "site_K4180010": {"lignes": x("select count(*) from site where date_obs_elab between '2016-02-20' and '2016-03-10'")[0], "jours": x("select count(distinct date_obs_elab) from site where date_obs_elab between '2016-02-20' and '2016-03-10'")[0]},
         "conversion": {"257000 L/s": 257.0}}
    A["etat_des_references"] = {"regle": "part de valeurs présentes à la date la moins fournie de l'année (fenêtre de 15 jours, 450 valeurs possibles, 428 si elle contient le 29 février) : 90 % ou plus, « normale » ; de 80 à moins de 90 %, « partielle », à afficher avec la mention « Référence partielle » et le pourcentage ; moins de 80 %, « désactivée »",
                                "donnees": "data/derive/debits.parquet pour toutes les stations ; les CSV de ce dossier ne permettent de refaire que le Doubs", "stations": {}}
    for s, periode, pct, mmjj, etat in c.execute(ETATS).fetchall():
        A["etat_des_references"]["stations"].setdefault(s, {})[periode] = {"etat": etat, "pct": pct, "date_la_moins_fournie": mmjj}
    (REF / "attendus.json").write_text(json.dumps(A, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def main():
    a = argparse.ArgumentParser()
    for o in ("--hors-ligne", "--panel", "--reference"):
        a.add_argument(o, action="store_true")
    o = a.parse_args()
    BRUT.mkdir(parents=True, exist_ok=True)
    manifeste = json.loads(MANIFESTE.read_text()) if MANIFESTE.exists() else {}
    archives = BRUT / "etat_archives.json"
    if not o.hors_ligne:
        referentiels(manifeste)
        archives.write_text(json.dumps({"teste_le": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), "liens": etat_archives()}, ensure_ascii=False, indent=1))
    c = ouvrir_base()
    if o.panel or not PANEL.exists():
        choisir_panel(c, manifeste)
    panel = json.loads(PANEL.read_text())["stations"]
    if not o.hors_ligne:
        series(panel, manifeste)
        controle_portail(panel, manifeste)
        piege_site(manifeste)
    for nom, v in manifeste.items():
        if hashlib.sha256((BRUT / v["fichier"]).read_bytes()).hexdigest() != v["sha256"]:
            raise SystemExit(f"{nom} : empreinte différente du manifeste")
    S = {"hubeau": {"producteur": "Service central Vigicrues et producteurs locaux, base PHyC", "diffuseur": "Hub'Eau (OFB, BRGM)", "fiche_data_gouv": "https://www.data.gouv.fr/dataservices/hubeau-hydrometrie", "licence": "Licence ouverte Etalab",
                    "conditions": "https://hubeau.eaufrance.fr/page/conditions-generales"},
         "archives": {"fiche_data_gouv": "https://www.data.gouv.fr/datasets/donnees-aux-stations-hydrometriques", "licence": "Licence Ouverte v2.0 (lov2)", **json.loads(archives.read_text())}, "fichiers": manifeste}
    R = {"sources": S, "panel": {k: v for k, v in json.loads(PANEL.read_text()).items() if k != "stations"} | {"nombre": len(panel)}, **analyser(c, panel), "derive": deriver(c)}
    if o.reference:
        ecrire_reference(c)
    (RACINE / "analyse/resultats.json").write_text(json.dumps(R, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    print("analyse/resultats.json écrit")


if __name__ == "__main__":
    main()
