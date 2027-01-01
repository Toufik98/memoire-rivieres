# Contrat de l'API

Préfixe public : `/projects/memoire-rivieres`. Schéma complet : `/api/openapi.json`. Les exemples sont de vraies réponses, sur les données extraites le 31 décembre 2026 ; « … » marque une coupe.

## Règles communes

- Débits en **m³/s**. `null` : pas de valeur publiée. `0` : débit nul publié. Ne jamais remplacer l'un par l'autre.
- Valeurs exactes (débits à 3 décimales, seuils à 4) : l'arrondi appartient à l'affichage, et `class` est calculée avant.
- `period` va du premier au dernier jour qui a une valeur. Un `null` à l'intérieur est un trou ; à l'extérieur, la station ne mesurait pas ou pas encore.
- `ref` vaut `1991-2020` ou `1971-2000`. Sans `ref`, l'API prend le `default_reference` de la station ; `reference` dit toujours laquelle a servi.

| Champ | Valeurs |
| --- | --- |
| `class` | `below_p10`, `usual` (seuils compris), `above_p90`, `null` sans débit ou sans référence |
| `status` | `raw`, `corrected`, `prevalidated`, `validated`, `unknown` |
| `method` | `reconstituted`, `computed`, `expert`, `unknown` |
| `quality` | `doubtful`, `unqualified`, `good`, `unknown` |
| `influence` | `unknown`, `none`, `low_flows` (en étiage seulement), `strong`, `high_flows` |

`unknown` : code que l'application ne connaît pas ; le CSV donne le code d'origine.

**Référence** (`reference.status`), jugée sur la date la moins fournie de l'année :

| État | `min_percent` | Affichage |
| --- | --- | --- |
| `normal` | 90 ou plus | sans mention |
| `partial` | 80 à 89 | « Référence partielle : au moins {min_percent} % des valeurs » |
| `disabled` | moins de 80 | aucun seuil, aucune classe ; les débits restent servis |

`min_percent` est arrondi vers le bas. Une seule référence est désactivée : l'Oyapock en 1991-2020 (74 %). Cette station s'ouvre donc sur 1971-2000 (partielle, 89 %).

**Refus** : toujours `{"detail": {"code", "message", …}}`. L'interface traduit à partir de `code` ; `message` est en français, sauf celui d'`invalid_parameter`, qui peut être en anglais.

| HTTP | `code` | En plus |
| --- | --- | --- |
| 404 | `unknown_station` | |
| 404 | `unknown_path` : l'adresse n'existe pas | |
| 404 | `no_data_in_year`, `no_data_in_period` | `from`, `to` de la station |
| 405 | `method_not_allowed` : seuls GET et HEAD sont acceptés | en-tête `Allow` |
| 422 | `site_code` | `stations` : celles du panel sur ce site |
| 422 | `invalid_date`, `invalid_parameter` | `parameter` |
| 503 | `no_snapshot` | aucun import réussi |

```json
{"detail":{"code":"no_data_in_year","message":"Pas de données en 2025. Cette station : 1920-01-01 à 2024-12-31.","from":"1920-01-01","to":"2024-12-31"}}
```

**Cache** : 5 minutes puis `ETag`, sauf `/meta` (`no-cache`).

## `GET /health`

```json
{"status":"ok","version":"dev","data":{"snapshot":"20261231T132031305638Z","extracted_at":"2026-12-31T11:07:19+00:00","stale":false}}
```

`data` vaut `null` avant le premier import. `stale` devient vrai plus de 14 jours après la dernière vérification réussie.

## `GET /api/v1/meta`

