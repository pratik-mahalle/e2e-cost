# Smoke test: e2e-cost inside a real e2e run

A one-page shop, a test with an `agent.act` step, and `mock-model.mjs`: a
scripted AI SDK model that taps the button and reports a verdict, so the run
needs no API key. Token counts are fixed (4,200 in, 90 out per call), so the
cost math is easy to check.

```bash
npm install
npx e2e run          # 1st run: live, 2 model calls, recording saved
npx e2e run          # 2nd run: replayed from the cache, $0
```

To see churn detection, rename the button in `site/index.html` between runs:
replay fails with `target-not-found`, and from the third run of history
`e2e-cost` ranks the step as a leak in `.e2e/cost-report.md`.

`e2e.config.ts` attaches to a Chromium already listening on port 9222
(`chrome --headless=new --remote-debugging-port=9222`). Drop `connect` to let
e2e install and launch its own browser.
