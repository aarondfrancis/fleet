#!/usr/bin/env bash
set -euo pipefail

DMG_PATH="${1:?usage: verify-macos-dmg-hidden-files.sh <path-to-dmg>}"

if [[ ! -f "$DMG_PATH" ]]; then
  echo "DMG not found: $DMG_PATH" >&2
  exit 1
fi

MOUNT_POINT="$(mktemp -d)"

cleanup() {
  if [[ -d "${MOUNT_POINT:-}" ]]; then
    hdiutil detach "$MOUNT_POINT" -quiet || true
    rm -rf "$MOUNT_POINT"
  fi
}

trap cleanup EXIT

hdiutil attach "$DMG_PATH" -readonly -nobrowse -mountpoint "$MOUNT_POINT" >/dev/null

for target in \
  "$MOUNT_POINT/.background" \
  "$MOUNT_POINT/.background/dmg-background.tiff" \
  "$MOUNT_POINT/.VolumeIcon.icns" \
  "$MOUNT_POINT/.DS_Store"; do
  if [[ ! -e "$target" ]]; then
    echo "Expected DMG support file is missing: $target" >&2
    exit 1
  fi

  attrs="$(xcrun GetFileInfo -a "$target")"
  if [[ "$attrs" != *V* ]]; then
    echo "Expected Finder invisible flag on $target, got attrs=$attrs" >&2
    exit 1
  fi
done
