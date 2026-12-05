#!/bin/sh
# Exercise the macOS installer against temporary bundles and fake signing/app processes.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
app="Runner Dashboard.app"
unset CARGO_TARGET_DIR CARGO_BUILD_TARGET_DIR CARGO_BUILD_TARGET INSTALL_BUNDLE
export INSTALL_DIR="$root/apps" SKIP_BUILD=1
built="$root/target/release/bundle/macos/$app"
mkdir -p "$root/scripts" "$root/bin" "$INSTALL_DIR/.$app.previous" "$built/Contents"
cp "$(dirname "$0")/install-app.sh" "$root/scripts/"
touch "$INSTALL_DIR/.$app.previous/original" "$built/replacement"
/usr/libexec/PlistBuddy -c 'Add :CFBundleShortVersionString string 1' "$built/Contents/Info.plist" >/dev/null
export PATH="$root/bin:$PATH"
printf '#!/bin/sh\nexit 1\n' > "$root/bin/osascript"
printf '#!/bin/sh\nexit "${SIGN_STATUS:-0}"\n' > "$root/bin/codesign"
cat > "$root/bin/mv" <<'MOCK'
#!/bin/sh
case "$1" in
  *.installing) [ "${FAIL_PUBLISH:-0}" = 0 ] || exit 1 ;;
esac
exec /bin/mv "$@"
MOCK
chmod +x "$root/bin/"*
installer="$root/scripts/install-app.sh"

# A retry recovers the sole remaining copy even when verification fails.
if SIGN_STATUS=1 sh "$installer"; then exit 1; fi
test -f "$INSTALL_DIR/$app/original"

# A failed second rename restores the previous installation.
if FAIL_PUBLISH=1 sh "$installer"; then exit 1; fi
test -f "$INSTALL_DIR/$app/original"

# A live lock protects staging and the installed bundle.
lock="$INSTALL_DIR/.$app.install.lock"
shlock -p "$$" -f "$lock"
if sh "$installer"; then exit 1; fi
test -f "$INSTALL_DIR/$app/original"
rm "$lock"

sh "$installer"
test -f "$INSTALL_DIR/$app/replacement"
test ! -e "$INSTALL_DIR/.$app.previous"
test ! -e "$lock"

# A signed bundle in the default tree must not mask the output of this build.
cat > "$root/bin/pnpm" <<'MOCK'
#!/bin/sh
set -eu
if [ "$1" = install ]; then exit 0; fi
[ "$1" = tauri ] && [ "$2" = build ]
case "$CARGO_TARGET_DIR" in /*) ;; *) exit 1 ;; esac
bundle="$CARGO_TARGET_DIR/${CARGO_BUILD_TARGET:+$CARGO_BUILD_TARGET/}release/bundle/macos/Runner Dashboard.app"
mkdir -p "$bundle/Contents"
printf '%s\n' "${CARGO_BUILD_TARGET:-native}" > "$bundle/fresh"
/usr/libexec/PlistBuddy -c 'Add :CFBundleShortVersionString string 2' "$bundle/Contents/Info.plist" >/dev/null
MOCK
chmod +x "$root/bin/pnpm"
CARGO_TARGET_DIR="custom build" SKIP_BUILD=0 sh "$installer"
test -f "$INSTALL_DIR/$app/fresh"
test ! -f "$INSTALL_DIR/$app/replacement"
test -f "$root/custom build/release/bundle/macos/$app/fresh"

# SKIP_BUILD reads from the same directory and fails closed if it is missing.
if CARGO_TARGET_DIR="$root/missing" sh "$installer"; then exit 1; fi
test -f "$INSTALL_DIR/$app/fresh"

# Cargo metadata can select the target through workspace configuration alone.
mkdir -p "$root/src-tauri"
touch "$root/src-tauri/Cargo.toml"
cat > "$root/bin/cargo" <<'MOCK'
#!/bin/sh
[ "$1" = metadata ] || exit 1
printf '{"target_directory":"%s"}\n' "$PWD/../custom build"
MOCK
chmod +x "$root/bin/cargo"
sh "$installer"
test -f "$INSTALL_DIR/$app/fresh"

CARGO_BUILD_TARGET=aarch64-apple-darwin CARGO_TARGET_DIR="custom build" SKIP_BUILD=0 sh "$installer"
test "$(cat "$INSTALL_DIR/$app/fresh")" = aarch64-apple-darwin
INSTALL_BUNDLE="$built" sh "$installer"
test -f "$INSTALL_DIR/$app/replacement"