```json
{"snapshot":"20261231T132031305638Z","checked_at":"2026-12-31T11:07:19Z","stale":false,"sample":false,
 "period":{"from":"1900-01-01","to":"2026-12-30"},"stations":26,"rows":735491,"empty_rows":2618,
 "rules":{"window_days":15,"normal_percent":90,"partial_percent":80,"complete_year_days":350,"flat_run_days":30,"stale_after_days":14},
 "findings":{
  "lowest_summers":{"reference":"1991-2020","from_year":1970,"to_year":2025,"stations":25,
   "excluded":[{"code":"6020000101","name":"L'Oyapock à Saint-Georges [Saut Maripa]","reason":"reference_disabled"}],"years":[
   {"year":1976,"station_days":2958,"below_p10":1552,"percent":52.5},{"year":1990,"station_days":3050,"below_p10":1015,"percent":33.3},
   {"year":2003,"station_days":3050,"below_p10":951,"percent":31.2},{"year":2022,"station_days":3042,"below_p10":1519,"percent":49.9}]},
  "low_months":{"8":11,"9":13,"11":2},
  "reference_change":{"stations":24,"lower":21,"median_percent":-11.8,"min_percent":-31.6,"max_percent":7.1}},
 "refused_stations":[],
 "attribution":"Hub'Eau, base PHyC, Licence ouverte","source":"https://hubeau.eaufrance.fr/page/api-hydrometrie"}
```

- `checked_at` : date à afficher (« Extrait le », « Dernière vérification réussie le »). C'est celle du dernier import réussi, même si une station y a été refusée : elle a alors sa propre date, ci-dessous.
- `refused_stations` : stations dont la dernière réponse avait trop perdu, `{"code","checked_at"}`. Leur copie vérifiée à cette date reste servie : c'est cette date qu'il faut afficher pour elles. Vide le plus souvent.
- `sample` : vrai si l'extrait de test est en service. L'interface doit alors le dire.
- `findings` est recalculé à chaque import. `lowest_summers.years` est trié par date, exprès : ne pas en faire un classement, et toujours écrire « par rapport à 1991-2020 ». `stations` est le dénominateur à afficher, `excluded` les stations écartées et leur raison : ici 25 stations, sans l'Oyapock, dont la référence 1991-2020 est désactivée.

## `GET /api/v1/stations`

Liste des 26 stations. Un élément :

```json
{"code":"U251201001","name":"Le Doubs à Besançon - Moulin Saint-Paul","site":"U2512010","region":"BOURGOGNE-FRANCHE-COMTE",
 "lat":47.24027,"lon":6.02996,"basin_km2":4690.0,"group":"regional","influence":{"local":"none","general":"none"},
 "period":{"from":"1921-01-01","to":"2026-12-30"},"filled_days":38682,"zero_days":0,"complete_years":104,
 "gap_count":3,"longest_gap":{"from":"1968-05-01","to":"1968-05-31","days":31},"flat_runs":[],"low_month":8,"high_month":12,
 "default_reference":"1991-2020",
 "references":{
  "1991-2020":{"status":"normal","min_percent":100,"least_covered_date":"01-01","june_to_september_median_m3s":29.3945},
  "1971-2000":{"status":"normal","min_percent":100,"least_covered_date":"01-01","june_to_september_median_m3s":28.5275}}}
```

- `group` : `regional` ou `large_river`. `longest_gap` vaut `null` sans trou.
- `flat_runs` : au moins 30 jours de suite au même débit non nul, `{"from","to","days","m3s"}`.
- `june_to_september_median_m3s` : `null` sous 90 % des jours de ces quatre mois. Ne pas dire « été » en Guyane.

## `GET /api/v1/stations/{code}/years/{année}?ref=`

```json
{"station":"U251201001","year":2022,"period":{"from":"1921-01-01","to":"2026-12-30"},
 "reference":{"from":1991,"to":2020,"window_days":15,"status":"normal","min_percent":100},
 "days":[…,{"date":"2022-08-15","m3s":8.688,"p10":11.9964,"median":22.4295,"p90":98.3732,"class":"below_p10","status":"validated","method":"computed","quality":"good"},…],
 "summary":{"days":365,"filled":365,"complete":true,"in_progress":false,"revisable":false,"unvalidated_days":0,"status_days":{"validated":365},"flat_runs":[]},
 "revision":"1cf08c2efb6f"}
```

- `days` contient tous les jours du calendrier, 365 ou 366, dans l'ordre. Le 29 février n'y est que les années bissextiles.
- Une année entièrement vide au milieu de la période répond 200 avec des `null` (la Bourbre de 1911 à 1962, et en 1980). Avant ou après la période : 404 `no_data_in_year`.
- `complete` : année finie d'au moins 350 jours. `in_progress` : pas finie à la date d'extraction.
- **Validation**, dans cet ordre :
  1. `revisable` vrai : « Données encore révisables ». Seulement l'année en cours, et la précédente s'il y reste des jours non validés.
  2. sinon, `unvalidated_days` supérieur à 0 : « {n} jours non encore validés par le producteur ».
  3. sinon, rien : tous les jours renseignés sont validés.
