#!/usr/bin/env bash
# Applies every .sql file of a folder, in name order, to the database named by KEEL_PG_TEST_URL.
# node-gate's db-setup runs it on the Postgres service, so the squawk fixture is also applied for real.
set -euo pipefail

if [[ $# -ne 1 || ! -d "$1" ]]; then
  echo "usage: apply-migrations.sh <folder of .sql files>" >&2
  exit 2
fi
if [[ -z "${KEEL_PG_TEST_URL:-}" ]]; then
  echo "apply-migrations: KEEL_PG_TEST_URL is not set" >&2
  exit 2
fi

shopt -s nullglob
files=("$1"/*.sql)
if [[ ${#files[@]} -eq 0 ]]; then
  echo "apply-migrations: $1 holds no .sql file" >&2
  exit 2
fi
for file in "${files[@]}"; do
  psql "${KEEL_PG_TEST_URL}" --no-psqlrc --quiet -v ON_ERROR_STOP=1 -f "${file}"
  echo "applied ${file##*/}"
done
