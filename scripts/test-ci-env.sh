#!/usr/bin/env bash
# Runs the shell-script tests the way a GitHub runner sees them: CI vars set, C.UTF-8 locale, stdin closed,
# and no node in the system dirs (on runners node lives in the tool cache, never in /usr/bin).
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
sys="$(mktemp -d)"
trap 'rm -r "$sys"' EXIT
for f in /usr/bin/*; do
  case "$(basename "$f")" in node|nodejs|npm|npx) ;; *) ln -s "$f" "$sys/$(basename "$f")" ;; esac
done
cd "$root"
CI=true GITHUB_ACTIONS=true LANG=C.UTF-8 LC_ALL=C.UTF-8 TEST_SYSTEM_PATH="$sys" \
  npx vitest run test/unit/headless-extract.test.ts test/integration/extraction.test.ts test/integration/headless.test.ts </dev/null
