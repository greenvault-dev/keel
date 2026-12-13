#!/usr/bin/env bash
# The workflow files of @keel-kit/ci-workflows live outside its folder, where Changesets does not see them change.
#   changeset-check.sh [<base>]   fail when a workflow file of the package, or its release/ or fixtures/ folder,
#                                 changed between <base> (default HEAD^1) and HEAD without a changeset, added or
#                                 changed in that range, that names the package
# Run it from anywhere inside the repository. Exit 0 fine, 1 a changeset is missing, 2 the range cannot be read.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
package="$(jq -r '.name' "${here}/../package.json")"
base="${1:-HEAD^1}"
top="$(git rev-parse --show-toplevel)"
cd "${top}"
if ! git rev-parse --verify --quiet "${base}^{commit}" > /dev/null; then
  echo "changeset-check: cannot read ${base}; fetch at least two commits" >&2
  exit 2
fi
watched=(
  .github/workflows/node-gate.yml
  .github/workflows/uv-gate.yml
  .github/workflows/renovate.yml
  .github/workflows/release.yml
  tools/ci-workflows/release
  tools/ci-workflows/fixtures
)
changed="$(git diff --name-only "${base}" HEAD -- "${watched[@]}")"
if [[ -z "${changed}" ]]; then
  echo "changeset-check: no workflow file of ${package} changed"
  exit 0
fi
named=0
while IFS= read -r file; do
  if [[ -z "${file}" || ! -f "${file}" ]]; then continue; fi
  # The front matter is the block between the first two lines that are exactly ---.
  if awk -v pkg="${package}" '
    NR == 1 { if ($0 != "---") exit; next }
    $0 == "---" { closed = 1; exit }
    { line = $0; gsub(/["'\'']/, "", line); if (index(line, pkg ":") == 1) found = 1 }
    END { exit (closed && found) ? 0 : 1 }
  ' "${file}"; then
    named=1
  fi
done <<< "$(git diff --name-only --diff-filter=AM "${base}" HEAD -- '.changeset/*.md')"
if (( named )); then
  echo "changeset-check: the workflow change has a changeset naming ${package}"
  exit 0
fi
echo "changeset-check: these files of ${package} changed without a changeset naming it:" >&2
mapfile -t files <<< "${changed}"
printf '  %s\n' "${files[@]}" >&2
echo "add one with: pnpm exec changeset (select ${package})" >&2
exit 1
