#!/usr/bin/env bash
# Verifies each ADR in docs/adr follows NNNN-title.md and contains the required MADR sections.
set -euo pipefail
fail=0
for f in docs/adr/[0-9]*.md; do
  [[ "$(basename "$f")" =~ ^[0-9]{4}-[a-z0-9-]+\.md$ ]] || { echo "Bad filename: $f"; fail=1; }
  for s in "## Context" "## Decision" "## Consequences" "## Alternatives"; do
    grep -q "^$s" "$f" || { echo "$f missing section: $s"; fail=1; }
  done
done
exit $fail
