#!/usr/bin/env bash
# Tests de l'image, puis essai de l'ensemble sur l'extrait de six stations, sans contacter Hub'Eau.
# Remplace l'instance locale si elle tourne, avec ses données.
# FULL=1 ajoute les 26 stations, depuis data/raw (non versionné, produit par analyse/explorer.py).
set -euo pipefail
cd "$(dirname "$0")"
export TAG=${TAG:-dev} PORT=${PORT:-18900}
image=ghcr.io/toufik98/memoire-rivieres-api
# L'image embarque une copie du panel et des attendus : elle doit rester identique à l'original.
cmp analyse/panel.json api/app/panel.json
cmp analyse/reference/attendus.json api/tests/reference/attendus.json
docker build --target test -t "$image:test" api
docker build -t "$image:$TAG" api
if [ -n "${FULL:-}" ]; then
  docker run --rm --network none --memory 1g -v "$PWD/data/raw:/raw:ro" -v "$PWD/analyse:/analyse:ro" \
    -e RAW_DIR=/raw -e ANALYSE_DIR=/analyse "$image:test" python -m pytest -q -p no:cacheprovider tests/test_full.py
fi
trap 'docker compose --profile jobs down --volumes' EXIT
docker compose up -d --wait
get() { curl -fsS --retry 5 --retry-connrefused --retry-delay 1 "http://127.0.0.1:${PORT}/projects/memoire-rivieres$1"; }
job() { docker compose run --rm -T -e SOURCE_URL=sample memoire-rivieres-job-import "$@"; }

get /health | grep -q "\"version\":\"$TAG\",\"data\":null"
get /api/openapi.json | grep -q '"openapi"'
# Deux imports de suite donnent les mêmes réponses.
profile=/api/v1/stations/U251201001/years/2022
job; first=$(get $profile | sha256sum); one=$(get /health)
job; second=$(get $profile | sha256sum); two=$(get /health)
[ "$first" = "$second" ] && [ "$one" != "$two" ]
grep -q '"stale":false' <<<"$two"
get $profile | grep -q '"date":"2022-08-15","m3s":8.688,"p10":11.9964,"median":22.4295,"p90":98.3732,"class":"below_p10"'
# Un import tué en pleine écriture laisse un dossier .partial et ne change rien à ce qui est servi.
job sh -c 'python -m app.importer &
  until ls /data/*.partial/stations/*.json 2>/dev/null; do kill -0 $! || exit 1; sleep 0.05; done
  kill -9 $! && ls -d /data/*.partial'
[ "$(get /health)" = "$two" ]
# Retour à l'instantané précédent, visible dans /health.
job python -m app.importer --restore
[ "$(get /health)" = "$one" ]
[ -n "${FULL:-}" ] || echo "NON VÉRIFIÉ ici : les 26 stations et les 735 491 lignes (FULL=1 ./test.sh)"
echo "Tests réussis"
