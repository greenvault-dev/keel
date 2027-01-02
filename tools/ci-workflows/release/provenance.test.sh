#!/usr/bin/env bash
# Runs provenance.sh against fake pack folders and a fake npm. Exits 1 after listing every wrong answer.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${here}/provenance.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

failed=0
check() {
  local label="$1" want="$2"
  shift 2
  local status=0
  "$@" > "${work}/out" 2> "${work}/err" || status=$?
  if [[ ${status} -ne ${want} ]]; then
    echo "FAIL ${label}: exit ${status}, expected ${want}" >&2
    cat "${work}/err" >&2
    failed=1
  fi
}

# plan <dir> <name> <version> <tarball path> [<name in the tarball> <version in the tarball>]: a one-package
# pack whose tarball holds a package.json.
plan() {
  local dir="${work}/$1" name="$2" version="$3" tarball="$4" packed_name="${5:-$2}" packed_version="${6:-$3}"
  local checksum=""
  mkdir -p "${dir}/stage/package" "${dir}/packages"
  jq -n --arg n "${packed_name}" --arg v "${packed_version}" '{name: $n, version: $v}' > "${dir}/stage/package/package.json"
  if [[ "${tarball}" == packages/*.tgz && "${tarball}" != *..* ]]; then
    tar -czf "${dir}/${tarball}" -C "${dir}/stage" package
    checksum=$(openssl dgst -sha256 -binary < "${dir}/${tarball}" | openssl base64 -A)
  fi
  jq -n --arg n "${name}" --arg v "${version}" --arg t "${tarball}" --arg checksum "sha256-${checksum}" \
    '{version: 1, plan: [[{kind: "publish", name: $n, version: $v, tarball: {path: $t, integrity: $checksum}}]]}' > "${dir}/publish-plan.json"
}

mkdir -p "${work}/pack" "${work}/empty" "${work}/user-home" "${work}/cwd"
cat > "${work}/pack/publish-plan.json" << 'JSON'
{"version":1,"plan":[[{"kind":"publish","name":"@scope/a","version":"1.2.0","tarball":{"path":"packages/scope-a-1.2.0.tgz"}},
{"kind":"tag-only","name":"@scope/private","version":"0.3.0"}],
[{"kind":"publish","name":"@scope/b","version":"2.0.0","tarball":{"path":"packages/scope-b-2.0.0.tgz"}}]]}
JSON
echo '{"version":1,"plan":[[{"kind":"tag-only","name":"@scope/private","version":"0.3.0"}]]}' > "${work}/empty/publish-plan.json"

releases="$("${script}" releases "${work}/pack")"
expected=$'@scope/a\t1.2.0\tpackages/scope-a-1.2.0.tgz\n@scope/b\t2.0.0\tpackages/scope-b-2.0.0.tgz'
if [[ "${releases}" != "${expected}" ]]; then
  echo "FAIL releases: got '${releases}'" >&2
  failed=1
fi
check "releases without a plan" 2 "${script}" releases "${work}/missing"

export GITHUB_RUN_ID=82 GITHUB_RUN_ATTEMPT=1
plan stable @scope/a 1.0.0 packages/a.tgz
plan placeholder @scope/a 0.0.0 packages/a.tgz
check "stable release" 0 "${script}" stable-check "${work}/stable"
check "source placeholder" 1 "${script}" stable-check "${work}/placeholder"
plan snap @scope/a 0.3.2-pr-7.82.1 packages/a.tgz
plan bare @scope/a 0.3.2-pr-7 packages/a.tgz
plan longer @scope/a 0.3.2-pr-70.82.1 packages/a.tgz
plan beta @scope/a 1.0.0-beta-pr-7 packages/a.tgz
plan outside @scope/a 0.3.2-pr-7.82.1 packages/../../a.tgz
plan swapped @scope/a 0.3.2-pr-7.82.1 packages/a.tgz @scope/other
plan stale @scope/a 0.3.2-pr-7.82.1 packages/a.tgz @scope/a 1.2.0
check "snapshot of the right tag" 0 "${script}" snapshot-check "${work}/snap" pr-7
check "a retry needs a new build" 1 env GITHUB_RUN_ATTEMPT=2 "${script}" snapshot-check "${work}/snap" pr-7
check "another run" 1 env GITHUB_RUN_ID=83 "${script}" snapshot-check "${work}/snap" pr-7
check "a snapshot is no stable release" 1 "${script}" stable-check "${work}/snap"
printf 'changed' >> "${work}/stable/packages/a.tgz"
check "same version but changed bytes" 1 "${script}" stable-check "${work}/stable"
check "snapshot without a run ID" 1 "${script}" snapshot-check "${work}/bare" pr-7
check "snapshot of another tag" 1 "${script}" snapshot-check "${work}/snap" pr-8
check "pr-70 is no pr-7 snapshot" 1 "${script}" snapshot-check "${work}/longer" pr-7
check "a prerelease containing the tag is no snapshot" 1 "${script}" snapshot-check "${work}/beta" pr-7
check "a tarball path outside packages/" 1 "${script}" snapshot-check "${work}/outside" pr-7
check "a tarball of another package" 1 "${script}" snapshot-check "${work}/swapped" pr-7
check "a tarball of another version" 1 "${script}" snapshot-check "${work}/stale" pr-7
check "a release is no snapshot" 1 "${script}" snapshot-check "${work}/pack" pr-7
check "an empty pack is no snapshot" 1 "${script}" snapshot-check "${work}/empty" pr-7
check "a dist-tag that is a pattern" 2 "${script}" snapshot-check "${work}/snap" 'pr-.*'

# A fake npm. Versions in $ATTESTED carry provenance from call number $FROM_CALL on (default 1); $NPM_ERROR makes
# it print npm's JSON error object on stdout and exit 1, as npm 11 does for a 404 or an unreachable registry.
cat > "${work}/npm" << 'SH'
#!/usr/bin/env bash
calls=$(( $(cat "${CALLS}" 2> /dev/null || echo 0) + 1 ))
echo "${calls}" > "${CALLS}"
if [[ -f package.json ]]; then NPM_ERROR=EBADDEVENGINES; fi
if [[ -n "${NPM_ERROR:-}" ]]; then
  echo "{\"error\":{\"code\":\"${NPM_ERROR}\",\"summary\":\"request failed\"}}"
  exit 1
fi
if (( calls >= ${FROM_CALL:-1} )) && [[ " ${ATTESTED} " == *" $2 "* ]]; then
  echo '{"predicateType":"https://slsa.dev/provenance/v1"}'
fi
SH
chmod +x "${work}/npm"

verify() {
  rm -f "${work}/calls"
  env CALLS="${work}/calls" "$@" "${script}" verify "${work}/pack"
}
export NPM="${work}/npm" VERIFY_DELAY=0
check "every version attested" 0 verify VERIFY_TRIES=1 ATTESTED="@scope/a@1.2.0 @scope/b@2.0.0"
check "one version without provenance" 1 verify VERIFY_TRIES=2 ATTESTED="@scope/a@1.2.0"
check "attested on the second try" 0 verify VERIFY_TRIES=2 FROM_CALL=2 ATTESTED="@scope/a@1.2.0 @scope/b@2.0.0"
check "one try is not enough" 1 verify VERIFY_TRIES=1 FROM_CALL=2 ATTESTED="@scope/a@1.2.0 @scope/b@2.0.0"
check "a version the registry does not have" 1 verify VERIFY_TRIES=2 NPM_ERROR=E404 ATTESTED=""
check "an unreachable registry" 1 verify VERIFY_TRIES=2 NPM_ERROR=ECONNREFUSED ATTESTED="@scope/a@1.2.0 @scope/b@2.0.0"
mkdir -p "${work}/checkout" && echo '{}' > "${work}/checkout/package.json"
inside() { (cd "${work}/checkout" && verify "$@"); }
check "run inside a checkout where npm refuses to work" 0 inside VERIFY_TRIES=1 ATTESTED="@scope/a@1.2.0 @scope/b@2.0.0"
check "nothing to verify" 1 env CALLS="${work}/calls" ATTESTED="" "${script}" verify "${work}/empty"

oidc="ACTIONS_ID_TOKEN_REQUEST_URL=https://example.com/token"
preflight() { (cd "${work}/cwd" && env -i "PATH=${PATH}" "HOME=${work}/user-home" "$@" "${script}" preflight); }
token="//registry.npmjs.org/:_authToken=canary-3f9a"
check "oidc and no token" 0 preflight "${oidc}"
check "no oidc" 1 preflight
check "a token in the environment" 1 preflight "${oidc}" NODE_AUTH_TOKEN=canary-3f9a
echo "${token}" > "${work}/cwd/.npmrc"
check "a token in the project npmrc" 1 preflight "${oidc}"
rm "${work}/cwd/.npmrc"
echo "${token}" > "${work}/userconfig"
check "a token in NPM_CONFIG_USERCONFIG" 1 preflight "${oidc}" NPM_CONFIG_USERCONFIG="${work}/userconfig"
echo "${token}" > "${work}/user-home/.npmrc"
check "a token in the user npmrc" 1 preflight "${oidc}"
check "unknown command" 2 "${script}" publish

if [[ ${failed} -ne 0 ]]; then exit 1; fi
echo "provenance: all cases pass"
