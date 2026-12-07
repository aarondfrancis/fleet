#!/usr/bin/env bash
set -euo pipefail

missing_variables=()
for variable_name in APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  if [[ -z "${!variable_name:-}" ]]; then
    missing_variables+=("$variable_name")
  fi
done

if ((${#missing_variables[@]} > 0)); then
  printf '::error::Apple notarization preflight is missing required secret(s): %s\n' \
    "${missing_variables[*]}" >&2
  exit 1
fi

notary_output="$(mktemp)"
trap 'rm -f "$notary_output"' EXIT

set +e
xcrun notarytool history \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" \
  --output-format json \
  --no-progress >"$notary_output" 2>&1
notary_status=$?
set -e

if ((notary_status == 0)); then
  echo "Apple notarization preflight passed."
  exit 0
fi

if grep -Eqi 'required agreement|agreement.*(missing|expired|not.*signed)' "$notary_output"; then
  echo "::error::Apple notarization is blocked by a missing or expired developer agreement. Accept the agreement for APPLE_TEAM_ID in Apple's developer portal before dispatching another release." >&2
else
  echo "::error::Apple notarization preflight failed. Verify APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, and Apple notarization service availability before dispatching another release." >&2
fi

tail -n 40 "$notary_output" >&2
exit "$notary_status"
