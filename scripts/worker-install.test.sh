#!/usr/bin/env bash
# Exercise the worker payload with a disposable home and no native services.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch/home" RF_NAME=runner-02 RF_ORG_URL=https://example.invalid/acme
export RF_RUNNER_GROUP=group RF_LABELS=test RF_TOKEN=fake RF_ASSET_NAME=runner.tar.gz
export RF_ASSET_URL=https://github.com/actions/runner/releases/download/test/runner.tar.gz
export RF_ROOT="$HOME/gh-runners/acme/$RF_NAME" RF_SERVICE_MODE=systemd
export TMPDIR="$scratch/tmp" TRACE="$scratch/trace"
unset RF_SUDO_PASSWORD RF_CHECKSUM
mkdir -p "$scratch/bin" "$TMPDIR"
export PATH="$scratch/bin:$PATH"
export WORKER="$scratch/install"
# Choose the ordinary systemd distribution branch regardless of the test machine.
cat crates/fleet/scripts/{run-as-root,worker-install}.sh |
  sed -e "s|/etc/NIXOS|$scratch/NIXOS|g" -e "s|/etc/arch-release|$scratch/arch-release|g" > "$WORKER"
cat > "$scratch/bin/sudo" <<'FAKE'
#!/bin/sh
case "$1" in
  -n) exit 1 ;;
  -S) read -r pass && [ "$pass" = correct ] || exit 1
      shift 3
      exec "$@" ;;
esac
exit 1
FAKE
cat > "$scratch/bin/curl" <<'FAKE'
#!/bin/sh
echo download >> "$TRACE"
FAKE
cat > "$scratch/bin/tar" <<'FAKE'
#!/bin/sh
cd "$4" || exit 1
mkdir bin
echo partial > extracted
if [ "$FAIL" = replace ]; then
  mv "$RF_ROOT" "$RF_ROOT.moved"
  mkdir "$RF_ROOT"
  echo keep > "$RF_ROOT/sentinel"
  exit 1
fi
[ "$FAIL" != unpack ] || { echo "fake unpack failure" >&2; exit 1; }
printf '%s\n' '#!/bin/sh' '[ "$FAIL" != dependencies ] || { echo "fake dependencies failure" >&2; exit 1; }' > bin/installdependencies.sh
printf '%s\n' '#!/bin/sh' '[ "$FAIL" != register ] || { echo "fake register failure" >&2; exit 1; }' 'echo "{\"agentName\":\"runner-02\"}" > .runner' > config.sh
cat > svc.sh <<'SERVICE'
#!/bin/sh
if [ "$FAIL" = service ]; then
  # Re-enter after registration while the original worker is installing the service.
  if RF_TOKEN=fake FAIL=overlap bash "$WORKER" > "$TRACE.overlap" 2>&1; then exit 2; fi
  echo 'fake service failure' >&2
  exit 1
fi
SERVICE
chmod +x bin/installdependencies.sh config.sh svc.sh
FAKE
chmod +x "$scratch/bin/"*
fails() {
  if bash "$scratch/install" >"$scratch/log" 2>&1; then
    echo "unexpected installation success during $FAIL" >&2
    exit 1
  fi
}
export FAIL=sudo
fails
grep -q 'non-interactive sudo is unavailable' "$scratch/log"
[[ ! -e "$RF_ROOT" && ! -e "$TRACE" ]]
export RF_SUDO_PASSWORD=incorrect
fails
[[ ! -e "$RF_ROOT" && ! -e "$TRACE" ]]
# Inventory permits a sibling runner with this suffix.
mkdir -p "$RF_ROOT.fleet-installing"
echo keep > "$RF_ROOT.fleet-installing/sentinel"
export RF_SUDO_PASSWORD=correct
for FAIL in unpack dependencies register; do
  fails
  grep -q "fake $FAIL failure" "$scratch/log"
  [[ ! -e "$RF_ROOT" ]]
done
export FAIL=replace
fails
[[ $(cat "$RF_ROOT/sentinel") = keep ]]
rm "$RF_ROOT/sentinel"
rmdir "$RF_ROOT"
ln -s "$RF_ROOT.moved" "$RF_ROOT"
fails
grep -q 'refusing symlink' "$scratch/log"
rm "$RF_ROOT"
mkdir -p "$RF_ROOT"
echo keep > "$RF_ROOT/.existing"
fails
grep -q 'refusing non-empty' "$scratch/log"
[[ $(cat "$RF_ROOT/.existing") = keep ]]
rm "$RF_ROOT/.existing"
export FAIL=service
fails
grep -q 'fake service failure' "$scratch/log"
grep -q 'cannot claim install path' "$TRACE.overlap"
[[ -f "$RF_ROOT/.runner" && ! -e "${RF_ROOT%/*}/.fleet-installing-$RF_NAME" && -f "$RF_ROOT.fleet-installing/sentinel" ]]
export FAIL=none
bash "$scratch/install" > "$scratch/log"
grep -q 'already configured' "$scratch/log"
