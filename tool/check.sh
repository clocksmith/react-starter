#!/usr/bin/env bash
# The gate, as one command.
#
#   bash tool/check.sh           full gate (npm run check)
#   bash tool/check.sh --quick   while working (npm run check:quick): formatting, type checks,
#                                boundaries and tests; no consumer packing, no production build
#                                and no browser
#
# Each step prints one line as it starts. The run stops at the first step that fails, and the
# last line of the output names that step and the command that reruns it alone.
#
# Formatting covers only what the starter owns; the list is .prettierignore.
set -uo pipefail
cd "$(dirname "$0")/.."

mode=full
case "${1:-}" in
  '') ;;
  --quick) mode=quick ;;
  *)
    echo "Usage: bash tool/check.sh [--quick]" >&2
    exit 2
    ;;
esac

# name | command, in the order they run.
quick_steps=(
  'format|npx prettier --check .'
  'build types|npx tsc -b'
  'test types|npx tsc -p tsconfig.tests.json'
  'boundaries|node tool/check_boundaries.mjs'
  'tests|npx vitest run'
)
full_only_steps=(
  'consumer|node tool/verify_consumer.mjs'
  'example build|npm run build --workspace example'
  'smoke self-test|node tool/test/smoke_selftest.mjs'
  'browser smoke|node tool/smoke_browser.mjs'
)

steps=("${quick_steps[@]}")
if [ "$mode" = full ]; then steps+=("${full_only_steps[@]}"); fi
total=${#steps[@]}

if [ ! -d node_modules ]; then
  echo "==> [0/$total] install: npm ci --no-audit --no-fund"
  if ! npm ci --no-audit --no-fund; then
    echo "CHECK FAILED at step 0/$total \"install\". Rerun it alone with: npm ci --no-audit --no-fund"
    exit 1
  fi
fi

log=$(mktemp)
trap 'rm -f "$log"' EXIT
skipped=()
started=$SECONDS
index=0
for step in "${steps[@]}"; do
  index=$((index + 1))
  name=${step%%|*}
  command=${step#*|}
  echo "==> [$index/$total] $name: $command"
  step_started=$SECONDS
  # The step's output is shown as it arrives and also kept, so a skipped browser can be reported.
  bash -c "$command" 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}
  if [ "$status" -ne 0 ]; then
    hint=''
    if [ "$name" = format ]; then hint=' Fix formatting with: npm run format'; fi
    echo "CHECK FAILED at step $index/$total \"$name\" (exit $status); the steps after it did not run. Rerun it alone with: $command$hint"
    exit 1
  fi
  if grep -q '^SKIPPED:' "$log"; then skipped+=("$name"); fi
  echo "    ok: $name ($((SECONDS - step_started))s)"
done

label="All $total checks passed"
if [ "$mode" = quick ]; then
  label="Quick check passed ($total steps; the consumer, production build and browser steps run only in npm run check)"
fi
if [ ${#skipped[@]} -gt 0 ]; then
  joined=$(printf '%s, ' "${skipped[@]}")
  echo "$label in $((SECONDS - started))s, but these steps were SKIPPED because no browser was found: ${joined%, }."
else
  echo "$label in $((SECONDS - started))s."
fi
