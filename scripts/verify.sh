#!/bin/sh
# Run the project checks against this checkout. Compare generated IPC types without
# overwriting the files the frontend is about to compile.
set -eu
cd "$(dirname "$0")/.."
bindings=$(mktemp -d)
trap 'rm -rf "$bindings"' EXIT

cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
TS_RS_EXPORT_DIR="$bindings" cargo test --workspace
if ! diff -ru src/bindings "$bindings"; then
  echo "Generated bindings differ. Run pnpm bindings and review the changes." >&2
  exit 1
fi
pnpm typecheck
pnpm test
if [ "$(uname -s)" = Darwin ]; then
  sh scripts/install-app.test.sh
fi
