#!/usr/bin/env bash
# Runs changeset-check.sh in a scratch repository, one commit per case. Exits 1 after listing every wrong answer.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${here}/changeset-check.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
repo="${work}/repo"
package="$(jq -r '.name' "${here}/../package.json")"

git() { command git -C "${repo}" -c user.name=fixture -c user.email=fixture@example.com -c commit.gpgsign=false "$@"; }
mkdir -p "${repo}/.github/workflows" "${repo}/.changeset" "${repo}/tools/ci-workflows/release" "${repo}/docs"
git init -q -b main
echo "name: node-gate" > "${repo}/.github/workflows/node-gate.yml"
echo "# docs" > "${repo}/docs/a.md"
git add -A && git commit -qm base

failed=0
# commit <label> <expected exit> <file=content>...: one commit, then the check against its parent.
commit() {
  local label="$1" want="$2" status=0 pair
  shift 2
  for pair in "$@"; do
    mkdir -p "$(dirname "${repo}/${pair%%=*}")"
    printf '%b' "${pair#*=}" > "${repo}/${pair%%=*}"
  done
  git add -A && git commit -qm "${label}"
  (cd "${repo}" && bash "${script}") > "${work}/out" 2>&1 || status=$?
  if [[ ${status} -ne ${want} ]]; then
    echo "FAIL ${label}: exit ${status}, expected ${want}" >&2
    cat "${work}/out" >&2
    failed=1
  fi
}

named="---\n\"${package}\": patch\n---\n\nA change.\n"
commit "no workflow change" 0 "docs/a.md=# changed\n"
commit "a workflow change without a changeset" 1 ".github/workflows/node-gate.yml=name: node-gate\n# one\n"
commit "a workflow change with a changeset" 0 ".github/workflows/node-gate.yml=name: node-gate\n# two\n" \
  ".changeset/ok.md=${named}"
commit "a changeset naming another package" 1 ".github/workflows/release.yml=name: release\n" \
  ".changeset/other.md=---\n\"@scope/other\": patch\n---\n\nMentions ${package} in the text only.\n"
commit "a release script change, unquoted name" 0 "tools/ci-workflows/release/x.sh=echo\n" \
  ".changeset/plain.md=---\n${package}: minor\n---\n\nA change.\n"
commit "an older changeset only" 1 "tools/ci-workflows/release/x.sh=echo again\n"
(cd "${repo}" && bash "${script}" HEAD~3) > /dev/null 2>&1 || {
  echo "FAIL a range that holds the changeset" >&2
  failed=1
}
status=0
(cd "${repo}" && bash "${script}" no-such-ref) > /dev/null 2>&1 || status=$?
if [[ ${status} -ne 2 ]]; then
  echo "FAIL an unreadable base: exit ${status}, expected 2" >&2
  failed=1
fi

if [[ ${failed} -ne 0 ]]; then exit 1; fi
echo "changeset-check: all cases pass"
