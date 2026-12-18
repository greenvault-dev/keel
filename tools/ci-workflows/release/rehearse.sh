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
# shellcheck source=tools/ci-workflows/release/provenance.sh
source tools/ci-workflows/release/provenance.sh
build=$(snapshot_version dev)
printf 'Trial build %s\n' "$build"
pnpm install --lockfile-only
pnpm install --frozen-lockfile

# The version commit stays in the disposable checkout.
git add .
git -c user.name=Rehearsal -c user.email= commit --quiet -m "Rehearse release versions"
pnpm -r --workspace-concurrency=2 --filter '!@keel-kit/playground' --if-present run build
pnpm --filter @keel-kit/discovery check:reference
pnpm --filter @keel-kit/playground build
pnpm exec changeset pack --out-dir "$trial/release"
check_pack "$trial/release" "-$build"
releases "$trial/release" > "$trial/plan.tsv"
test -s "$trial/plan.tsv"

# A first release needs a plan for every public workspace member, including leaf packages.
jq -r 'select(.private != true) | [.name, .version] | @tsv' packages/*/package.json tools/*/package.json | LC_ALL=C sort > "$trial/expected.tsv"
cut -f1,2 "$trial/plan.tsv" | LC_ALL=C sort > "$trial/actual.tsv"
diff -u "$trial/expected.tsv" "$trial/actual.tsv"
# Preserve the planned stable versions separately. Never install a rehearsal as a stable release.
jq -r '.plan[][] | select(.kind == "publish") | [.name, (.version | split("-")[0])] | @tsv' "$trial/release/publish-plan.json" | LC_ALL=C sort > "$trial/targets.tsv"
pnpm check:toolkit --base HEAD --packed-dir "$trial/release/packages"
disclosure=not-run
if [[ -n "${KEEL_LEAK_TERMS:-}" ]]; then
  pnpm --filter @keel-kit/ci-workflows exec keel-guard --config release/guard.config.ts --tarballs "$trial/release/packages" --commits HEAD
  disclosure=passed
else
  printf '%s\n' "No KEEL_LEAK_TERMS supplied. The release disclosure scan is still required." >&2
fi

# Install only the checked tarballs, keeping the lock and plan together for replay.
cd "$trial/consumer"
printf '%s\n' '{"name":"first-consumer","private":true,"type":"module"}' > package.json
tarballs=()
while IFS=$'\t' read -r _ _ path; do tarballs+=("$trial/release/$path"); done < "$trial/plan.tsv"
npm install --ignore-scripts --no-audit --no-fund --save-exact "${tarballs[@]}"
while IFS=$'\t' read -r name version _; do
  jq -e --arg name "$name" --arg version "$version" '.name == $name and .version == $version' "node_modules/$name/package.json" >/dev/null
done < "$trial/plan.tsv"
installed=$(wc -l < "$trial/plan.tsv" | tr -d ' ')
jq -e --arg revision "$revision" --arg build "$build" --arg disclosure "$disclosure" --argjson installed "$installed" \
  --slurpfile workflow "$trial/source/tools/ci-workflows/package.json" '
  {revision: $revision, build: $build, localDisclosureScan: $disclosure, installedTarballs: $installed,
   expectedWorkflowTag: ($workflow[0] | .name + "@" + (.version | split("-")[0])),
   packages: [.plan[][] | select(.kind == "publish") | {name, version, tarball}]}
' "$trial/release/publish-plan.json" > "$trial/receipt.json"
printf 'Installed %s first-release packages. See %s/plan.tsv and receipt.json\n' "$installed" "$trial"
