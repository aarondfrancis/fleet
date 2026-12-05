#!/bin/sh
# Exercise the macOS installer against temporary bundles and fake signing/app processes.
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
app="Runner Dashboard.app"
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
