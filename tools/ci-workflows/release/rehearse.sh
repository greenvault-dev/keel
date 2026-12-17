#!/usr/bin/env bash
# Rehearse the first release on committed sources. No registry writes, tags or pushes.
set -euo pipefail

root=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse HEAD)
trial=$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd -P)/keel-first.XXXXXXXX")
printf 'Rehearsing %s in %s\n' "$revision" "$trial"
mkdir "$trial/source" "$trial/consumer"
git -C "$root" archive "$revision" | tar -xf - -C "$trial/source"
cd "$trial/source"
git init -q
pnpm install --frozen-lockfile
pnpm exec changeset version
pnpm install --lockfile-only
pnpm install --frozen-lockfile

# Match the version commit that the publishing job would see.
git add .
git -c user.name=Rehearsal -c user.email= commit --quiet -m "Rehearse release versions"
pnpm build
pnpm exec changeset pack --out-dir "$trial/release"
bash tools/ci-workflows/release/provenance.sh releases "$trial/release" > "$trial/plan.tsv"
test -s "$trial/plan.tsv"

# A first release needs a plan for every public workspace member, including leaf packages.
jq -r 'select(.private != true) | [.name, .version] | @tsv' packages/*/package.json tools/*/package.json | LC_ALL=C sort > "$trial/expected.tsv"
cut -f1,2 "$trial/plan.tsv" | LC_ALL=C sort > "$trial/actual.tsv"
diff -u "$trial/expected.tsv" "$trial/actual.tsv"
pnpm check:toolkit --base HEAD --packed-dir "$trial/release/packages"
disclosure=not-run
if [[ -n "${KEEL_LEAK_TERMS:-}" ]]; then
  pnpm --filter @keel-kit/ci-workflows exec keel-guard --config release/guard.config.ts --tarballs "$trial/release/packages" --commits HEAD
  disclosure=passed
else
  printf '%s\n' "No KEEL_LEAK_TERMS supplied. The release disclosure scan is still required." >&2
fi

cd "$trial/consumer"
printf '%s\n' '{"name":"first-consumer","private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-audit --no-fund --save-exact "$trial"/release/packages/*.tgz
while IFS=$'\t' read -r name version _; do
  jq -e --arg name "$name" --arg version "$version" '.name == $name and .version == $version' "node_modules/$name/package.json" >/dev/null
done < "$trial/plan.tsv"
installed=$(wc -l < "$trial/plan.tsv" | tr -d ' ')
jq -e --arg revision "$revision" --arg disclosure "$disclosure" --argjson installed "$installed" '
  {revision: $revision, localDisclosureScan: $disclosure, installedTarballs: $installed,
   expectedWorkflowTag: (.name + "@" + .version)}
' "$trial/source/tools/ci-workflows/package.json" > "$trial/receipt.json"
printf 'Installed %s first-release packages. See %s/plan.tsv and receipt.json\n' "$installed" "$trial"
