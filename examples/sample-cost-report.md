# e2e AI cost report

Run `3dfdd1f2-394e-7536-a09e-4dc182d4f0de` · 2026-12-05T10:00:00.000Z · CI · history: 5 run(s)

| | |
| --- | --- |
| Cost this run | **$1.03** |
| Projected monthly | **$931** at 30 run(s)/day |
| Model calls | 29 |
| Tokens | 247.0k in · 4.1k out |
| agent.act replay | 20% replayed · 0 handed off · 4 missed |

## Cost change

No step costs more or less than in the last 4 run(s).

## Fixes, ranked by savings (6)

### 1. agent.act("import contacts.csv and map every column") can never replay: its recording is truncated

`high` · `tests/import.e2e.ts:6` · costs ~$558/mo · **save ~$558/mo**

**Why:** The step took more than 50 actions, typed a very long string or a secret directly, or touched a control with no usable description. Truncated recordings are never replayed, so it runs live every time.

**Fix:** Split it into smaller agent.act goals, pass secrets as Secret params, and label any undescribed controls.

### 2. agent.act("pay with the test card 4242 4242 4242 4242") misses the replay cache 80% of the time

`high` · `tests/checkout.e2e.ts:8` · costs ~$223/mo · **save ~$179/mo**

**Why:** The UI under this step keeps changing (most often: target-not-found), so the agent runs live on most runs instead of replaying.

**Fix:** A recorded control stopped appearing. Give unnamed controls labels or test IDs, or put them in named containers, so replay can find them. If this part of the flow is stable enough to script, pin it with screen locators and expect, and keep agent.act for the part that truly varies.

### 3. agent.assert("the invoice preview shows a prorated amount") pays $0.080 per model call on claude-opus-5

`high` · `tests/checkout.e2e.ts:9` · costs ~$72.00/mo

**Why:** It passes reliably in a few calls, which suggests a smaller model could handle it.

**Fix:** Define a cheaper agent in e2e.config.ts (agents: { fast: { model: ... } }) and pin this test to it, or set a cheaper judge model for assertions. Run it once with --no-cache to confirm the cheaper model still passes.

### 4. agent.act("pick the cheapest departure next Tuesday") reads a dense screen (78 KiB per action)

`medium` · `tests/booking.e2e.ts:5` · costs ~$18.00/mo

**Why:** Large screen snapshots are re-sent on every model call. Widgets like date grids and long tables are common culprits.

**Fix:** Drive the dense widget with a locator (or a project tool), scope the goal to a smaller part of the page, and avoid vision on this step unless needed.

### 5. agent.act("pick the cheapest departure next Tuesday") stops replaying at a gap

`medium` · `tests/booking.e2e.ts:5` · costs ~$18.00/mo

**Why:** Recording stops at an action that can't replay safely (the agent typed a value worked out from the current date). Everything after it runs live.

**Fix:** Pass the value in params or the instruction so it replays, move the tool call into a fixture before the step, or split the step at the gap so the part before it still replays.

### 6. agent.act("close any banner on the page") is never saved: it causes no visible change

`low` · `tests/home.e2e.ts:4` · costs ~$3.60/mo · **save ~$3.60/mo**

**Why:** e2e only records a step that changes a visible control or route. This one doesn't (or only touches a cross-origin iframe), so it runs live on every run.

**Fix:** Fold it into the next goal that does change the screen, or replace it with deterministic locator calls.

## Where the money goes

| Kind | Cost | Share |
| --- | ---: | ---: |
| `agent.act` | $0.95 | 92% |
| `agent.assert` | $0.08 | 8% |
| model `anthropic/claude-opus-5` | $1.01 | 98% |
| model `openai/gpt-6-luna-fast` | $0.02 | 2% |
| model `ollama/llama-local` | $0 | 0% |

## Most expensive tests

| Test | Cost | Calls | Agent steps |
| --- | ---: | ---: | ---: |
| imports a CSV of 200 contacts <br><sub>`tests/import.e2e.ts` · web</sub> | $0.62 | 14 | 1 |
| pays with a test card <br><sub>`tests/checkout.e2e.ts` · web</sub> | $0.39 | 7 | 3 |
| books a flight <br><sub>`tests/booking.e2e.ts` · web</sub> | $0.02 | 4 | 1 |
| dismisses the cookie banner <br><sub>`tests/home.e2e.ts` · web</sub> | $0.0040 | 2 | 1 |
| summarizes the dashboard <br><sub>`tests/dashboard.e2e.ts` · web</sub> | $0 | 2 | 2 |

## Most expensive steps (average per run)

| Step | Avg/run | Calls/exec | Miss rate | Runs |
| --- | ---: | ---: | ---: | ---: |
| `agent.act` import contacts.csv and map every column <br><sub>`tests/import.e2e.ts:6`</sub> | $0.62 | 14.0 | 100% | 5 |
| `agent.act` pay with the test card 4242 4242 4242 4242 <br><sub>`tests/checkout.e2e.ts:8`</sub> | $0.25 | 4.8 | 80% | 5 |
| `agent.assert` the invoice preview shows a prorated amount <br><sub>`tests/checkout.e2e.ts:9`</sub> | $0.08 | 1.0 | — | 5 |
| `agent.act` pick the cheapest departure next Tuesday <br><sub>`tests/booking.e2e.ts:5`</sub> | $0.02 | 4.0 | 100% | 5 |
| `agent.act` close any banner on the page <br><sub>`tests/home.e2e.ts:4`</sub> | $0.0040 | 2.0 | 100% | 5 |
| `agent.act` open the billing settings <br><sub>`tests/checkout.e2e.ts:4`</sub> | $0 | 0.0 | 0% | 5 |
| `agent.extract` the revenue figure in the header <br><sub>`tests/dashboard.e2e.ts:7`</sub> | $0 | 1.0 | — | 5 |

<sub>Costs are e2e's estimates unless you passed `pricing`. Generated by e2e-cost.</sub>
