#!/usr/bin/env bash
# Runs Kiro CLI headless to collect or classify. Never publishes anything: it only writes the
# raw stdout to the output file. The pipeline validates that file as untrusted data.
#
# Usage:
#   scripts/headless-collect.sh collect  <output-file>
#   scripts/headless-collect.sh classify <output-file> <cargos-json-file>
#
# Auth: KIRO_API_KEY from the environment only. Flags follow https://kiro.dev/docs/cli/headless/.
# The prompt is piped through stdin (documented: stdin is the instruction when no positional
# argument is given). Only the web_search tool is trusted.
# Exit codes: 0 ok, 2 usage, 3 missing KIRO_API_KEY, 4 kiro-cli not installed, 10 kiro-cli failed.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mode="${1:-}"
out="${2:-}"
data=""

case "$mode" in
  collect) prompt="$root/prompts/collect-editais.md" ;;
  classify)
    prompt="$root/prompts/classify-cargos.md"
    data="${3:-}"
    if [[ -z "$data" || ! -f "$data" ]]; then echo "usage: $0 classify <output-file> <cargos-json-file>" >&2; exit 2; fi
    ;;
  *) echo "usage: $0 collect|classify <output-file> [cargos-json-file]" >&2; exit 2 ;;
esac
if [[ -z "$out" ]]; then echo "missing <output-file>" >&2; exit 2; fi

if [[ -z "${KIRO_API_KEY:-}" ]]; then
  echo "KIRO_API_KEY is not set. Provide it as a CI secret in the environment; nothing was run or published." >&2
  exit 3
fi
if ! command -v kiro-cli >/dev/null 2>&1; then
  echo "kiro-cli not found. Install it as documented at https://kiro.dev/docs/cli/headless/ (CI step)." >&2
  exit 4
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

run=(kiro-cli chat --v3 --no-interactive --trust-tools=web_search)
if command -v timeout >/dev/null 2>&1; then run=(timeout "${KIRO_TIMEOUT_SECS:-900}" "${run[@]}"); fi

set +e
{
  cat "$prompt"
  if [[ "$mode" == "classify" ]]; then cat "$data"; fi
} | "${run[@]}" >"$tmp"
rc=("${PIPESTATUS[@]}")
set -e
if [[ "${rc[1]}" -ne 0 ]]; then
  echo "kiro-cli failed (exit ${rc[1]}); no output file written." >&2
  exit 10
fi
mv "$tmp" "$out"
trap - EXIT
