#!/usr/bin/env bash
# Runs tag-version.sh over a table of tags. Exits 1 on the first wrong answer.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=tag-version.sh
source "${here}/tag-version.sh"

failed=0
expect() {
  local tag="$1" want="$2" got status=0
  got="$(tag_version "${tag}")" || status=$?
  if [[ "${want}" == "<none>" ]]; then
    if [[ ${status} -ne 2 ]]; then
      echo "FAIL ${tag}: expected no version, got '${got}' (exit ${status})" >&2
      failed=1
    fi
  elif [[ ${status} -ne 0 || "${got}" != "${want}" ]]; then
    echo "FAIL ${tag}: expected '${want}', got '${got}' (exit ${status})" >&2
    failed=1
  fi
}

expect "@keel-kit/ci-workflows@1.2.3" "1.2.3"
expect "fixture@0.1.0" "0.1.0"
expect "@keel-kit/base@2.0.0-pr-12.0" "2.0.0-pr-12.0"
expect "v1.2.3" "<none>"
expect "@keel-kit/base@latest" "<none>"
expect "" "<none>"

if [[ ${failed} -ne 0 ]]; then exit 1; fi
echo "tag-version: all cases pass"
