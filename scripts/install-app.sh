#!/bin/sh
# Builds Runner Dashboard and installs it as /Applications/Runner Dashboard.app.
#
#   sh scripts/install-app.sh
#
# Env overrides: INSTALL_DIR (default /Applications), SKIP_BUILD=1 to install
# the last build without rebuilding.
#
# The app is built with its Git commit (RUNNER_DASHBOARD_COMMIT, "-dirty" when tracked
# files had uncommitted changes) and its public GitHub URL (RUNNER_DASHBOARD_REPO), taken
# from origin unless set. Its Update button compares that commit with main. A build whose
# origin isn't a plain GitHub repository gets no URL, so it shows no Update button.
# RELAUNCH=1 opens the app after installing it.
#
# The new copy is staged next to the destination, then swapped in with two
# renames, so a failed build or copy leaves the installed app untouched.
# Pasted GitHub tokens and settings live in the Keychain and
# ~/Library/Application Support, not in the app, so they survive reinstalls.
set -eu

APP="Runner Dashboard.app"
ROOT="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# A relative INSTALL_DIR is relative to the checkout.
DEST_DIR="${INSTALL_DIR:-/Applications}"
case "$DEST_DIR" in
  /*) ;;
  *) DEST_DIR="$ROOT/$DEST_DIR" ;;
esac
BUILT="target/release/bundle/macos/$APP"

if [ ! -w "$DEST_DIR" ]; then
  echo "error: $DEST_DIR isn't writable by $(id -un)" >&2
  exit 1
fi

# One fleet change or app update at a time for this macOS user account, whether started from
# Terminal or from the app. The in-app updater passes its held change.lock on stdin (fd 0);
# verify that stdin really is change.lock and holds the lock before reusing it, otherwise lock
# fd 8 here. Cross-account installs into the same folder are serialized by fd 9 below.
change_lock="${CHANGE_LOCK:-$HOME/Library/Application Support/dev.runnerdashboard.app/change.lock}"
case "$change_lock" in
  /*) ;;
  *) change_lock="$ROOT/$change_lock" ;;
esac
mkdir -p "$(dirname "$change_lock")"
[ -e "$change_lock" ] || : >"$change_lock"
if perl -e '
  use Fcntl qw(:flock);
  my ($p) = @ARGV;
  my @s0 = stat(STDIN);
  my @sf = stat($p);
  exit 2 unless @s0 && @sf && $s0[0] == $sf[0] && $s0[1] == $sf[1];
  flock(STDIN, LOCK_EX | LOCK_NB) or exit 75;
' "$change_lock"; then
  :
else
  rc=$?
  if [ "$rc" -eq 75 ]; then
    echo "error: another fleet change or install of Runner Dashboard is running. Try again after it finishes." >&2
    exit 1
  fi
  if [ "$rc" -ne 2 ]; then
    exit "$rc"
  fi
  exec 8<"$change_lock"
  if ! perl -e 'use Fcntl qw(:flock); open(my $fh, "<&=", 8) or die "fd 8: $!\n"; flock($fh, LOCK_EX | LOCK_NB) or exit 75'; then
    echo "error: another fleet change or install of Runner Dashboard is running. Try again after it finishes." >&2
    exit 1
  fi
fi

# One install at a time into a folder (including across user accounts), so two installs
# never stage or swap the same bundle. Perl locks this shell's fd 9, so the lock lasts
# until this shell exits and needs no other process to stay alive. (macOS 13 and 14's
# lockf can't lock a descriptor.) Read-only, so a lock file another account made still works.
lock="$DEST_DIR/.$APP.install-lock"
[ -e "$lock" ] || : >"$lock"
exec 9<"$lock"
if ! perl -e 'use Fcntl qw(:flock); open(my $fh, "<&=", 9) or die "fd 9: $!\n"; flock($fh, LOCK_EX | LOCK_NB) or exit 75'; then
  echo "error: another install of Runner Dashboard into $DEST_DIR is running. Try again after it finishes." >&2
  exit 1
fi

# Only a plain github.com repository, as its public HTTPS URL. Anything else (another host,
# a port, credentials, an SSH alias) gets no URL rather than a wrong or secret one.
github_url() {
  printf '%s\n' "$1" | sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$#https://github.com/\2#p'
}

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  pnpm install --frozen-lockfile
  commit=$(git rev-parse HEAD)
  git diff --quiet HEAD || commit="$commit-dirty"
  repo="$(github_url "${RUNNER_DASHBOARD_REPO:-$(git remote get-url origin 2>/dev/null || true)}")"
  # The build reads it from the environment, so a rejected value must not stay there.
  unset RUNNER_DASHBOARD_REPO
  if [ -n "$repo" ]; then
    RUNNER_DASHBOARD_COMMIT=$commit RUNNER_DASHBOARD_REPO=$repo pnpm tauri build
  else
    echo "warning: the repository URL isn't a plain github.com repository, so this build has no Update button." >&2
    RUNNER_DASHBOARD_COMMIT=$commit pnpm tauri build
  fi
fi
[ -d "$BUILT" ] || { echo "error: $BUILT wasn't built" >&2; exit 1; }
codesign --verify --deep --strict "$BUILT"

staged="$DEST_DIR/.$APP.installing"
old="$DEST_DIR/.$APP.previous"
rm -rf "$staged" "$old"
ditto "$BUILT" "$staged"
codesign --verify --deep --strict "$staged"

# The new copy is in place beside the old one. Quit the running copy only now, so a
# failed copy leaves it open, and the swap doesn't pull files out from under it.
if osascript -e 'application id "dev.runnerdashboard.app" is running' 2>/dev/null | grep -q true; then
  echo "Quitting Runner Dashboard…"
  osascript -e 'tell application id "dev.runnerdashboard.app" to quit' || true
  i=0
  while osascript -e 'application id "dev.runnerdashboard.app" is running' 2>/dev/null | grep -q true; do
    i=$((i + 1))
    [ $i -gt 20 ] && { echo "error: Runner Dashboard didn't quit. If a fleet change is running, wait for it to finish, then install again." >&2; exit 1; }
    sleep 0.5
  done
fi
if [ -d "$DEST_DIR/$APP" ]; then
  mv "$DEST_DIR/$APP" "$old"
fi
if ! mv "$staged" "$DEST_DIR/$APP"; then
  echo "error: couldn't move the new copy into place. Putting the old one back." >&2
  [ -d "$old" ] && mv "$old" "$DEST_DIR/$APP"
  [ "${RELAUNCH:-0}" = 1 ] && open "$DEST_DIR/$APP"
  exit 1
fi
# The new copy is in place, so a leftover backup is only a warning.
rm -rf "$old" || echo "warning: couldn't remove $old. Delete it before the next install." >&2

version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$DEST_DIR/$APP/Contents/Info.plist")
echo "Installed Runner Dashboard $version${commit:+ ($commit)} at $DEST_DIR/$APP"
if [ "${RELAUNCH:-0}" = 1 ]; then
  open "$DEST_DIR/$APP"
fi
echo "Note: it's ad-hoc signed (no Developer ID), so after an update macOS may ask once to let it read the GitHub tokens you pasted into Settings."
