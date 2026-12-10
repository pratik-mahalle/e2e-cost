# e2e-cost

[![npm](https://img.shields.io/npm/v/e2e-cost)](https://www.npmjs.com/package/e2e-cost)
[![CI](https://github.com/pratik-mahalle/e2e-cost/actions/workflows/ci.yml/badge.svg)](https://github.com/pratik-mahalle/e2e-cost/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**See where your AI test budget leaks, and what fixing each leak would save.**

A reporter for [e2e](https://e2e.com), the agentic end-to-end test runner. It reads the per-step model usage and replay-cache data e2e already records, keeps a history across runs, and ranks concrete fixes by monthly savings.

![Bar chart of monthly AI cost per agent step. import contacts.csv: $558, all of it saved by the fix. pay with the test card: $223, $179 saved. invoice preview assert: $72. cheapest departure: $18. close banner: $3.60, all saved. $741 of the projected $931 a month is fixable.](https://raw.githubusercontent.com/pratik-mahalle/e2e-cost/main/docs/cost-by-step.svg)

<details>
<summary>The numbers behind the chart</summary>

From the five-run scenario in `test/fixtures.mjs`, projected at 30 runs a day. Full report: [examples/sample-cost-report.md](examples/sample-cost-report.md).

| Step | Costs / month | Fix saves / month | Finding |
| --- | ---: | ---: | --- |
| `agent.act` import contacts.csv and map every column | $558 | $558 | `act-truncated`: split the goal |
| `agent.act` pay with the test card 4242 4242 4242 4242 | $223 | $179 | `act-churn`: label the control replay can't find |
| `agent.assert` the invoice preview shows a prorated amount | $72 | not estimated | `route-cheaper`: pin it to a cheaper model |
| `agent.act` pick the cheapest departure next Tuesday | $18 | not estimated | `dense-screen`, `act-gap` |
| `agent.act` close any banner on the page | $3.60 | $3.60 | `act-no-change`: fold it into the next goal |

</details>

## Why

e2e's replay cache makes a passing `agent.act` free on later runs. When a step keeps missing the cache, it calls the model on every run, and nothing tells you which step, why, or what to change. `e2e-cost` does, and it puts a monthly dollar figure on each answer so you fix the expensive ones first.

## Quick start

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

Run your tests as usual with `npx e2e run`. Each run prints a summary, writes `.e2e/cost-report.md` and `.e2e/cost-report.json`, and appends to `.e2e/cost-history.jsonl`:

```text
 Test Files  5 passed (5)
      Tests  5 passed (5)

Cost report  .e2e/cost-report.md
    AI cost  $1.03 this run · ~$931/month at 30/day
 Act replay  20% replayed (1/5 agent.act steps)
   Top leak  agent.act("import contacts.csv and map every column") can never replay… (save ~$558/mo) tests/import.e2e.ts:6
```

Patterns such as cache churn need history, so the report gets sharper from the third run on, and says so until then. From the second run on, a **Cost change** section compares the run with the average of the earlier ones, step by step: new steps, removed steps, and steps that cost more or less than usual.

## What it finds

Every rule maps to a cache outcome or cost signal e2e records, and its fix follows e2e's own docs.

| Rule | Trigger | Suggested fix |
| --- | --- | --- |
| `act-churn` | An `agent.act` misses or hands off on ≥50% of runs, mostly `target-not-found`, `target-ambiguous` or `end-mismatch` (needs 3+ runs) | Label controls, use `unique()`, or pin the stable part with locators |
| `act-dynamic-instruction` | An `agent.act` instruction changes every run (a timestamp or ID in the text), so no recording ever matches (needs 3+ runs) | Move the value into a `{placeholder}` param wrapped in `unique()` |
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
| `unpriced` | A step has no cost from e2e and no `pricing` entry | Pass `pricing` |

Every finding names the file and line and what the step costs per month. Where the fix removes the model calls, it also says what the fix saves.

## Options

```ts
costReporter({
  runsPerDay: 30,          // for the monthly projection (default 1)
  pricing: {               // USD per million tokens; wins over e2e's estimate
    'claude-sonnet-5-5': { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  },
  budgetUsd: 2,            // adds an "Over budget" row; to fail CI, use the action's budget-usd or --budget
  history: '.e2e/cost-history.jsonl', // or false
  maxRuns: 50,             // runs of history kept
  markdown: '.e2e/cost-report.md',    // or false
  json: '.e2e/cost-report.json',      // or false
  // Rule thresholds: minRuns, churnRate, expensiveCallUsd, denseObservationBytes, judgmentShare
});
```

### How each step is priced

1. A `pricing` entry for its model, keyed by the model ID (`claude-sonnet-5-5`) or by `provider/model` as e2e records it (`anthropic.messages/claude-sonnet-5-5`). `cachedInput` prices prompt-cache reads and `cacheWrite` prices prompt-cache writes; both default to `input`. Anthropic bills cache writes at 1.25× input (2× for a 1-hour cache), so set `cacheWrite` for Claude models or their cost comes out low.
2. Otherwise, the cost estimate e2e wrote into `report.json`.
3. Otherwise, $0 for models served locally (`endpoint: 'local'`).
4. Otherwise, the step is unpriced: its tokens still count, its cost is left out of every total, and an `unpriced` finding asks you to add a price.

If e2e writes no cost estimate for the model you call directly, add it to `pricing` with the per-million-token prices from your provider's pricing page.

## CLI

Analyze reports after the fact, for example reports downloaded from several CI runs. The newest is the current run and the rest are its history:

```bash
npx e2e-cost analyze run-*/report.json --runs-per-day 30
npx e2e-cost analyze .e2e/report.json --budget 2 --format summary   # exits 1 over budget
npx e2e-cost analyze --history cost-history.jsonl --save --format json
```

### In CI

CI machines start empty, so the history has to be carried between runs. On GitHub Actions, the e2e-cost action does that, and posts the report on each pull request:

```yaml
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '0 6 * * 1' # weekly, so main's history outlives GitHub's 7-day cache eviction

permissions:
  contents: read
  pull-requests: write # for the comment

jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      AI_GATEWAY_API_KEY: ${{ secrets.AI_GATEWAY_API_KEY }} # whatever your agent's model reads
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - uses: pratik-mahalle/e2e-cost@v0.1.3
        with:
          command: npx e2e run # the default
          budget-usd: 5        # optional: fail the job when one run costs more
```

The action restores `.e2e/cost-history.jsonl` before the run and saves it after every run that isn't a pull request. Pull requests read their base branch's history but never write it, so the **Cost change** section compares each pull request with `main`, such as "+$40/mo vs the average of the last 12 run(s), mostly `tests/checkout.e2e.ts:12` (new)". The comment is updated on each push, and the report also goes to the job summary. The job fails when e2e fails or the run goes over `budget-usd`.

Each step is compared with its earlier runs that had the same cache outcome, so a chance replay miss doesn't show as a change, but a step that always replayed and now runs live does.

Your `e2e.config.ts` must list `costReporter()`; the action reads the files it writes under `.e2e/` (set `output-dir` if you moved them). In a matrix, give each job its own `key: ${{ matrix.browser }}` so each keeps its own history and comment. GitHub drops caches unused for 7 days; the weekly `schedule` above keeps main's history alive between quiet weeks.

## How it works

e2e's `report.json` (schema `report-1`) records, for each agent step, the model's token counts and estimated cost, the number of model calls and the screen snapshot sizes, and the replay cache's verdict: whether it replayed, why it missed, and whether it saved a recording. `e2e-cost` flattens those into one record per step per attempt. It keys each step by test, agent and instruction (not line number, so edits elsewhere in the file don't reset its history) and aggregates over the history.

It uses only e2e's public reporter interface and report schema. It doesn't patch e2e.

## Requirements

- Node `^22.22.3 || >=24.8.0` (the same as e2e)
- `e2e >=0.26.0 <1`

## Develop

```bash
npm install
npm test        # builds, then runs node:test
```

Test fixtures start from a report written by a real e2e run. Agent-step data is added on top, and every fixture is validated against e2e's own `report-v1` schema. `test/fixtures/real-agent-report.json` comes from a real run with a live `agent.act` whose replay broke.

To see the reporter inside a real e2e run without an API key, use `examples/smoke`: a one-page shop, an `agent.act` step and a scripted mock model.

## License

[Apache-2.0](LICENSE)
