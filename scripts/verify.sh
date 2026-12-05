#!/bin/sh
# Run the project checks against this checkout. Compare generated IPC types without
# overwriting the files the frontend is about to compile.
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
bindings="$scratch/bindings"
trap 'rm -rf "$scratch"' EXIT

cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
TS_RS_EXPORT_DIR="$bindings" cargo test --workspace
if ! diff -ru src/bindings "$bindings"; then
  echo "Generated bindings differ. Run pnpm bindings and review the changes." >&2
  exit 1
fi
pnpm typecheck
pnpm test
pnpm exec vite build --outDir "$scratch/preview"
case "$(uname -s)" in
  Darwin|Linux) bash scripts/worker-install.test.sh ;;
  MINGW*|MSYS*|CYGWIN*) powershell.exe -NoProfile -File scripts/worker-install.test.ps1 ;;
esac
if [ "$(uname -s)" = Darwin ]; then
  sh scripts/install-app.test.sh
fi
