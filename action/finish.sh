#!/usr/bin/env bash
# The e2e-cost action's last step: job summary, pull request comment, budget check, then e2e's own exit code.
set -uo pipefail

report="$OUTPUT_DIR/cost-report.md"
json="$OUTPUT_DIR/cost-report.json"
status="${E2E_EXIT:-1}"

if [ ! -f "$report" ]; then
  echo "::warning::e2e-cost: $report not found. Add costReporter() to the reporters in e2e.config.ts."
  exit "$status"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "$report" >> "$GITHUB_STEP_SUMMARY"; fi

if [ "$COMMENT" = "true" ] && [ -n "${PR_NUMBER:-}" ]; then
  # One comment per pull request and key, updated on each push; matrix jobs pass their own key.
  marker="<!-- e2e-cost${KEY:+:$KEY} -->"
  body="$(printf '%s\n' "$marker"; if [ -n "${KEY:-}" ]; then printf '**%s**\n\n' "$KEY"; fi; cat "$report")"
  comments="repos/$GITHUB_REPOSITORY/issues/$PR_NUMBER/comments"
  id="$(gh api "$comments" --paginate --jq ".[] | select(.body | startswith(\"$marker\")) | .id" | tail -n1)"
  if [ -n "$id" ]; then
    gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -f body="$body" >/dev/null
  else
    gh api "$comments" -f body="$body" >/dev/null
  fi || echo "::warning::e2e-cost: could not comment on the pull request. Give the job pull-requests: write; pull requests from forks get a read-only token."
fi

if [ -n "${BUDGET_USD:-}" ]; then
  # e2e ignores a reporter's verdict on the exit code, so the budget is enforced here.
  if ! node -e '
    const budget = Number(process.argv[2]);
    if (process.argv[2].trim() === "" || !(budget >= 0)) {
      console.log(`::error::e2e-cost: budget-usd must be a number of USD, got "${process.argv[2]}"`);
      process.exit(1);
    }
    const cost = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).run.costUsd;
    if (cost > budget) {
      console.log(`::error::e2e-cost: this run cost $${cost.toFixed(2)}, over the $${budget} budget`);
      process.exit(1);
    }
  ' "$json" "$BUDGET_USD"; then
    [ "$status" = 0 ] && status=1
  fi
fi

exit "$status"
