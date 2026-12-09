# e2e-cost

**See where your AI test budget leaks, and what fixing each leak would save.**

A reporter for [e2e](https://e2e.com), the agentic end-to-end test runner. It reads the per-step model usage and replay-cache data e2e already records, keeps a history across runs, and ranks concrete fixes by monthly savings.

<sub>Terminal summary for the five-run scenario in `test/fixtures.mjs`. Full report: [examples/sample-cost-report.md](examples/sample-cost-report.md).</sub>

```text
 Test Files  5 passed (5)
      Tests  5 passed (5)

Cost report  .e2e/cost-report.md
    AI cost  $1.03 this run · ~$931/month at 30/day
 Act replay  20% replayed (1/5 agent.act steps)
   Top leak  agent.act("import contacts.csv and map every column") can never replay… (save ~$558/mo) tests/import.e2e.ts:6
```

e2e's replay cache makes a passing `agent.act` free on later runs. When a step keeps missing the cache, it costs money on every run, and nothing tells you which step, why, or what to change. `e2e-cost` does.

## Install

```bash
npm install -D e2e-cost
```

```ts
// e2e.config.ts
import { defineConfig } from 'e2e';
import { costReporter } from 'e2e-cost';

export default defineConfig({
  // ...targets, agents
  reporters: ['list', costReporter({ runsPerDay: 30 })],
});
```

Each run then writes `.e2e/cost-report.md`, `.e2e/cost-report.json`, and appends to `.e2e/cost-history.jsonl`.

## What it finds

Every rule maps to a cache outcome or cost signal e2e records, and its fix follows e2e's own docs.

| Rule | Trigger | Suggested fix |
| --- | --- | --- |
| `act-churn` | An `agent.act` misses or hands off on ≥50% of runs, mostly `target-not-found`, `target-ambiguous` or `end-mismatch` (needs 3+ runs) | Label controls, use `unique()`, or pin the stable part with locators |
| `act-truncated` | Recording truncated (50+ actions, long text, undescribed control): it never replays | Split the goal |
| `act-gap` | Replay stops at a gap (value read off screen, date-derived, mutating tool) | Pass the value via `params`, or split at the gap |
| `act-no-change` | Step changes nothing visible, so it's never saved | Fold into the next goal, or use locators |
| `act-unconfirmed` | No verification follows the step, so it's never saved | End with a locator assertion or `waitFor` |
| `act-wrong-context` | Step starts on a different route than recorded | Open the same screen first |
| `act-ci-no-recording` | Runs live in CI because no recording is committed | Commit `.e2e/cache/`, add `--strict-cache` |
| `judgment-live` | One `agent.assert`/`waitFor`/`extract` is ≥10% of the run's cost (these never cache) | Use `expect(locator)` for exact checks |
| `route-cheaper` | A step that passes reliably pays ≥$0.05 per model call | Pin it to a cheaper agent or judge model |
| `dense-screen` | ≥48 KiB of screen snapshot per action (date grids, big tables) | Drive the widget with a locator or tool |
| `retry-spend` | ≥15% of the run's cost went to retries, which run live | Fix flakes, lower retries |
| `unpriced` | A model e2e has no price for | Pass `pricing` |

Every finding names the file and line, what the step costs per month, and, where the fix removes the model calls, what it saves.

## Options

```ts
costReporter({
  runsPerDay: 30,          // for the monthly projection (default 1)
  pricing: {               // USD per million tokens; overrides e2e's estimate
    'anthropic/claude-opus-5': { input: 15, output: 75, cachedInput: 1.5 },
  },
  budgetUsd: 2,            // adds an "Over budget" row when a run costs more
  history: '.e2e/cost-history.jsonl', // or false
  maxRuns: 50,             // runs of history kept
  markdown: '.e2e/cost-report.md',    // or false
  json: '.e2e/cost-report.json',      // or false
  // Rule thresholds: minRuns, churnRate, expensiveCallUsd, denseObservationBytes, judgmentShare
});
```

Models served locally (`endpoint: 'local'`) count as free.

## CLI

Analyze reports after the fact, for example reports downloaded from several CI runs. The newest is the current run and the rest are its history:

```bash
npx e2e-cost analyze run-*/report.json --runs-per-day 30
npx e2e-cost analyze .e2e/report.json --budget 2 --format summary   # exits 1 over budget
npx e2e-cost analyze --history cost-history.jsonl --save --format json
```

### In CI

CI machines start empty, so persist the history between runs. With GitHub Actions:

```yaml
- uses: actions/cache@v4
  with:
    path: .e2e/cost-history.jsonl
    key: e2e-cost-${{ github.run_id }}
    restore-keys: e2e-cost-
- run: npx e2e run
- run: cat .e2e/cost-report.md >> "$GITHUB_STEP_SUMMARY"
```

## How it works

e2e's `report.json` (schema `report-1`) records, for each agent step, the model's token counts and estimated cost, the number of model calls and the screen snapshot sizes, and the replay cache's verdict: whether it replayed, why it missed, and whether it saved a recording. `e2e-cost` flattens those into one record per step per attempt. It keys each step by test, agent and instruction (not line number, so edits elsewhere in the file don't reset its history) and aggregates over the history.

It uses only e2e's public reporter interface and report schema. It doesn't patch e2e.

## Develop

```bash
npm install
npm test        # builds, then runs node:test
```

Test fixtures start from a report written by a real e2e run. Agent-step data is added on top, and every fixture is validated against e2e's own `report-v1` schema. `test/fixtures/real-agent-report.json` comes from a real run with a live `agent.act` whose replay broke. `examples/smoke` reproduces that run with a scripted mock model, so it needs no API key.

Requires Node `^22.22.3 || >=24.8.0` (the same as e2e) and `e2e >=0.26`.

## License

Apache-2.0
