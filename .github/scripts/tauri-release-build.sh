#!/usr/bin/env bash
set -euo pipefail

# Verify the immutable release tag before and after Tauri builds & signs artifacts.
bash .github/scripts/ensure-release-tag.sh --verify-only
pnpm exec tauri "$@"
bash .github/scripts/ensure-release-tag.sh --verify-only
