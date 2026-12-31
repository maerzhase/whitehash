#!/usr/bin/env bash
# Keep one GitHub issue per alert: open it on failure, comment only when the
# failure changes, and close it on recovery.
#
#   alert-issue.sh open <title> <body-file> <key>
#   alert-issue.sh resolve <title>
#
# The key identifies the failure, so a repeat of the same one stays silent.
# Needs GH_TOKEN with issues:write. ASSIGNEE is optional.
set -euo pipefail

action="$1"
title="$2"

# Only this bot's own issues count: anyone can open one with the same title.
issue="$(gh issue list --state open --author "app/github-actions" --limit 100 \
  --json number,title,body | jq -c --arg title "$title" 'map(select(.title == $title)) | first // empty')"
number="$(jq -r '.number // empty' <<<"$issue")"

case "$action" in
  open)
    marker="<!-- alert-key: $(printf '%s' "$4" | git hash-object --stdin) -->"
    body="$(mktemp)"
    { cat "$3"; printf '\n%s\n' "$marker"; } >"$body"
    if [[ -z "$number" ]]; then
      gh issue create --title "$title" --body-file "$body" ${ASSIGNEE:+--assignee "$ASSIGNEE"}
    else
      gh issue edit "$number" --body-file "$body"
      if ! jq -e --arg marker "$marker" '.body | contains($marker)' <<<"$issue" >/dev/null; then
        gh issue comment "$number" --body-file "$body"
      fi
    fi
    ;;
  resolve)
    if [[ -n "$number" ]]; then
      gh issue close "$number" --comment "Resolved: the latest run passed. ${RUN_URL:-}"
    fi
    ;;
  *)
    echo "Unknown action: $action" >&2
    exit 2
    ;;
esac
