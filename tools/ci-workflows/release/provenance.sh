#!/usr/bin/env bash
# Release helpers for release.yml. Publishing uses OIDC trusted publishing with provenance only: no token.
#   provenance.sh preflight                 fail unless an OIDC token can be requested and no npm token is set
#   provenance.sh releases <pack-dir>       print "name<TAB>version<TAB>tarball" for each package to publish
#   provenance.sh snapshot-check <pack-dir> <dist-tag>
#                                           fail unless every version is a <dist-tag> snapshot and every tarball
#                                           holds the name and version the plan gives it
#   provenance.sh verify <pack-dir>         fail unless every published version carries a provenance attestation
# <pack-dir> is the output of `changeset pack --out-dir`. NPM (default npm), VERIFY_TRIES (default 6) and
# VERIFY_DELAY (seconds, default 10) are read from the environment.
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

# Changesets' snapshot versions are x.y.z-<tag>-<14-digit timestamp> (x.y.z-<tag> with a template that drops the
# timestamp). The tag is matched whole, so pr-7 never accepts pr-70 or a prerelease that merely contains -pr-7.
# The pack may come from a job that ran pull-request code, so each tarball is opened and its manifest compared.
snapshot_check() {
  local dir="$1" tag="$2" name version tarball manifest count=0
  if [[ ! "${tag}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; then
    echo "provenance: the dist-tag is not a plain tag" >&2
    return 2
  fi
  while IFS=$'\t' read -r name version tarball; do
    count=$((count + 1))
    if [[ ! "${version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+-"${tag}"(-[0-9]{14})?$ ]]; then
      echo "provenance: ${name}@${version} is not a ${tag} snapshot; refusing to publish it" >&2
      return 1
    fi
    if [[ ! "${tarball}" =~ ^packages/[A-Za-z0-9@._+-]+\.tgz$ || "${tarball}" == *..* ]]; then
      echo "provenance: ${name}@${version} has a tarball path outside packages/" >&2
      return 1
    fi
    if ! manifest="$(tar -xzOf "${dir}/${tarball}" package/package.json 2> /dev/null)" ||
      [[ "$(jq -r '[.name, .version] | @tsv' <<< "${manifest}" 2> /dev/null)" != "${name}"$'\t'"${version}" ]]; then
      echo "provenance: the tarball of ${name}@${version} holds another package or version" >&2
      return 1
    fi
  done < <(releases "${dir}")
  if [[ ${count} -eq 0 ]]; then
    echo "provenance: the pack holds nothing to publish" >&2
    return 1
  fi
}

verify() {
  local dir="$1" npm="${NPM:-npm}" tries="${VERIFY_TRIES:-6}" delay="${VERIFY_DELAY:-10}"
  local name version attempt found out missing=0 count=0
  while IFS=$'\t' read -r name version _; do
    count=$((count + 1))
    found=""
    for ((attempt = 1; attempt <= tries; attempt++)); do
      # npm prints its error object on stdout with --json and exits non-zero: only a zero exit with an
      # attestation object counts.
      if out="$("${npm}" view "${name}@${version}" dist.attestations.provenance --json 2> /dev/null < /dev/null)" &&
        jq -e 'type == "object" and has("predicateType") and (has("error") | not)' <<< "${out}" > /dev/null 2>&1; then
        found=1
        break
      fi
      if ((attempt < tries)); then sleep "${delay}"; fi
    done
    if [[ -z "${found}" ]]; then
      echo "provenance: ${name}@${version} has no provenance attestation" >&2
      missing=1
    else
      echo "provenance: ${name}@${version} ok"
    fi
  done < <(releases "${dir}")
  if [[ ${count} -eq 0 ]]; then
    echo "provenance: the pack holds nothing to verify" >&2
    return 1
  fi
  return "${missing}"
}

main() {
  local command="${1:-}"
  case "${command}" in
    preflight) [[ $# -eq 1 ]] || usage; preflight ;;
    releases) [[ $# -eq 2 ]] || usage; releases "$2" ;;
    snapshot-check) [[ $# -eq 3 ]] || usage; snapshot_check "$2" "$3" ;;
    verify) [[ $# -eq 2 ]] || usage; verify "$2" ;;
    *) usage ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
