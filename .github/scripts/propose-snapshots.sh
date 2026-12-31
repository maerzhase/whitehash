#!/usr/bin/env bash
# Put refreshed snapshots in a pull request, reusing the open one if there is
# one. Never force-pushes and never pushes to main: repository rules forbid both.
set -euo pipefail

snapshots="packages/chain-reader/snapshots"
prefix="automation/evm-snapshots-"

if git diff --quiet -- "$snapshots"; then
  echo "No snapshot changes to propose."
  exit 0
fi

refreshed="$(mktemp -d)"
cp "$snapshots"/*.json "$refreshed/"
git checkout -- "$snapshots"

branch="$(gh pr list --state open --base main --author "app/github-actions" --json headRefName \
  --jq "map(.headRefName | select(startswith(\"$prefix\"))) | first // empty")"
if [[ -n "$branch" ]]; then
  git fetch --depth=1 origin "$branch"
  git checkout -B "$branch" FETCH_HEAD
else
  new_branch="$prefix$GITHUB_RUN_ID"
  git checkout -b "$new_branch"
fi

cp "$refreshed"/*.json "$snapshots/"
cat >.changeset/refresh-evm-snapshots.md <<'MD'
---
"@whitehash/chain-reader": patch
---

Refresh the bundled Ethereum and Base collection snapshots.
MD
git add "$snapshots" .changeset/refresh-evm-snapshots.md
if git diff --cached --quiet; then
  echo "The open pull request is already up to date."
  exit 0
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git commit -m "chore: refresh EVM collection snapshots"
git push origin "HEAD:refs/heads/${branch:-$new_branch}"

if [[ -z "$branch" ]]; then
  gh pr create --base main --head "$new_branch" \
    --title "chore: refresh EVM collection snapshots" \
    --body "Adds collections created since the last scan. The refresh validated the snapshots and ran the chain-reader tests: $RUN_URL

GitHub does not start CI for pull requests opened by a workflow. Close and reopen this one to run it."
fi
