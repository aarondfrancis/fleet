#!/bin/sh
# Builds Runner Dashboard and installs it as /Applications/Runner Dashboard.app.
#
#   sh scripts/install-app.sh
#
# Env overrides: INSTALL_DIR (default /Applications), SKIP_BUILD=1 to install
# a prebuilt bundle. If that directory contains multiple bundles, set
# INSTALL_BUNDLE to the desired .app path or CARGO_BUILD_TARGET to its triple.
#
# The new copy is staged next to the destination, then swapped in with two
# renames, so a failed build or copy leaves the installed app untouched.
# Pasted GitHub tokens and settings live in the Keychain and
# ~/Library/Application Support, not in the app, so they survive reinstalls.
set -eu

cd "$(dirname "$0")/.."
APP="Runner Dashboard.app"
DEST_DIR="${INSTALL_DIR:-/Applications}"

if [ ! -w "$DEST_DIR" ]; then
  echo "error: $DEST_DIR isn't writable by $(id -un)" >&2
  exit 1
fi

dest="$DEST_DIR/$APP"
staged="$DEST_DIR/.$APP.installing"
old="$DEST_DIR/.$APP.previous"
lock="$DEST_DIR/.$APP.install.lock"
shlock -p "$$" -f "$lock" || { echo "error: couldn't acquire install lock at $lock" >&2; exit 1; }
build_log=
trap 'rm -f "$lock"; if [ -n "$build_log" ]; then rm -f "$build_log"; fi' EXIT

# A previous install may have stopped between the two renames. Recover even if
# this invocation subsequently fails to build or verify its replacement.
if [ ! -e "$dest" ] && [ -d "$old" ]; then
  mv "$old" "$dest"
fi

# Use the same absolute directory for the Tauri build and for bundle selection.
# This also keeps relative overrides stable when Tauri changes into src-tauri.
if [ -z "${CARGO_TARGET_DIR:-}" ] && [ -f src-tauri/Cargo.toml ] && command -v cargo >/dev/null; then
  CARGO_TARGET_DIR=$(cd src-tauri && cargo metadata --no-deps --format-version 1 --offline --locked |
    /usr/bin/plutil -extract target_directory raw -o - -)
fi
CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-${CARGO_BUILD_TARGET_DIR:-target}}
case "$CARGO_TARGET_DIR" in
  /*) ;;
  *) CARGO_TARGET_DIR="$PWD/$CARGO_TARGET_DIR" ;;
esac
export CARGO_TARGET_DIR
bundle="release/bundle/macos/$APP"
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  pnpm install --frozen-lockfile
  build_log=$(mktemp)
  # Keep build progress visible and preserve the build exit status through tee.
  /bin/bash -o pipefail -c 'NO_COLOR=1 FORCE_COLOR=0 pnpm tauri build 2>&1 | tee "$1"' sh "$build_log"
  # The app-only Tauri configuration emits one bundle in its final summary.
  selected=$(awk '
    /^ *Finished 1 bundle at:$/ { getline; sub(/^ +/, ""); sub(/ [(][^()]+[)]$/, ""); path=$0 }
    END { print path }
  ' "$build_log")
  [ -d "$selected" ] || { echo "error: Tauri did not report an existing app bundle" >&2; exit 1; }
elif [ -n "${INSTALL_BUNDLE:-}" ]; then
  selected=$INSTALL_BUNDLE
elif [ -n "${CARGO_BUILD_TARGET:-}" ]; then
  selected="$CARGO_TARGET_DIR/$CARGO_BUILD_TARGET/$bundle"
else
  selected=
fi

BUILT=
for candidate in "$CARGO_TARGET_DIR/$bundle" "$CARGO_TARGET_DIR"/*/"$bundle"; do
  [ -d "$candidate" ] || continue
  if [ -n "$selected" ] && [ ! "$candidate" -ef "$selected" ]; then continue; fi
  if [ -n "$BUILT" ]; then
    [ "$candidate" -ef "$BUILT" ] && continue
    echo "error: multiple app bundles exist under $CARGO_TARGET_DIR; set INSTALL_BUNDLE to the one to install" >&2
    exit 1
  fi
  BUILT=$candidate
done
[ -n "$BUILT" ] || { echo "error: no matching $APP was built under $CARGO_TARGET_DIR" >&2; exit 1; }
codesign --verify --deep --strict "$BUILT"

# Quit a running copy so the swap doesn't pull files out from under it.
if osascript -e 'application id "dev.runnerdashboard.app" is running' 2>/dev/null | grep -q true; then
  echo "Quitting Runner Dashboard…"
  osascript -e 'tell application id "dev.runnerdashboard.app" to quit' || true
  i=0
  while osascript -e 'application id "dev.runnerdashboard.app" is running' 2>/dev/null | grep -q true; do
    i=$((i + 1))
    [ $i -gt 20 ] && { echo "error: Runner Dashboard didn't quit" >&2; exit 1; }
    sleep 0.5
  done
fi

rm -rf "$staged"
ditto "$BUILT" "$staged"
codesign --verify --deep --strict "$staged"
if [ -d "$dest" ]; then
  rm -rf "$old"
  mv "$dest" "$old"
fi
if ! mv "$staged" "$dest"; then
  if [ -d "$old" ]; then mv "$old" "$dest"; fi
  exit 1
fi
rm -rf "$old"

version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$DEST_DIR/$APP/Contents/Info.plist")
echo "Installed Runner Dashboard $version at $DEST_DIR/$APP"
echo "Note: it's ad-hoc signed (no Developer ID), so after an update macOS may ask once to let it read the GitHub tokens you pasted into Settings."
