#!/usr/bin/env bash
set -euo pipefail

: "${RELEASE_TAG:?RELEASE_TAG is required}"
: "${REPOSITORY:?REPOSITORY is required}"
: "${TARGET_SHA:?TARGET_SHA is required}"

verify_only=false
case "${1:-}" in
"") ;;
--verify-only) verify_only=true ;;
*)
  echo "::error::Usage: $0 [--verify-only]" >&2
  exit 2
  ;;
esac

if [[ "$#" -gt 1 ]]; then
  echo "::error::Usage: $0 [--verify-only]" >&2
  exit 2
fi

if [[ ! "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::Release tag '$RELEASE_TAG' does not match the expected v1.2.3 format." >&2
  exit 1
fi

if [[ ! "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Target SHA '$TARGET_SHA' is not a full Git commit SHA." >&2
  exit 1
fi

tag_ref="refs/tags/$RELEASE_TAG"

lookup_tag_ref() {
  gh api "repos/$REPOSITORY/git/matching-refs/tags/$RELEASE_TAG" \
    --jq ".[] | select(.ref == \"$tag_ref\") | [.object.type, .object.sha] | @tsv"
}

verify_tag_target() {
  local ref_target="$1"
  local object_type
  local object_sha
  local extra
  local resolved_sha
  local tag_target
  local target_type
  local target_sha

  if [[ -z "$ref_target" || "$ref_target" == *$'\n'* ]]; then
    echo "::error::Unable to verify a unique ref for '$tag_ref'." >&2
    return 1
  fi

  IFS=$'\t' read -r object_type object_sha extra <<<"$ref_target"
  if [[ ! "$object_type" =~ ^(commit|tag)$ || ! "$object_sha" =~ ^[0-9a-f]{40}$ || -n "${extra:-}" ]]; then
    echo "::error::Tag '$RELEASE_TAG' returned an unverifiable Git object." >&2
    return 1
  fi

  if [[ "$object_type" == "commit" ]]; then
    resolved_sha="$object_sha"
  else
    if ! tag_target="$(gh api "repos/$REPOSITORY/git/tags/$object_sha" \
      --jq '[.object.type, .object.sha] | @tsv')"; then
      echo "::error::Tag '$RELEASE_TAG' exists but its immutable tag object cannot be verified." >&2
      return 1
    fi

    if [[ -z "$tag_target" || "$tag_target" == *$'\n'* ]]; then
      echo "::error::Tag '$RELEASE_TAG' returned an unverifiable immutable tag object." >&2
      return 1
    fi

    IFS=$'\t' read -r target_type target_sha extra <<<"$tag_target"
    if [[ "$target_type" != "commit" || ! "$target_sha" =~ ^[0-9a-f]{40}$ || -n "${extra:-}" ]]; then
      echo "::error::Tag '$RELEASE_TAG' does not point directly to a verifiable commit." >&2
      return 1
    fi
    resolved_sha="$target_sha"
  fi

  if [[ ! "$resolved_sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::Tag '$RELEASE_TAG' resolved to an invalid commit SHA." >&2
    return 1
  fi

  if [[ "$resolved_sha" != "$TARGET_SHA" ]]; then
    echo "::error::Tag '$RELEASE_TAG' resolves to '$resolved_sha', expected '$TARGET_SHA'." >&2
    return 1
  fi
}

existing_ref="$(lookup_tag_ref)"
if [[ -n "$existing_ref" ]]; then
  verify_tag_target "$existing_ref"
  echo "Tag '$RELEASE_TAG' already exists at verified release SHA '$TARGET_SHA'; continuing."
  exit 0
fi

if [[ "$verify_only" == "true" ]]; then
  echo "::error::Tag '$RELEASE_TAG' does not exist at the required release SHA '$TARGET_SHA'." >&2
  exit 1
fi

tag_object_sha="$(gh api "repos/$REPOSITORY/git/tags" \
  --method POST \
  -f tag="$RELEASE_TAG" \
  -f message="Release $RELEASE_TAG" \
  -f object="$TARGET_SHA" \
  -f type=commit \
  --jq .sha)"

if [[ ! "$tag_object_sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::GitHub returned an invalid annotated tag object SHA." >&2
  exit 1
fi

created_by_this_request=true
if ! gh api "repos/$REPOSITORY/git/refs" \
  --method POST \
  -f ref="$tag_ref" \
  -f sha="$tag_object_sha" >/dev/null; then
  created_by_this_request=false
  echo "::warning::Tag ref creation failed; checking whether another request created the expected tag."
fi

created_ref="$(lookup_tag_ref)"
if [[ -z "$created_ref" ]]; then
  echo "::error::Tag '$RELEASE_TAG' was not created and no existing tag can be verified." >&2
  exit 1
fi

verify_tag_target "$created_ref"
if [[ "$created_by_this_request" == "true" ]]; then
  echo "Created and verified tag '$RELEASE_TAG' at release SHA '$TARGET_SHA'."
else
  echo "Tag '$RELEASE_TAG' appeared after the creation race and was verified at release SHA '$TARGET_SHA'."
fi
