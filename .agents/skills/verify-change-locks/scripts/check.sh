#!/bin/sh
# Runs TLC (tla2tools 1.7.4) on ChangeLocksMC.tla, checking each invariant in
# ChangeLocksMC.cfg individually so known findings never mask regressions in
# invariants that currently hold.
#
# Usage:
#   sh .agents/skills/verify-change-locks/scripts/check.sh [InvariantName ...]
#
# Env overrides:
#   TLA2TOOLS_JAR  Path to tla2tools.jar (relative or absolute; defaults to pinned 1.7.4)
#   JAVA_HOME      Java installation directory
#   TMPDIR         Scratch directory for TLC state files (use an external scratch volume if configured)
set -eu

ORIG_PWD="$(pwd)"
SKILL_DIR="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
MODEL_DIR="$SKILL_DIR/model"
TLA_VERSION="1.7.4"
TLA_URL="https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar"

find_java() {
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ] && "$JAVA_HOME/bin/java" -version >/dev/null 2>&1; then
    printf '%s\n' "$JAVA_HOME/bin/java"
    return 0
  fi
  if command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1; then
    command -v java
    return 0
  fi
  for candidate in \
    "$HOME/.local/share/mise/installs/java/"*/bin/java \
    /opt/homebrew/opt/openjdk*/bin/java \
    /usr/local/opt/openjdk*/bin/java; do
    if [ -x "$candidate" ] && "$candidate" -version >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  echo "error: no working Java runtime found. Install OpenJDK (or set JAVA_HOME)." >&2
  return 1
}

find_tla_jar() {
  if [ -n "${TLA2TOOLS_JAR:-}" ]; then
    if [ ! -f "$TLA2TOOLS_JAR" ]; then
      echo "error: TLA2TOOLS_JAR not found: $TLA2TOOLS_JAR" >&2
      return 1
    fi
    case "$TLA2TOOLS_JAR" in
      /*) printf '%s\n' "$TLA2TOOLS_JAR" ;;
      *) printf '%s/%s\n' "$ORIG_PWD" "$TLA2TOOLS_JAR" ;;
    esac
    return 0
  fi
  for candidate in \
    "$HOME/.local/share/mise/installs/http-tla2tools/${TLA_VERSION}/tla2tools.jar" \
    "$HOME/.cache/tla/tla2tools-${TLA_VERSION}.jar"; do
    if [ -f "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  cache_dir="$HOME/.cache/tla"
  cache_jar="$cache_dir/tla2tools-${TLA_VERSION}.jar"
  mkdir -p "$cache_dir"
  echo "Downloading tla2tools ${TLA_VERSION} to ${cache_jar}..." >&2
  curl -fsSL "$TLA_URL" -o "$cache_jar.tmp"
  mv "$cache_jar.tmp" "$cache_jar"
  printf '%s\n' "$cache_jar"
}

JAVA="$(find_java)"
JAR="$(find_tla_jar)"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

# Extract the base config (everything before INVARIANTS) and the invariant list.
BASE_CFG="$TMP_DIR/base.cfg"
awk '/^INVARIANTS[[:space:]]*$/ { exit } { print }' "$MODEL_DIR/ChangeLocksMC.cfg" >"$BASE_CFG"

if [ "$#" -gt 0 ]; then
  INVARIANTS="$*"
else
  INVARIANTS="$(awk '
    /^INVARIANTS[[:space:]]*$/ { in_inv = 1; next }
    /^[A-Z_]+[[:space:]]*$/ { in_inv = 0 }
    in_inv && $1 != "" { print $1 }
  ' "$MODEL_DIR/ChangeLocksMC.cfg")"
fi

echo "Model: $MODEL_DIR/ChangeLocksMC.tla (tla2tools $TLA_VERSION)"
failures=0

run_check() {
  label="$1"
  cfg="$2"
  shift 2
  out="$TMP_DIR/${label}.out"
  meta="$TMP_DIR/meta_${label}"
  mkdir -p "$meta"
  if (cd "$MODEL_DIR" && "$JAVA" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
      -workers 1 -cleanup -metadir "$meta" "$@" -config "$cfg" ChangeLocksMC.tla >"$out" 2>&1); then
    states="$(sed -nE 's/.* ([0-9,]+) distinct states found.*/\1/p' "$out" | tail -n 1)"
    printf '  PASS  %-34s (%s distinct states)\n' "$label" "${states:-?}"
  else
    failures=$((failures + 1))
    steps="$(grep -cE '^State [0-9]+:' "$out" || true)"
    if [ "$steps" -gt 0 ]; then
      printf '  FAIL  %-34s (%s-state counterexample)\n' "$label" "$steps"
      awk '/^State [0-9]+:/ { print "        " $0 }' "$out"
    else
      printf '  FAIL  %-34s (TLC/Java error, no counterexample trace)\n' "$label"
      sed 's/^/        /' "$out"
    fi
  fi
}

# Deadlock check (no invariants, deadlock enabled).
run_check "NoDeadlock" "$BASE_CFG"

# Check each invariant individually with deadlock disabled so every failure reports cleanly.
for inv in $INVARIANTS; do
  inv_cfg="$TMP_DIR/${inv}.cfg"
  cp "$BASE_CFG" "$inv_cfg"
  printf '\nINVARIANTS\n    %s\n' "$inv" >>"$inv_cfg"
  run_check "$inv" "$inv_cfg" -deadlock
done

if [ "$failures" -gt 0 ]; then
  echo ""
  echo "$failures check(s) failed. Use /statechart on model/ChangeLocksMC.tla with model/ChangeLocks.view.mjs for plain-English counterexamples."
  exit 1
fi

echo ""
echo "All checks passed."
