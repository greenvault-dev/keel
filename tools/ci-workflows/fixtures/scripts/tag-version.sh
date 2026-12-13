#!/usr/bin/env bash
# Prints the version of a release tag: "@scope/name@1.2.3" and "name@1.2.3" give "1.2.3".
# Exits 2 when the tag carries no x.y.z version after its last "@".
set -euo pipefail

tag_version() {
  local tag="$1"
  local version="${tag##*@}"
  if [[ "${tag}" != *@* || ! "${version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]]; then
    return 2
  fi
  printf '%s\n' "${version}"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [[ $# -ne 1 ]]; then
    echo "usage: tag-version.sh <tag>" >&2
    exit 2
  fi
  tag_version "$1"
fi
