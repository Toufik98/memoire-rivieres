# Mémoire des rivières

Ce jour-là, le débit de cette rivière était-il bas, habituel ou haut pour la saison, et par rapport à quelle époque ?
Ce dépôt contient pour l'instant l'import et l'API ; l'interface reste à faire.

Ce projet décrit le passé : ni alerte, ni prévision. Risque de crue : consultez [Vigicrues](https://www.vigicrues.gouv.fr).

## Démarrer

Prérequis : Docker avec Compose.

```sh
cp .env.example .env
docker compose up -d --build --wait
docker compose run --rm -e SOURCE_URL=sample memoire-rivieres-job-import   # extrait de six stations, sans réseau
```

L'API répond sur http://localhost:18900/projects/memoire-rivieres/api/v1/meta. Arrêter : `docker compose --profile jobs down`, avec `--volumes` pour effacer aussi les données.

Pour les 26 stations, sans `-e SOURCE_URL=sample`, l'import interroge Hub'Eau (environ 80 appels, l'un après l'autre, en 5 minutes environ). Si `analyse/explorer.py` a déjà rempli `data/raw` :

```sh
docker compose run --rm -v "$PWD/data/raw:/raw:ro" -e SOURCE_URL=file:///raw memoire-rivieres-job-import
```

## Tester

`./test.sh` construit l'image, lance ses tests, puis essaie sur l'extrait deux imports, un import tué en pleine écriture et un retour en arrière. Il ne contacte pas Hub'Eau et remplace l'instance locale.
`FULL=1 ./test.sh` ajoute les 26 stations et les 735 491 lignes, depuis `data/raw`, qui n'est pas dans Git.
`./scan.sh` cherche ensuite des secrets et des failles connues.
La CI (`.github/workflows/ci.yml`) est écrite mais inactive ; son en-tête dit comment l'activer.

## Fonctionnement

- **Import** (`api/app/importer.py`) : une station à la fois, trois tranches de dates. La tranche récente est relue à chaque fois, les anciennes seulement si Hub'Eau les a republiées, et tout une fois par an. Une ligne en double, d'une autre station, d'un code site, sans code qualité ou dans une autre unité arrête l'import.
- **Bascule** : l'instantané n'est servi qu'une fois complet et contrôlé. Une erreur ou une coupure laisse l'ancien en service. Les deux derniers sont gardés, avec les réponses reçues.
- **Calculs** (`api/app/hydro.py`) : en entiers, sans arrondi avant l'affichage.
- **API** (`api/app/features.py`) : lit un fichier préparé par station. Contrat, exemples et format du paysage : [docs/api.md](docs/api.md).

Rythme prévu : une fois par semaine. `stale` passe à vrai 14 jours après la dernière vérification réussie.

Si un import est refusé ou échoue :

- l'instantané précédent, déjà contrôlé, reste servi, et `/health` ne change pas avant ces 14 jours ;
- sur le serveur, `run-jobs` signale l'échec tout de suite et garde le détail dans le journal de la tâche.

## Données et limites

Hub'Eau, base PHyC, Licence ouverte : [API Hydrométrie](https://hubeau.eaufrance.fr/page/api-hydrometrie). Choix, mesures et biais : [docs/donnees.md](docs/donnees.md).

- 26 stations choisies, anciennes et encore ouvertes : elles ne représentent pas toutes les rivières de France. La Seine n'y est pas.
- Un débit sous le 10e centile est bas pour la date, rien de plus.
- L'année en cours et les jours non validés peuvent être révisés.
- L'import s'arrête si une station perd plus de 1 % de ses lignes, même si le producteur les a retirées volontairement : il faut alors vérifier, puis changer `MAX_LOSS_PERCENT`.

## Restaurer

Relancer l'import suffit le plus souvent. Pour revenir à l'instantané précédent :

```sh
curl -s http://localhost:18900/projects/memoire-rivieres/health      # noter data.snapshot
docker compose run --rm memoire-rivieres-job-import python -m app.importer --restore
curl -s http://localhost:18900/projects/memoire-rivieres/health      # data.snapshot a changé
```

La commande vérifie d'abord l'empreinte de chaque fichier. L'import suivant publie de nouveau les données du producteur.
