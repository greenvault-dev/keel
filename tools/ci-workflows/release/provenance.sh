#!/usr/bin/env bash
# Release helpers for release.yml. Publishing uses OIDC trusted publishing with provenance only: no token.
#   provenance.sh preflight                 fail unless an OIDC token can be requested and no npm token is set
#   provenance.sh releases <pack-dir>       print "name<TAB>version<TAB>tarball" for each package to publish
#   provenance.sh stable-check <pack-dir>   require stable identities for the normal publish path
#   provenance.sh snapshot-version <tag>     version a disposable checkout for dev or a pr-<N> run
#   provenance.sh snapshot-check <pack-dir> <pr-tag>
#                                           fail unless every version is a <dist-tag> snapshot and every tarball
#                                           holds the name and version the plan gives it
#   provenance.sh verify <pack-dir>         fail unless every published version carries a provenance attestation
# <pack-dir> is the output of `changeset pack --out-dir`. NPM (default npm), VERIFY_TRIES (rounds over the packages
# still missing, default 120) and VERIFY_DELAY (seconds between rounds, default 30) are read from the environment.
# npm accepts an upload before it lists the version, so verify waits up to an hour for the whole release.
set -euo pipefail

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}" >&2
  exit 2
}

releases() {
  local plan="$1/publish-plan.json"
  if [[ ! -f "${plan}" ]]; then
    echo "provenance: ${plan} does not exist" >&2
    return 2
  fi
  jq -r '.plan[][] | select(.kind == "publish") | [.name, .version, .tarball.path] | @tsv' "${plan}"
}

preflight() {
  local failed=0 rc
  if [[ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]]; then
    echo "provenance: no OIDC token can be requested; the job needs permissions id-token: write" >&2
    failed=1
  fi
  for name in NODE_AUTH_TOKEN NPM_TOKEN NPM_CONFIG__AUTHTOKEN npm_config__authToken; do
    if [[ -n "${!name:-}" ]]; then
      echo "provenance: ${name} is set; publishing must not fall back to a token" >&2
      failed=1
    fi
  done
  for rc in "${HOME}/.npmrc" "${PWD}/.npmrc" "${NPM_CONFIG_USERCONFIG:-}"; do
    if [[ -n "${rc}" && -f "${rc}" ]] && grep -q '_authToken' "${rc}"; then
      echo "provenance: ${rc} holds an auth token; publishing must not fall back to a token" >&2
      failed=1
    fi
  done
  return "${failed}"
}

