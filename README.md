# Mémoire des rivières

[English](README.en.md)

Ce jour-là, le débit de cette rivière était-il bas, habituel ou haut pour la saison, et par rapport à quelle époque ?
Le site s'ouvre sur un cas réel, puis laisse changer la rivière, la date, l'année et l'époque de comparaison.

Ce projet décrit le passé : ni alerte, ni prévision. Risque de crue : consultez [Vigicrues](https://www.vigicrues.gouv.fr).

## Démarrer

Prérequis : Docker avec Compose.

```sh
cp .env.example .env
docker compose up -d --build --wait
docker compose run --rm -e SOURCE_URL=sample memoire-rivieres-job-import   # extrait de six stations, sans réseau
```

Ouvrir http://localhost:18900/projects/memoire-rivieres/ ; l'API répond sous `api/v1/`. Arrêter : `docker compose --profile jobs down`, avec `--volumes` pour effacer aussi les données.

Pour les 26 stations, sans `-e SOURCE_URL=sample`, l'import interroge Hub'Eau (environ 80 appels, l'un après l'autre, en 5 minutes environ). Si `analyse/explorer.py` a déjà rempli `data/raw` :

```sh
docker compose run --rm -v "$PWD/data/raw:/raw:ro" -e SOURCE_URL=file:///raw memoire-rivieres-job-import
```

## Tester

`./test.sh` construit les deux images, lance leurs tests, puis essaie sur l'extrait deux imports, un import tué en pleine écriture et un retour en arrière. Il ne contacte pas Hub'Eau et remplace l'instance locale.
`FULL=1 ./test.sh` ajoute les 26 stations et les 735 491 lignes, depuis `data/raw`, qui n'est pas dans Git.
Avec Node 24 ou plus, `cd web && npm ci && npx playwright install chromium`, puis `E2E=1 ./test.sh` ajoute le parcours complet dans un navigateur.
`./scan.sh` cherche ensuite des secrets et des failles connues.
La CI (`.github/workflows/ci.yml`) lance ces contrôles sur chaque PR, puis publie et déploie à chaque fusion sur `main`.

## Fonctionnement

- **Import** (`api/app/importer.py`) : une station à la fois, trois tranches de dates. La tranche récente est relue à chaque fois, les anciennes seulement si Hub'Eau les a republiées, et tout une fois par an. Une ligne en double, d'une autre station, d'un code site, sans code qualité ou dans une autre unité arrête l'import.
- **Bascule** : l'instantané n'est servi qu'une fois complet et contrôlé. Une erreur ou une coupure laisse l'ancien en service. Les deux derniers sont gardés, avec les réponses reçues.
- **Calculs** (`api/app/hydro.py`) : en entiers, sans arrondi avant l'affichage.
- **API** (`api/app/features.py`) : lit un fichier préparé par station. Contrat, exemples et format du paysage : [docs/api.md](docs/api.md).
- **Interface** (`web/`) : TypeScript compilé par `tsc`, HTML, SVG et canvas, aucune bibliothèque dans le navigateur. `src/chart.ts` dessine les deux coupes, `src/view.ts` et `src/explore.ts` écrivent le HTML, `src/app.ts` réagit. `src/landscape.ts` est le contrat du paysage 3D ; `src/topview.ts` le remplace sans WebGL.
- **Première réponse** : le build l'écrit dans la page avec les mêmes fonctions, depuis trois réponses exactes de l'API gardées dans `web/reference/` (`doubs-2022.json`, `meta.json`, `stations.json`). `test.sh` compare la première à l'API ; après une révision du producteur, les remplacer ensemble.
- **Liens partagés et moteurs** : `web/share.ts` écrit les balises, les données structurées et `sitemap.xml`. `cd web && npm run apercu` redessine les deux images d'aperçu ; à relancer si le profil ou la phrase change.

Rythme prévu : une fois par semaine. `stale` passe à vrai 14 jours après la dernière vérification réussie.

Si un import échoue :

- l'instantané précédent, déjà contrôlé, reste servi, et `/health` ne change pas avant ces 14 jours ;
- sur le serveur, `run-jobs` signale l'échec tout de suite et garde le détail dans le journal de la tâche.

### Une station refusée

Une réponse bien formée peut avoir perdu ses valeurs. L'import compare donc chaque station à sa copie en service. Il la refuse si elle perd plus de 30 jours dans une même année, plus de 1 % de toutes ses valeurs, ou si une période de référence recule (de `normal` à `partial`, ou vers `disabled`). Sa copie reste alors en service, entière, et les autres stations avancent. Cela se voit :

- dans le journal : « V720001001 refusée (9132 valeurs perdues sur 38352 ; …) : sa copie vérifiée le 2027-01-01 reste en service » ;
- dans le bilan (`refused`) et dans `/api/v1/meta` (`refused_stations`), avec la date de sa dernière vérification acceptée ;
- sur la page de la station, tout de suite : la date de sa copie, et la raison. Les autres stations gardent la date du dernier import.
- sur le serveur : `bin/project status` du socle la donne comme refusée.

`run-jobs`, lui, ne signale un échec que si toutes les stations sont refusées.

La station est redemandée à chaque import, et le refus tombe de lui-même dès que le producteur se corrige. **S'il a vraiment retiré ces valeurs, le refus dure jusqu'à cette commande**, à lancer après avoir lu le journal et regardé la station chez le producteur :

```sh
docker compose run --rm memoire-rivieres-job-import python -m app.importer --accept V720001001   # sur le poste, un ou plusieurs codes
/opt/apps/bin/run-jobs memoire-rivieres import --accept V720001001                               # sur le serveur
```

Elle ne vaut que pour ces stations et cet import ; la station acceptée sert ensuite de référence. Les autres contrôles restent. Une station qui n'a plus aucune valeur n'est jamais acceptée : sa copie reste, avec sa date, jusqu'à ce qu'une version la retire de `api/app/panel.json`. Un seul import à la fois : pendant un autre, la commande s'arrête sans rien changer, et il faut la relancer. Pour revenir sur une acceptation : [Restaurer](#restaurer).

## Données et limites

Hub'Eau, base PHyC, Licence ouverte : [API Hydrométrie](https://hubeau.eaufrance.fr/page/api-hydrometrie). Choix, mesures et biais : [docs/donnees.md](docs/donnees.md).

- 26 stations choisies, anciennes et encore ouvertes : elles ne représentent pas toutes les rivières de France. La Seine n'y est pas.
- Un débit sous le 10e centile est bas pour la date, rien de plus.
- L'année en cours et les jours non validés peuvent être révisés.
- Une station qui perd trop de valeurs garde sa copie précédente, même si le producteur les a retirées volontairement : voir [Une station refusée](#une-station-refusée). Une perte plus lente, moins de 30 jours à chaque import, n'est pas vue. Des lignes anciennes effacées sans toucher aux années récentes ne se voient qu'à la relecture complète, une fois par an.

Polices servies par le site : Literata 6.0.3 et Inter 6.0.2, licence SIL Open Font 1.1 (`web/public/fonts/`).

## Restaurer

Relancer l'import suffit le plus souvent. Pour revenir à l'instantané précédent :

```sh
curl -s http://localhost:18900/projects/memoire-rivieres/health      # noter data.snapshot
docker compose run --rm memoire-rivieres-job-import python -m app.importer --restore
curl -s http://localhost:18900/projects/memoire-rivieres/health      # data.snapshot a changé
```

La commande vérifie d'abord l'empreinte de chaque fichier. L'import suivant publie de nouveau les données du producteur.
