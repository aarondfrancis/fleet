#!/usr/bin/env bash
set -euo pipefail

: "${RELEASE_TAG:?RELEASE_TAG is required}"
: "${REPOSITORY:?REPOSITORY is required}"
[[ "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
[[ "$REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || exit 1

mode="${1:-}"
case "$mode" in
"" | --allow-missing) [[ "$#" -le 1 ]] || exit 2 ;;
--tauri-build) shift ;;
*)
  echo "::error::Unknown release guard mode '$mode'." >&2
  exit 2
  ;;
esac

check_release() {
  local draft
  if ! draft="$(gh api "repos/$REPOSITORY/releases?per_page=100" --paginate \
    --jq ".[] | select(.tag_name == \"$RELEASE_TAG\") | .draft | if type == \"boolean\" then tostring else \"invalid\" end")"; then
    echo "::error::Cannot determine release state for '$RELEASE_TAG'; refusing mutation." >&2
    return 1
  fi
  case "$draft" in
  true) ;;
  "")
    if [[ "$mode" == --allow-missing ]]; then
      echo missing
      return
    fi
    echo "::error::Release '$RELEASE_TAG' is missing; a draft is required." >&2
    return 1
    ;;
  false)
    echo "::error::Release '$RELEASE_TAG' is already published; published releases are terminal." >&2
    return 1
    ;;
  *)
    echo "::error::Release '$RELEASE_TAG' has an ambiguous or invalid draft state." >&2
    return 1
    ;;
  esac
  if [[ "$mode" == --allow-missing ]]; then echo draft; fi
}

check_release
if [[ "$mode" == --tauri-build ]]; then
  bash .github/scripts/tauri-release-build.sh "$@"
  check_release
fi
