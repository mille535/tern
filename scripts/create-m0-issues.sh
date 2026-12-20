#!/usr/bin/env bash
# Create the M0 milestone, labels and issues on GitHub from docs/issues/m0/*.md.
# Run once, from the repo root, on a fresh repo BEFORE any issue or PR exists,
# so the "#1".."#9" cross-references in the issue bodies line up.
# Requires: gh (authenticated), repo already pushed.
set -euo pipefail

REPO="${REPO:-mille535/tern}"
DIR="docs/issues/m0"

existing=$(gh issue list --repo "$REPO" --state all --limit 1 --json number --jq 'length')
if [[ "$existing" != "0" ]]; then
  echo "Repo already has issues; cross-references (#1..#9) would be wrong. Aborting." >&2
  exit 1
fi

for label in M0 chore ci spike security feature test build question; do
  gh label create "$label" --repo "$REPO" --force >/dev/null
done

gh api "repos/$REPO/milestones" -f title="M0 Foundation" \
  -f description="Repo, CI, Landlock spike, config, Harness, providers, CLI chat, durability tests, image" \
  >/dev/null 2>&1 || true

for file in "$DIR"/*.md; do
  title=$(sed -n '1s/^# //p' "$file")
  labels=$(sed -n '2s/^Labels: //p' "$file" | tr -d ' ')
  body=$(tail -n +3 "$file")
  echo "Creating: $title"
  gh issue create --repo "$REPO" --title "$title" --label "$labels" \
    --milestone "M0 Foundation" --body "$body" >/dev/null
done

echo "Done. Issues:"
gh issue list --repo "$REPO" --milestone "M0 Foundation" --limit 20
