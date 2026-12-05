#!/usr/bin/env bash
# Runs on a macOS or Linux worker. The controller supplies RF_* values through
# SSH stdin, ahead of run_as_root (run-as-root.sh); no GitHub credential or
# generated config is written to disk.
set -euo pipefail

: "${RF_ROOT:?}"
: "${RF_NAME:?}"
: "${RF_ORG_URL:?}"
: "${RF_RUNNER_GROUP:?}"
: "${RF_LABELS:?}"
: "${RF_TOKEN:?}"
: "${RF_ASSET_URL:?}"
: "${RF_ASSET_NAME:?}"
: "${RF_SERVICE_MODE:?}"

case "$RF_ASSET_URL" in
  https://github.com/actions/runner/releases/download/*) ;;
  *) echo "refusing unexpected runner asset URL: $RF_ASSET_URL" >&2; exit 2 ;;
esac

case "$RF_ROOT" in
  "$HOME/gh-runners"/*) ;;
  *) echo "refusing root outside $HOME/gh-runners: $RF_ROOT" >&2; exit 2 ;;
esac

if [ "$RF_SERVICE_MODE" != launchagent ] && [ "$RF_SERVICE_MODE" != systemd ]; then
  echo "unsupported service mode: $RF_SERVICE_MODE" >&2
  exit 2
fi

if [ -f /etc/NIXOS ]; then
  if [ ! -x /bin/bash ] || [ ! -e /run/current-system/sw/share/nix-ld/lib/libicuuc.so ]; then
    echo "NixOS needs runner-fleet-prerequisites.nix imported and rebuilt before apply (see docs/FLEET.md, NixOS)" >&2
    exit 2
  fi
  export LD_LIBRARY_PATH="/run/current-system/sw/share/nix-ld/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

start_service() {
  if [ "$RF_SERVICE_MODE" = systemd ]; then
    run_as_root ./svc.sh start
  else
    ./svc.sh start
  fi
}

# Reject aliases before creating even a parent directory.
case "$RF_ROOT/" in */../*|*/./*|*//*) echo "refusing ambiguous runner path: $RF_ROOT" >&2; exit 2 ;; esac
check_path() {
  local dir="$RF_ROOT"
  while [ "$dir" != "$HOME" ]; do
    [ ! -L "$dir" ] || { echo "refusing symlink in runner path: $dir" >&2; return 1; }
    dir="${dir%/*}"
  done
}
check_path
if [ ! -f "$RF_ROOT/.runner" ] && [ "$RF_SERVICE_MODE" = systemd ]; then
  run_as_root true
fi
mkdir -p "${RF_ROOT%/*}"
claim="${RF_ROOT%/*}/.fleet-installing-${RF_ROOT##*/}"
mkdir "$claim" || { echo "cannot claim install path: $claim" >&2; exit 3; }
archive=
owns_install=false
cleanup() {
  if "$owns_install" && [ ! -e .runner ] && [ ! -L .runner ] && check_path && [ . -ef "$RF_ROOT" ]; then
    rm -rf -- "$RF_ROOT"
  fi
  if [ -n "$archive" ]; then rm -f "$archive"; fi
  rmdir "$claim"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ -f "$RF_ROOT/.runner" ]; then
  if ! tr -d '[:space:]' < "$RF_ROOT/.runner" | grep -F "\"agentName\":\"$RF_NAME\"" >/dev/null; then
    echo "configured runner at exact path does not have expected name $RF_NAME" >&2
    exit 3
  fi
  cd "$RF_ROOT"
  if [ -f /etc/NIXOS ]; then
    if [ ! -f .service ]; then
      run_as_root python3 -c "$RF_NIXOS_SERVICE_HELPER" "$RF_ROOT" "$RF_NAME" "$(id -un)"
    fi
    echo "runner $RF_NAME already configured; controller must reconcile before starting"
    exit 0
  fi
  if [ ! -f .service ]; then
    if [ "$RF_SERVICE_MODE" = systemd ]; then
      run_as_root ./svc.sh install "$(id -un)"
    else
      ./svc.sh install
    fi
  fi
  start_service
  echo "runner $RF_NAME already configured; ensured service is started"
  exit 0
fi

if [ -d "$RF_ROOT" ]; then
  entries="$(find "$RF_ROOT" -mindepth 1 -maxdepth 1 -print -quit)"
  if [ -n "$entries" ]; then
    echo "refusing non-empty unconfigured directory: $RF_ROOT" >&2
    exit 3
  fi
fi

archive="$(mktemp "${TMPDIR:-/tmp}/runner-fleet.XXXXXX")"
echo "downloading $RF_ASSET_NAME"
curl --fail --location --silent --show-error "$RF_ASSET_URL" --output "$archive"
if [ -n "${RF_CHECKSUM:-}" ]; then
  if command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$archive" | awk '{print $1}')"
  elif command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$archive" | awk '{print $1}')"
  else
    echo "cannot verify GitHub SHA-256 digest: shasum/sha256sum not found" >&2
    exit 4
  fi
  if [ "$actual" != "$RF_CHECKSUM" ]; then
    echo "SHA-256 mismatch for $RF_ASSET_NAME" >&2
    exit 4
  fi
  echo "verified GitHub SHA-256 digest"
else
  echo "warning: GitHub release metadata did not publish an asset digest" >&2
fi

check_path
mkdir -p "$RF_ROOT"
cd "$RF_ROOT"
entries="$(find . -mindepth 1 -maxdepth 1 -print -quit)"
if [ -n "$entries" ]; then
  echo "refusing non-empty unconfigured directory: $RF_ROOT" >&2
  exit 3
fi
owns_install=true
tar -xzf "$archive" -C .
if [ "$RF_SERVICE_MODE" = systemd ]; then
  if [ -f /etc/NIXOS ]; then
    : # Dependencies are supplied by the NixOS prerequisite module.
  elif [ -f /etc/arch-release ]; then
    run_as_root pacman -S --needed --noconfirm lttng-ust
  else
    run_as_root ./bin/installdependencies.sh
  fi
fi

./config.sh --unattended \
  --url "$RF_ORG_URL" \
  --token "$RF_TOKEN" \
  --name "$RF_NAME" \
  --runnergroup "$RF_RUNNER_GROUP" \
  --labels "$RF_LABELS"
unset RF_TOKEN
owns_install=false

if [ "$RF_SERVICE_MODE" = systemd ]; then
  if [ -f /etc/NIXOS ]; then
    run_as_root python3 -c "$RF_NIXOS_SERVICE_HELPER" "$RF_ROOT" "$RF_NAME" "$(id -un)"
  else
    run_as_root ./svc.sh install "$(id -un)"
  fi
else
  ./svc.sh install
fi
unset RF_SUDO_PASSWORD
echo "installed $RF_NAME at $RF_ROOT; service is intentionally stopped until trusted-group assignment"
