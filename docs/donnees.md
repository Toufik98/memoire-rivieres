# Données de « Mémoire des rivières »

Extraction du 31 décembre 2026. Tous les chiffres viennent de `analyse/resultats.json` et `analyse/panel.json`, produits par :

```sh
uv run analyse/explorer.py               # ne relit que les tranches republiées, puis analyse
uv run analyse/explorer.py --hors-ligne  # rejoue sur les fichiers présents
uv run analyse/explorer.py --panel       # refait le choix des stations (environ 250 appels de plus)
uv run analyse/explorer.py --reference   # régénère aussi l'échantillon de contrôle
```

Ce produit décrit le passé. **Il ne prévoit rien et n'alerte pas** : pour le risque de crue, renvoyer vers Vigicrues.

## Sources

| Source | Rôle | Licence |
| --- | --- | --- |
| [API Hub'Eau Hydrométrie v2](https://www.data.gouv.fr/dataservices/hubeau-hydrometrie) (`obs_elab`, `referentiel/stations`, `referentiel/sites`) | seule source du produit | Licence ouverte Etalab |
| [Archives data.gouv.fr](https://www.data.gouv.fr/datasets/donnees-aux-stations-hydrometriques) | inutilisables, voir plus bas | Licence Ouverte v2.0 (lov2) |
| [HydroPortail](https://www.hydro.eaufrance.fr) | contrôle seulement, non redistribué | aucun texte de licence trouvé |

- Producteur : Service central Vigicrues et producteurs locaux (base PHyC). Diffuseur : Hub'Eau (OFB, BRGM).
- Attribution à afficher : « Hub'Eau, base PHyC, Licence ouverte », avec la date d'extraction.
- 108 fichiers bruts, 6,3 Mo compressés. L'URL, la date, la taille et le SHA-256 de chacun sont dans `resultats.json`, clé `sources.fichiers`.
- Les commentaires et descriptifs libres des référentiels sont écartés avant écriture : ils pourraient nommer des personnes.

## Les archives ne sont pas accessibles

Ces archives étaient inaccessibles le 31 décembre 2026 ; rien ne dit qu'elles soient supprimées. Test de ce jour sur les 17 liens de la fiche concernés : **14 partages répondent 404**, et 3 liens répondent 200 mais servent une page HTML « Requête non autorisée » à la place du fichier. Le détail par lien est dans `sources.archives.liens`.

Le recouvrement entre archives et API **n'a donc pas pu être mesuré**. À la place, j'ai comparé l'API à HydroPortail sur 1976 et 2020 :

| Année | Jours communs | Égaux à 3 chiffres significatifs | Écart maximal % | Mêmes codes | HydroPortail seul | Hub'Eau seul |
| --- | --- | --- | --- | --- | --- | --- |
| 1976 | 9413 | 9413 | 0,498 | 9413 | 0 | 0 |
| 2020 | 9507 | 9507 | 0,498 | 9507 | 0 | 7 |

HydroPortail arrondit à 3 chiffres significatifs ; à cet arrondi, tout concorde. Les deux services lisent la même base : cela valide l'extraction et les unités, pas la mesure elle-même.

## Contenu

- **Grain** : une ligne `QmnJ` (débit moyen journalier) par station et par jour. Clé `(code_station, date_obs_elab)`, sans doublon : 735491 lignes pour 735491 clés.
- **Période** : du 1900-01-01 au 2026-12-30, selon les stations. 2026 est incomplète.
- **Lignes sans valeur** : 2618. L'API les sert avec un résultat et des codes vides. Deux séries commencent ou finissent par de telles lignes : la Vienne (1 127 lignes vides, du 1er janvier 1954 au 31 janvier 1957, puis aucune ligne jusqu'au premier débit, le 1er janvier 1958) et l'Oyapock (une ligne vide, le 30 décembre 2026). Les 24 autres commencent et finissent par un débit.
- Débits négatifs : 0. Débits nuls : 43.
- La documentation de l'API ne précise pas le fuseau du jour.

Schéma de `data/derive/debits.parquet` : `station`, `jour`, `m3s`, `statut`, `methode`, `qualification` (735491 lignes, 2,66 Mo).

## Points tranchés par la mesure

### Unité : litres par seconde

Hub'Eau donne des **L/s**. Diviser par 1 000 pour des m³/s. HydroPortail annonce « l » pour les mêmes valeurs, et les débits par km² de bassin sont plausibles : de 4,9 à 40,04 L/s/km².

### Clé : le code station, jamais le code site

Interroger le site `K4180010` (Loire à Gien) renvoie 39785 lignes pour 16388 jours :

| Série | Jours | Début | Fin |
| --- | --- | --- | --- |
| (série du site, sans station) | 13261 | 1981-01-01 | 2019-06-17 |
| K418001021 | 1095 | 1981-01-01 | 1983-12-31 |
| K418001010 | 14555 | 1984-01-01 | 2025-12-31 |
| K418001020 | 9056 | 1993-12-27 | 2022-05-12 |
| K418001022 | 1818 | 2021-01-09 | 2025-12-31 |

Deux de ses stations (`K418001010` et `K418001020`) ont 8318 jours communs, dont 9 identiques ; l'écart atteint 77,7 m³/s. Par code site, on compterait donc plusieurs fois le même jour. Dans le référentiel, 779 sites ont plusieurs stations.

### Compter les lignes ne mesure pas la complétude

Mon premier panel comptait les lignes. Relu sur les valeurs, il gardait à tort ces stations :

| Station | Lignes % | Jours renseignés % | Jours figés % |
| --- | --- | --- | --- |
| Le Vidourle à Sommières [Mairie] | 100,0 | 68,65 | 6,33 |
| Le ruisseau de Bouron à Belin-Béliet [Moulin du Moine] | 100,0 | 100,0 | 3,25 |
| La Seine à Poissy | 90,63 | 38,64 | 0,0 |

« Figés » : jours pris dans une suite d'au moins 30 jours au débit identique et non nul. Le Vidourle a une ligne chaque jour mais un tiers des valeurs manquent. Il reste 12 suites figées dans le panel retenu, la plus longue de 60 jours (`valeurs_figees`).

### Codes qualité

Statut : 4 brute, 8 corrigée, 12 pré-validée, 16 validée. Qualification : 12 douteuse, 16 non qualifiée, 20 bonne. Méthode : 4 reconstituée, 8 calculée, 10 expertisée.

| Période | Jours | Validées | Pré-validées | Brutes ou corrigées | Sans valeur | Qualification autre que bonne |
| --- | --- | --- | --- | --- | --- | --- |
| avant 2020 | 669860 | 627007 | 40269 | 0 | 2584 | 23899 |
| 2020 | 9514 | 7557 | 1957 | 0 | 0 | 153 |
| 2021 | 9475 | 6554 | 2920 | 1 | 0 | 1168 |
| 2022 | 9482 | 6203 | 3279 | 0 | 0 | 2506 |
| 2023 | 9421 | 6551 | 2869 | 1 | 0 | 2285 |
| 2024 | 9516 | 6234 | 3265 | 1 | 16 | 2602 |
| 2025 | 9125 | 4672 | 4223 | 217 | 13 | 3026 |
| 2026 | 9098 | 49 | 7283 | 1761 | 5 | 4169 |

La dernière colonne ne comprend **pas** les lignes sans valeur : elles n'ont aucun code. Avec elles, on compte 26483 lignes avant 2020. Les années récentes peuvent encore être révisées : afficher le statut, et ne pas présenter 2026 comme définitive.

### 29 février

496 des 497 29 février attendus sont renseignés (années bissextiles où le 28 février et le 1er mars le sont). Aucun 29 février en année ordinaire. Le garder comme une date à part, avec une fenêtre de 15 jours : le seuil repose alors sur 428 valeurs au Doubs, et non sur 8.

### Années incomplètes

Une année est dite complète à partir de 350 jours renseignés. Afficher les trous comme des trous, sans interpolation.

### Mensuel contre journalier

Sur 23887 mois complets, la moyenne des jours retrouve le débit mensuel publié (`QmM`) à 0,5 % ou 1 L/s près dans 23874 cas, et à 0,5 % strict dans 23852. Les 13 autres sont presque tous récents : 10 concernent la Petite Creuse, de novembre 2025 à novembre 2026, avec jusqu'à 11,3 % d'écart (`mensuel_plus_grands_ecarts`). Le produit peut se passer de `QmM`.

## Panel : 26 stations

- **Socle** : station en service, type STD ou DEB, ouverte avant 1970.
- **Fenêtre** : du 1970-01-01 au 2025-12-31.
- **Jour renseigné** : ligne QmnJ dont le résultat n'est pas vide ; le nombre de lignes ne suffit pas, l'API sert aussi des lignes sans valeur.
- **Paliers** : au plus 2 % des jours de la fenêtre dans une suite d'au moins 30 jours de débit identique et non nul.
- **Groupe régional** : influence locale et générale nulle ou faible ; 8 plus anciennes par région hydrographique (1er caractère du code) ; au moins 95 % de jours renseignés dans la fenêtre ; candidates essayées par nombre de lignes décroissant, puis par bassin décroissant ; la première conforme est gardée.
- **Grands cours d'eau** : bassin d'au moins 14 000 km², au moins 90 % de jours renseignés, cours d'eau absent du groupe régional ; on garde le plus grand bassin conforme par cours d'eau, influence indiquée.

194 candidates ont été mesurées. Régions hydrographiques avec des stations en service mais absentes du panel : 1, 2, 3, 4, 7, 8, 9, G, R, Z.

**La Seine n'y est pas, mais plusieurs de ses stations ont une série presque complète.** De 1970 à 2025, cinq ont plus de 99 % de jours renseignés et moins de 2 % de jours figés : Nod-sur-Seine, Plaines-Saint-Lange et Bar-sur-Seine (100 %), Courtenot (99,78 %) et Méry-sur-Seine (99,55 %). Le choix les écarte pour d'autres raisons :

- **Une station par région.** Dans la région H, seule Nod-sur-Seine est parmi les huit plus anciennes peu influencées. Elle a 100 % de lignes, comme le Therain à Maysel, qui passe avant par son bassin (1 218 km² contre 371). Dans la région F, aucune station de la Seine n'est candidate ; le Loing à Épisy est gardé.
- **Grands cours d'eau.** Les stations de la Seine à bassin d'au moins 14 000 km² n'ont pas assez de mesures : 38,64 % des jours au mieux, à Poissy.

Début et Fin sont le premier et le dernier jour renseigné, lignes vides exclues.

| Station | Code | Bassin km² | Début | Fin | Jours | Plus long trou (jours) | Années complètes | Module 1991-2020 (m³/s) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Le Maroni à Apatou [Langa Tabiki] | `5041000101` | 60930,0 | 1951-11-28 | 2026-12-30 | 26455 | 245 | 67 | 1680,82 |
| L'Oyapock à Saint-Georges [Saut Maripa] | `6020000101` | 25120,0 | 1953-12-30 | 2026-12-29 | 21574 | 1824 | 51 | 852,82 |
| La Moselle à Épinal | `A443064001` | 1217,0 | 1960-01-01 | 2026-12-30 | 24471 | 0 | 66 | 35,97 |
| La Meuse à Stenay | `B315002001` | 3919,0 | 1963-08-27 | 2026-12-30 | 23137 | 0 | 62 | 47,06 |
| L'Helpe Majeure à Taisnières-en-Thiérache | `D015652001` | 320,0 | 1962-01-01 | 2026-12-30 | 23210 | 183 | 60 | 3,5 |
| La Canche à Brimeux | `E540031001` | 918,0 | 1962-01-01 | 2026-12-30 | 23740 | 0 | 64 | 12,53 |
| Le Loing à Épisy | `F439000101` | 3900,0 | 1949-01-01 | 2026-12-30 | 28488 | 0 | 77 | 19,09 |
| Le Therain à Maysel | `H774202001` | 1218,0 | 1948-02-01 | 2026-12-30 | 28822 | 1 | 77 | 7,98 |
| La Dives à Beaumais | `I202101001` | 281,0 | 1969-09-18 | 2026-12-30 | 20908 | 15 | 56 | 1,51 |
| L'Odet à Ergué-Gabéric - Treodet | `J421191001` | 203,2 | 1969-01-01 | 2026-12-30 | 21182 | 1 | 57 | 4,66 |
| La Sioule à Pontgibaud | `K322201001` | 353,0 | 1965-01-01 | 2026-12-30 | 22611 | 29 | 60 | 5,6 |
| La Petite Creuse à Fresselines [Puy Rageaud] | `L441171001` | 852,86 | 1958-01-01 | 2026-12-30 | 25201 | 0 | 68 | 7,57 |
| La Vienne à Nouâtre | `L700061001` | 19851,96 | 1958-01-01 | 2026-12-30 | 25151 | 50 | 67 | 183,15 |
| La Loire à Montjean-sur-Loire | `M530001010` | 109930,0 | 1900-01-01 | 2026-12-30 | 46385 | 0 | 126 | 789,13 |
| Le Lay [Grand] à Saint-Prouant [Monsireigne] | `N300161010` | 131,0 | 1968-01-01 | 2026-12-30 | 20916 | 62 | 52 | 1,52 |
| La Garonne à Portet-sur-Garonne | `O200001001` | 9980,0 | 1910-01-02 | 2026-12-30 | 42732 | 0 | 116 | 166,9 |
| La Dordogne à Cénac-et-Saint-Julien | `P238001001` | 8705,0 | 1900-01-01 | 2026-12-30 | 46384 | 1 | 126 | 171,92 |
| La Nive des Aldudes à Saint-Étienne-de-Baïgorry | `Q916461001` | 160,0 | 1960-01-01 | 2026-12-30 | 24471 | 0 | 66 | 6,41 |
| Le courant de Soustons à Magescq | `S421401001` | 60,0 | 1969-08-12 | 2026-12-30 | 20855 | 41 | 54 | 1,03 |
| Le Doubs à Besançon - Moulin Saint-Paul | `U251201001` | 4690,0 | 1921-01-01 | 2026-12-30 | 38682 | 31 | 104 | 100,4 |
| La Saône à Mâcon [amont] | `U430001001` | 26058,0 | 1952-01-01 | 2026-12-30 | 25875 | 730 | 65 | 394,61 |
| La Bourbre à Tignieu-Jameyzieu | `V177401001` | 703,0 | 1909-01-01 | 2026-12-30 | 23422 | 19310 | 63 | 7,48 |
| Le Rhône à Tarascon - CNR | `V720001001` | 95590,0 | 1920-01-01 | 2024-12-31 | 38352 | 0 | 105 | 1645,1 |
| La Roizonne à la Valette [La Rochette] | `W233521001` | 71,0 | 1919-06-29 | 2026-12-30 | 35096 | 3289 | 90 | 2,31 |
| L'Issole à Saint-André-les-Alpes [Mourefrey] - DREAL | `X211401001` | 137,85 | 1959-02-01 | 2026-12-30 | 24628 | 62 | 63 | 2,34 |
| L'Esteron au Broc [La Clave] | `Y643401001` | 441,0 | 1911-01-01 | 2026-12-30 | 30125 | 5844 | 78 | 6,54 |

## Seuils : deux périodes de référence

`data/derive/seuils.parquet` (0,18 Mo) donne, pour chaque station, chaque date (`mmjj`, 29 février compris) et chaque période (`1971-2000` et `1991-2020`) : `p10`, `mediane`, `p90`, le nombre de valeurs, le nombre possible et leur rapport (`pct`). La règle est la même pour les deux périodes : 15 jours glissants.

**Règle de disponibilité** : on compte, à chacune des 366 dates, la part des valeurs présentes dans la fenêtre (450 possibles, ou 428 si elle touche le 29 février). La date la moins fournie décide :

| Part à cette date | État | Affichage |
| --- | --- | --- |
| 90 % ou plus | normale | sans mention |
| de 80 à moins de 90 % | partielle | « Référence partielle », avec le pourcentage |
| moins de 80 % | désactivée | aucune comparaison avec cette période |

L'état de chaque station pour les deux périodes est dans `analyse/reference/attendus.json`, clé `etat_des_references`. Un pourcentage sur l'année entière cacherait un trou concentré sur une saison : le Lay a 94 % des jours de 1971-2000, mais seulement 82 % autour du 7 août.

Nombre de stations au-dessus de chaque niveau, sur 26 :

| Exigence à chaque date | 1971-2000 | 1991-2020 | Les deux |
| --- | --- | --- | --- |
| 80 % | 26 | 25 | 25 |
| 85 % | 25 | 25 | 24 |
| **90 %** | **22** | **24** | **21** |
| 95 % | 22 | 23 | 21 |

90 % et 95 % gardent les mêmes 21 stations pour comparer les deux périodes. Une seule référence est désactivée, et cinq sont partielles :

| Station | Période en cause | Jours renseignés % | Date la moins fournie | % à cette date | Dates sous 90 % | État |
| --- | --- | --- | --- | --- | --- | --- |
| L'Oyapock | 1971-2000 | 90,15 | 22 février | 89,95 | 15 | partielle |
| L'Oyapock | 1991-2020 | 83,76 | 13 octobre | 74,67 | 344 | désactivée |
| Le Maroni | 1991-2020 | 91,28 | 9 mai | 86,67 | 79 | partielle |
| Le Lay | 1971-2000 | 94,23 | 7 août | 82,22 | 76 | partielle |
| La Saône à Mâcon | 1971-2000 | 92,22 | 15 juillet | 89,56 | 16 | partielle |
| L'Esteron | 1971-2000 | 92,85 | 1er janvier | 89,78 | 15 | partielle |

Cette règle porte sur l'année entière. Le constat 3, limité à l'été, garde la sienne (90 % des jours de juin à septembre, 24 stations).

## Trois constats

### 1. En 1976 et en 2022, près d'un jour d'été sur deux était très bas

Part des jours x stations, de juin à septembre, sous le 10e centile de la station pour cette date (seuil 1991-2020, 15 jours glissants) :

| Été | Jours x stations | Stations | Sous le seuil | % |
| --- | --- | --- | --- | --- |
| 1976 | 3080 | 26 | 1552 | 50,4 |
| 1990 | 3172 | 26 | 1015 | 32,0 |
| 2003 | 3172 | 26 | 971 | 30,6 |
| 2022 | 3164 | 26 | 1519 | 48,0 |

Ce sont les quatre étés où cette part est la plus forte, donnés par date. **Ne pas les classer, ne pas citer de cinquième, ne pas désigner un record** :

- En retirant une station à la fois (26 essais), les quatre restent les mêmes, mais 2022 passe devant 1976 dans 3 essais et 2003 devant 1990 dans 8. La cinquième place va à 2019 (16 essais) ou à 2011 (10).
- Avec les seules valeurs de qualification bonne, 1976 est à 48,9 % et 2022 à 49,6 %. Sans la Guyane, 54,7 % et 52,0 %.
- **Avec un seuil 1971-2000**, 1976 et 2022 restent en tête (54,1 % et 52,2 %) et 2003 est à 39,6 %, mais 1990 recule au sixième rang (30,0 %). Le groupe des quatre dépend donc de la période de référence.

**Le site calcule cette statistique sur 25 stations, sans l'Oyapock**, dont la référence 1991-2020 est désactivée (84 % des jours seulement). Le tableau ci-dessus et sa requête le comptent encore. À afficher :

| Été | Jours x stations | Stations | Sous le seuil | % |
| --- | --- | --- | --- | --- |
| 1976 | 2958 | 25 | 1552 | 52,5 |
| 1990 | 3050 | 25 | 1015 | 33,3 |
| 2003 | 3050 | 25 | 951 | 31,2 |
| 2022 | 3042 | 25 | 1519 | 49,9 |

Les quatre étés sont les mêmes. Les essais ci-dessus portent sur les 26 stations. De juin à septembre, la Guyane n'est pas dans la même saison hydrologique : ne pas y parler d'« été » sans le préciser.

Par construction, la part moyenne est proche de 10 % sur 1991-2020 (9,8 %).

```sql
create table seuils as  -- médiane et 10e centile des 15 jours autour de chaque date, sur 1991-2020
with cible as (select strftime(d, '%m-%d') as mmjj, row_number() over (order by d) as rang from (select unnest(generate_series(date '2000-01-01', date '2000-12-31', interval 1 day)) as d)),
     hist as (select station, m3s, rang from debits join cible on mmjj = strftime(jour, '%m-%d') where m3s is not null and year(jour) between 1991 and 2020)
select h.station, c.mmjj, count(*) as valeurs, quantile_cont(h.m3s, 0.1) as p10, median(h.m3s) as mediane, quantile_cont(h.m3s, 0.9) as p90
from cible c join hist h on least(abs(h.rang - c.rang), 366 - abs(h.rang - c.rang)) <= 7 group by all;
select year(d.jour) as annee, count(*) as jours_station, count(distinct d.station) as stations,
       count(*) filter (where d.m3s < s.p10) as sous_p10, round(100.0 * sous_p10 / jours_station, 1) as pct_sous_p10
from debits d join seuils s on s.station = d.station and s.mmjj = strftime(d.jour, '%m-%d')
where d.m3s is not null and month(d.jour) between 6 and 9 and year(d.jour) between 1970 and 2025
group by annee order by annee
```

Question pour l'usager : « Cet été-là, ma rivière était-elle aussi basse que les autres ? »

### 2. Les basses eaux n'arrivent pas partout au même moment

Le mois au débit médian le plus bas est août pour 11 stations, septembre pour 13 et novembre pour les 2 stations de Guyane. Le plus haut va de décembre à mars pour 21 stations ; il tombe en mai pour les 5 autres : la Roizonne, l'Issole, la Garonne à Portet, le Maroni et l'Oyapock. Le rapport entre les deux mois va de 1,6 (Le courant de Soustons à Magescq) à 25,7 (Le Lay [Grand] à Saint-Prouant [Monsireigne]).

Dénominateur : débits journaliers renseignés de 1991 à 2020, par station, 26 stations.

```sql
with mois as (select station, month(jour) as mois, median(m3s) as m from debits where m3s is not null and year(jour) between 1991 and 2020 group by all)
select station, arg_max(mois, m) as mois_haut, arg_min(mois, m) as mois_bas, round(max(m), 2) as median_haut_m3s, round(min(m), 2) as median_bas_m3s,
       round(max(m) / nullif(min(m), 0), 1) as rapport
from mois group by station order by rapport desc, station
```

Question pour l'usager : « Ce débit est-il bas pour cette rivière à cette date, ou seulement bas ? »

### 3. La période de référence change ce qu'on appelle normal

Entre 1971-2000 et 1991-2020, le débit médian d'été baisse dans 21 stations sur 24. L'écart médian est de -11,8 % ; il va de -31,6 % (La Roizonne à la Valette [La Rochette]) à +7,1 % (L'Odet à Ergué-Gabéric - Treodet).

Dénominateur : stations ayant au moins 90 % des jours de juin à septembre dans chaque période. L'Oyapock et le Lay n'y sont pas. Les deux périodes partagent 1991-2000. Climat, prélèvements, barrages et changements de mesure ne sont pas séparés : **aucune cause n'est attribuée**.

```sql
with p as (
  select station, case when year(jour) between 1971 and 2000 then 'a' end as p1, case when year(jour) between 1991 and 2020 then 'b' end as p2, m3s
  from debits where m3s is not null and month(jour) between 6 and 9 and year(jour) between 1971 and 2020
)
select station, round(median(m3s) filter (where p1 = 'a'), 3) as median_ete_1971_2000, round(median(m3s) filter (where p2 = 'b'), 3) as median_ete_1991_2020,
       round(100.0 * (median(m3s) filter (where p2 = 'b') / median(m3s) filter (where p1 = 'a') - 1), 1) as ecart_pct
from p group by station having count(*) filter (where p1 = 'a') >= 3294 and count(*) filter (where p2 = 'b') >= 3294 order by ecart_pct, station
```

Question pour l'usager : « Bas par rapport à quelle époque ? » Le produit doit toujours afficher la période de référence.

## Biais à dire dans le produit

- Le panel favorise les stations anciennes et encore en service. Il ne représente pas toutes les rivières françaises.
- Le groupe régional écarte les cours d'eau déclarés influencés. Les grands cours d'eau ajoutés peuvent l'être ; `panel.json` donne le code d'influence.
- Un débit ancien peut être reconstitué ou expertisé. Les codes sont conservés jour par jour.
- Le Rhône à Tarascon s'arrête au 31 décembre 2024.
- Ne pas écrire : « record », « les rivières françaises » (26 stations choisies), « à cause du climat », « sécheresse » ou « alerte » (un débit sous le 10e centile est bas pour la date, rien de plus), ni présenter 2026 comme complète.

## Échantillon de contrôle

`analyse/reference/` : le Doubs à Besançon de 1971 à 1990 et de 1991 à 2022 (deux fichiers), 20 jours du site `K4180010`, et `attendus.json` avec les règles de calcul en français.

## Recommandations

- **Périmètre** : ces 26 stations, débits journaliers seuls. Seuils sur 1991-2020, avec 1971-2000 en comparaison, selon l'état de chaque référence.
- **Format** : un Parquet unique trié par station et jour (2,66 Mo), et les seuils par station, date et période (0,18 Mo). Rien à demander à l'API depuis le navigateur.
- **Rythme** : une fois par semaine. Le script demande d'abord à l'API si une tranche a été republiée (`date_debut_prod`) et ne relit que celle-là. Relire tout une fois par an.
- **Limites du producteur** : 20 000 lignes par page, puis curseur `next`. Les [conditions](https://hubeau.eaufrance.fr/page/conditions-generales) demandent de filtrer et de compresser, et permettent de refuser un usage abusif ; je n'y ai trouvé aucun quota chiffré. Le script appelle en série, avec 0,3 s de pause.
- **HydroPortail** coupe parfois la connexion : le garder pour un contrôle ponctuel, pas dans la mise à jour.
