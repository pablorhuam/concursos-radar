#!/usr/bin/env bash
# Extracts edital fields with Kiro CLI headless, one document per call. Never publishes anything:
# it only writes out/extractions/<key>.json files that the pipeline validates as untrusted data.
#
# Usage: scripts/headless-extract.sh <text-dir> <out-dir>
#   <text-dir>  holds <key>.txt files written by scripts/fetch-edital-text.mjs (key = 32 hex chars)
#   <out-dir>   receives extractions/<key>.json, extract-credits.log and extract-failures.log
#
# Auth: KIRO_API_KEY from the environment only. No tools are trusted (--trust-tools= with an empty list):
# the model only reads the document through stdin, with no web access, so hostile text cannot drive tools.
# Model: --model "$KIRO_EXTRACT_MODEL" (choice documented in docs/COST.md and DESIGN.md). When the primary
# model is rejected or fails, the same document is retried with KIRO_EXTRACT_FALLBACK_MODEL.
# Per document: up to 3 attempts (2 retries) with backoff KIRO_EXTRACT_BACKOFF_SECS (default 5, times attempt).
# The "Credits: N" line Kiro prints on stderr is copied to extract-credits.log (never into the data).
# Exit codes: 0 ok (or nothing to do), 2 usage, 3 missing KIRO_API_KEY, 4 kiro-cli missing,
#             10 every document failed (total failure; the pipeline still publishes the collected editais).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
textdir="${1:-}"
outdir="${2:-}"
if [[ -z "$textdir" || -z "$outdir" ]]; then echo "usage: $0 <text-dir> <out-dir>" >&2; exit 2; fi
if [[ -z "${KIRO_API_KEY:-}" ]]; then
  echo "KIRO_API_KEY is not set. Provide it as a CI secret in the environment; nothing was run or published." >&2
  exit 3
fi
if ! command -v kiro-cli >/dev/null 2>&1; then
  echo "kiro-cli not found. Install it as documented at https://kiro.dev/docs/cli/headless/ (CI step)." >&2
  exit 4
fi

model="${KIRO_EXTRACT_MODEL:-claude-opus-5.5}"
fallback="${KIRO_EXTRACT_FALLBACK_MODEL:-claude-sonnet-5.5}"
backoff="${KIRO_EXTRACT_BACKOFF_SECS:-5}"
prompt="$root/prompts/extract-edital.md"
mkdir -p "$outdir/extractions"
: >"$outdir/extract-credits.log"
: >"$outdir/extract-failures.log"

work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT

# One call. Args: model key. Writes $work/stdout and $work/stderr; returns kiro-cli's exit code.
call_model() {
  local m="$1" key="$2"
  local run=(kiro-cli chat --v3 --no-interactive --model "$m" --trust-tools=)
  if command -v timeout >/dev/null 2>&1; then run=(timeout "${KIRO_TIMEOUT_SECS:-300}" "${run[@]}"); fi
  local rc
  set +e
  {
    cat "$prompt"
    printf '\n<<<DOCUMENTO_NAO_CONFIAVEL\n'
    cat "$textdir/$key.txt"
    printf '\nFIM_DOCUMENTO_NAO_CONFIAVEL>>>\n'
  } | "${run[@]}" >"$work/stdout" 2>"$work/stderr"
  rc=("${PIPESTATUS[@]}")
  set -e
  grep -E 'Credits:' "$work/stderr" | sed "s/^/$key $m /" >>"$outdir/extract-credits.log" || true
  return "${rc[1]}"
}

shopt -s nullglob
files=("$textdir"/*.txt)
total=0
produced=0
primary_dead=0
for f in "${files[@]}"; do
  key="$(basename "$f" .txt)"
  [[ "$key" =~ ^[a-f0-9]{32}$ ]] || continue
  total=$((total + 1))
  status="rc"
  used=""
  for attempt in 1 2 3; do
    chain=("$model")
    if [[ -n "$fallback" && "$fallback" != "$model" ]]; then chain+=("$fallback"); fi
    # A primary model that was rejected earlier in this run is skipped for the remaining documents.
    if [[ "$primary_dead" -eq 1 && "${#chain[@]}" -gt 1 ]]; then chain=("$fallback"); fi
    status="rc"
    for m in "${chain[@]}"; do
      if call_model "$m" "$key"; then
        used="$m"
        if node "$root/scripts/extract-json.mjs" "$key" "$m" "$work/stdout" "$outdir/extractions/$key.json" 2>/dev/null; then
          status="ok"
        else
          status="saida_invalida"
        fi
        break
      fi
      if [[ "$m" == "$model" && "${#chain[@]}" -gt 1 ]] && grep -qi 'model' "$work/stderr"; then primary_dead=1; fi
    done
    [[ "$status" == "ok" ]] && break
    if [[ "$attempt" -lt 3 ]]; then sleep $((backoff * attempt)); fi
  done
  if [[ "$status" == "ok" ]]; then
    produced=$((produced + 1))
  else
    echo "$key $status" >>"$outdir/extract-failures.log"
    # The model answered but never with usable JSON: record it, so the edital's retry budget is spent.
    # A kiro-cli failure (outage, timeout, rejected model) writes nothing and burns no attempt.
    if [[ "$status" == "saida_invalida" ]]; then
      printf '{"id":"%s","modelo":"%s","falha":"saida_invalida"}' "$key" "${used:-$model}" >"$outdir/extractions/$key.json"
      produced=$((produced + 1))
    fi
  fi
done

echo "extraction: $produced of $total documents produced a file (failures in $outdir/extract-failures.log)"
if [[ "$total" -gt 0 && "$produced" -eq 0 ]]; then
  echo "kiro-cli failed for every document; the pipeline keeps publishing without extraction." >&2
  exit 10
fi
