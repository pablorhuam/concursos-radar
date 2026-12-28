#!/usr/bin/env bash
# Searches the web for edital fields the document did not give, with Kiro CLI headless, one edital per call.
# Never publishes anything: it only writes out/searches/<key>.json files that the pipeline validates as untrusted
# data (src/core/search-fields.ts), after scripts/fetch-search-sources.mjs downloaded the pages the model cited.
#
# Usage: scripts/headless-search-fields.sh <search-targets.json> <out-dir>
#   <search-targets.json>  written by scripts/select-search-targets.mjs ({targets:[{key,url,orgao,titulo,missing}]})
#   <out-dir>              receives searches/<key>.json, search-credits.log and search-failures.log
#
# Auth: KIRO_API_KEY from the environment only. The one trusted tool is web_search (Kiro CLI >= 3.6.2 trusts the
# V3 web search by id); every other tool (including the page fetch tool) stays untrusted, so a hostile page cannot drive tools and
# the cited pages are downloaded afterwards by a deterministic script.
# Model: --model "$KIRO_SEARCH_MODEL" (default: KIRO_EXTRACT_MODEL, then claude-opus-5.5).
# Per edital: ONE call. A kiro-cli failure (outage, timeout, rejected model) gets one retry and, when it still
# fails, writes nothing and spends no search attempt. An answer without usable JSON is not retried: it is recorded
# as a {id, falha} stub so the edital's search budget is spent. At most 5 editais per run.
# The "Credits: N" line Kiro prints on stderr is copied to search-credits.log (never into the data).
# Exit codes: 0 ok (or nothing to do), 2 usage, 3 missing KIRO_API_KEY, 4 kiro-cli missing,
#             10 every edital failed (the pipeline still publishes; a search failure is only a warning).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
targets="${1:-}"
outdir="${2:-}"
if [[ -z "$targets" || -z "$outdir" ]]; then echo "usage: $0 <search-targets.json> <out-dir>" >&2; exit 2; fi
if [[ -z "${KIRO_API_KEY:-}" ]]; then
  echo "KIRO_API_KEY is not set. Provide it as a CI secret in the environment; nothing was run or published." >&2
  exit 3
fi
if ! command -v kiro-cli >/dev/null 2>&1; then
  echo "kiro-cli not found. Install it as documented at https://kiro.dev/docs/cli/headless/ (CI step)." >&2
  exit 4
fi

model="${KIRO_SEARCH_MODEL:-${KIRO_EXTRACT_MODEL:-claude-opus-5.5}}"
backoff="${KIRO_SEARCH_BACKOFF_SECS:-5}"
prompt="$root/prompts/search-fields.md"
mkdir -p "$outdir/searches"
: >"$outdir/search-credits.log"
: >"$outdir/search-failures.log"

work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT

# One block file per valid target (at most 5); the helper prints the key list.
mapfile -t keys < <(node "$root/scripts/select-search-targets.mjs" --render "$targets" "$work/targets")

call_model() {
  local key="$1"
  local run=(kiro-cli chat --v3 --no-interactive --model "$model" --trust-tools=web_search)
  if command -v timeout >/dev/null 2>&1; then run=(timeout "${KIRO_TIMEOUT_SECS:-300}" "${run[@]}"); fi
  local rc
  set +e
  {
    cat "$prompt"
    printf '\n<<<ALVO_NAO_CONFIAVEL\n'
    cat "$work/targets/$key.txt"
    printf '\nFIM_ALVO_NAO_CONFIAVEL>>>\n'
  } | "${run[@]}" >"$work/stdout" 2>"$work/stderr"
  rc=("${PIPESTATUS[@]}")
  set -e
  grep -E 'Credits:' "$work/stderr" | sed "s/^/$key $model /" >>"$outdir/search-credits.log" || true
  return "${rc[1]}"
}

total=0
produced=0
for key in "${keys[@]}"; do
  [[ "$key" =~ ^[a-f0-9]{32}$ ]] || continue
  total=$((total + 1))
  status="rc"
  for attempt in 1 2; do
    if call_model "$key"; then
      if node "$root/scripts/extract-json.mjs" "$key" "$model" "$work/stdout" "$outdir/searches/$key.json" 2>/dev/null; then
        status="ok"
      else
        status="saida_invalida"
      fi
      break
    fi
    if [[ "$attempt" -lt 2 ]]; then sleep "$backoff"; fi
  done
  if [[ "$status" == "ok" ]]; then
    produced=$((produced + 1))
  else
    echo "$key $status" >>"$outdir/search-failures.log"
    if [[ "$status" == "saida_invalida" ]]; then
      printf '{"id":"%s","modelo":"%s","falha":"saida_invalida"}' "$key" "$model" >"$outdir/searches/$key.json"
      produced=$((produced + 1))
    fi
  fi
done

echo "search: $produced of $total editais produced a file (failures in $outdir/search-failures.log)"
if [[ "$total" -gt 0 && "$produced" -eq 0 ]]; then
  echo "kiro-cli failed for every edital; the pipeline keeps publishing without search results." >&2
  exit 10
fi