- `revision` : empreinte de cette réponse, donc de la station, de l'année et de la référence. C'est elle qu'il faut mettre dans `snap=` : `snapshot` change chaque semaine même sans révision.

## `GET /api/v1/stations/{code}/dates/{mm-jj}?ref=`

```json
{"station":"U251201001","date":"08-15","period":{"from":"1921-01-01","to":"2026-12-30"},
 "reference":{"from":1991,"to":2020,"window_days":15,"status":"normal","min_percent":100},
 "thresholds":{"p10":11.9964,"median":22.4295,"p90":98.3732,"values":450,"possible":450},
 "years":[{"year":1921,"m3s":14.305,"class":"usual","status":"prevalidated","method":"expert","quality":"good"},…,
  {"year":2022,"m3s":8.688,"class":"below_p10","status":"validated","method":"computed","quality":"good"},…],
 "revision":"cd9721f2a963"}
```

`years` ne contient que les années où cette date existe et tombe dans `period` : un `m3s` à `null` y est donc toujours un vrai trou. Pour `02-29`, seulement des années bissextiles. `thresholds` vaut `null` si la référence est désactivée.

## `GET /api/v1/stations/{code}/landscape`

Une grille année x 366 jours, sans référence ni code qualité.

```json
{"station":"U251201001","unit":"m3/s","first_year":1921,"last_year":2026,"leap_day_index":59,
 "period":{"from":"1921-01-01","to":"2026-12-30"},"max_m3s":1284.778,"m3s":[[…366 valeurs…],…106 années…]}
```

- **`m3s[a][j]`** : débit de l'année `first_year + a`, au rang `j` d'un calendrier **bissextile**. `m3s` a `last_year - first_year + 1` lignes de 366 valeurs exactement.
- **Rangs `j`** : 0 le 1er janvier, 58 le 28 février, 59 le 29 février, 60 le 1er mars, 227 le 15 août, 365 le 31 décembre. Une date garde le même rang toutes les années.
- **29 février** : hors année bissextile, le rang 59 vaut toujours `null`, car la date n'existe pas. Relier alors les rangs 58 et 60 : ce n'est pas combler un trou. Exemple, rangs 57 à 61 : 2020 donne `[152.798,204.807,217.611,215.015,243.375]`, 2022 donne `[140.709,116.506,null,96.106,87.399]`.
- **Absences** : tout autre `null` est une absence, jamais 0 ; ne rien relier. Avant `period.from` et après `period.to`, ce n'est pas un trou mais l'extérieur de la série.
- **Années vides** : aucune n'est sautée. La Bourbre a 118 lignes, de 1909 à 2026, dont 53 entièrement `null`. La profondeur reste donc proportionnelle au temps.
- **Débits nuls** : `0`, à dessiner comme une valeur (43 jours, tous au Lay). Une racine carrée les accepte, un logarithme non.
- **`max_m3s`** : plus grande valeur de la grille, pour l'échelle.

```ts
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const value = grid.m3s[year - grid.first_year][index];            // number | null
const exists = index !== grid.leap_day_index || leap(year);       // faux : passer ce rang sans couper le trait
```

Taille : de 58 à 127 lignes ; au plus 323 Ko, environ 100 Ko une fois compressé par le proxy.

## `GET /api/v1/stations/{code}/export.csv?from=&to=`

UTF-8 avec BOM, une ligne par jour du calendrier. Bornes `aaaa-mm-jj` facultatives, ramenées à la période de la station.

```csv
station,date,m3s,status_code,status,method_code,method,quality_code,quality
U251201001,2022-08-14,6.517,16,validated,8,computed,20,good
U251201001,2022-08-15,8.688,16,validated,8,computed,20,good
```

Jour sans valeur : `m3s` et codes vides. Les seuils n'y sont pas. La réponse est compressée si le client accepte gzip. Le serveur prépare un export à la fois : les suivants attendent, sans ralentir les autres accès.
