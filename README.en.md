# River memory

[Français](README.md)

On that day, was this river's flow low, usual or high for the time of year, and compared with which period?
The site opens on a real case, then lets you change the river, date, year and reference period.

This project describes the past: no alerts, no forecasts. For flood risk, see [Vigicrues](https://www.vigicrues.gouv.fr).

## Start

Requires Docker with Compose.

```sh
cp .env.example .env
docker compose up -d --build --wait
docker compose run --rm -e SOURCE_URL=sample memoire-rivieres-job-import   # six stations, no network
```

Open http://localhost:18900/projects/memoire-rivieres/en/. Stop with `docker compose --profile jobs down`; add `--volumes` to delete the data too.
Without `-e SOURCE_URL=sample`, the import queries Hub'Eau for all 26 stations.

## Test

`./test.sh` builds both images, runs their tests, then tries two imports, an interrupted import and a rollback on the extract, without contacting Hub'Eau.
With Node 24 or later, `cd web && npm ci && npx playwright install chromium`, then `E2E=1 ./test.sh` adds the full browser journey.
`./scan.sh` then looks for secrets and known vulnerabilities.

## Data

Hub'Eau, PHyC database, Open Licence: [Hydrometry API](https://hubeau.eaufrance.fr/page/api-hydrometrie). The 26 stations were chosen for their long records; they do not represent every river in France.
Typefaces: Literata 6.0.3 and Inter 6.0.2, SIL Open Font License 1.1.

## Refused stations

The import compares each station with the copy in service. It refuses a station that loses more than 30 days in one year, more than 1% of its values, or whose reference period gets worse. That station keeps its previous copy and the others move on. `refused_stations` in `/api/v1/meta` lists it, and its page shows the date of that copy right away.
If the producer really withdrew those values: `docker compose run --rm memoire-rivieres-job-import python -m app.importer --accept V720001001`, with one or more station codes. A station left with no value at all is never accepted: it keeps its copy until a release removes it from `api/app/panel.json`. Only one import runs at a time: a second one stops at once without changing anything.

## Restore

`docker compose run --rm memoire-rivieres-job-import python -m app.importer --restore` puts the previous snapshot back in service. `data.snapshot` in `/health` shows the change.

Architecture, endpoints and data rules are described in [README.md](README.md).