# One suffix per build. A fresh local trial needs no shared counter. For a PR both jobs
# derive the expected suffix independently from trusted workflow metadata.
snapshot_id() {
  local tag="$1"
  if [[ "${tag}" == dev ]]; then
    node -e 'console.log("dev." + Date.now() + ".r" + require("node:crypto").randomBytes(12).toString("hex"))'
  elif [[ "${tag}" =~ ^pr-[1-9][0-9]*$ && "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]*$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s.%s.%s\n' "${tag}" "${GITHUB_RUN_ID}" "${GITHUB_RUN_ATTEMPT}"
  else
    echo "provenance: expected dev or a pull request tag with a run ID and attempt" >&2
    return 2
  fi
}

# Use Changesets' calculated package versions and keep the build suffix identical across the plan.
snapshot_version() {
  local id
  id=$(snapshot_id "$1") || return $?
  pnpm exec changeset version --snapshot "${id}" --snapshot-prerelease-template '{tag}' >&2 || return $?
  printf '%s\n' "${id}"
}

# The pack can come from PR code. Compare the full suffix and open the manifests without executing them.
check_pack() {
  local dir="$1" suffix="$2" name version tarball integrity manifest rows core digest
  rows=$(jq -er '.plan[][] | select(.kind == "publish") | [.name, .version, .tarball.path, .tarball.integrity] | @tsv' "${dir}/publish-plan.json") || return 1
  [[ -n "${rows}" ]] || { echo "provenance: the pack holds nothing to publish" >&2; return 1; }
  while IFS=$'\t' read -r name version tarball integrity; do
    core=${version%%-*}
    if [[ ! "${core}" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ||
          "${core}" == 0.0.0 || "${version}" != "${core}${suffix}" ]]; then
      echo "provenance: unexpected build identity ${name}@${version}" >&2
      return 1
    fi
    if [[ ! "${tarball}" =~ ^packages/[A-Za-z0-9@._+-]+\.tgz$ || "${tarball}" == *..* ]]; then
      echo "provenance: ${name}@${version} has a tarball path outside packages/" >&2
      return 1
    fi
    digest=$(openssl dgst -sha256 -binary < "${dir}/${tarball}" | openssl base64 -A)
    if [[ "${integrity}" != "sha256-${digest}" ]]; then
      echo "provenance: tarball integrity mismatch for ${name}@${version}" >&2
      return 1
    fi
    if ! manifest="$(tar -xzOf "${dir}/${tarball}" package/package.json 2> /dev/null)" ||
      [[ "$(jq -r '[.name, .version] | @tsv' <<< "${manifest}" 2> /dev/null)" != "${name}"$'\t'"${version}" ]]; then
      echo "provenance: the tarball of ${name}@${version} holds another package or version" >&2
      return 1
    fi
  done <<< "${rows}"
}

snapshot_check() {
  local id
  [[ "$2" == pr-* ]] || return 2
  id=$(snapshot_id "$2") || return $?
  check_pack "$1" "-${id}"
}

verify() {
  local dir="$1" npm="${NPM:-npm}" tries="${VERIFY_TRIES:-120}" delay="${VERIFY_DELAY:-30}"
  local name version entry listed attempt out reason=""
  local -a pending=() left
  listed="$(releases "${dir}")"
  while IFS=$'\t' read -r name version _; do
    if [[ -n "${name}" ]]; then pending+=("${name}@${version}"); fi
  done <<< "${listed}"
  if [[ ${#pending[@]} -eq 0 ]]; then
    echo "provenance: the pack holds nothing to verify" >&2
    return 1
  fi
  for ((attempt = 1; attempt <= tries; attempt++)); do
    left=()
    for entry in "${pending[@]}"; do
      # npm prints its error object on stdout with --json and exits non-zero: only a zero exit with an
      # attestation object counts. It runs in the pack directory: inside the repository npm refuses every command,
      # because devEngines asks for pnpm.
      if out="$(cd "${dir}" && "${npm}" view "${entry}" dist.attestations.provenance --json 2> /dev/null < /dev/null)" &&
        jq -e 'type == "object" and has("predicateType") and (has("error") | not)' <<< "${out}" > /dev/null 2>&1; then
        echo "provenance: ${entry} ok"
      else
        left+=("${entry}")
        reason="$(jq -r '.error.code // empty' <<< "${out}" 2> /dev/null || true)"
      fi
    done
    if [[ ${#left[@]} -eq 0 ]]; then return 0; fi
    pending=("${left[@]}")
    if ((attempt < tries)); then
      echo "provenance: waiting for ${#pending[@]} packages${reason:+ (npm says ${reason})}"
      sleep "${delay}"
    fi
  done
  printf 'provenance: %s has no provenance attestation\n' "${pending[@]}" >&2
  return 1
}

main() {
  local command="${1:-}"
  case "${command}" in
    preflight) [[ $# -eq 1 ]] || usage; preflight ;;
    releases) [[ $# -eq 2 ]] || usage; releases "$2" ;;
    stable-check) [[ $# -eq 2 ]] || usage; check_pack "$2" "" ;;
    snapshot-version) [[ $# -eq 2 ]] || usage; snapshot_version "$2" ;;
    snapshot-check) [[ $# -eq 3 ]] || usage; snapshot_check "$2" "$3" ;;
    verify) [[ $# -eq 2 ]] || usage; verify "$2" ;;
    *) usage ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
