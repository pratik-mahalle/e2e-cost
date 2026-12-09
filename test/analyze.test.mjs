import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, appendRun, extractSteps, readHistory, renderMarkdown, costReporter } from '../dist/index.js';
import { makeReport, scenario } from './fixtures.mjs';

const runs = scenario();
const records = runs.map((r) => extractSteps(r));
const history = records.slice(0, -1).flat();
const current = records.at(-1);

const rules = (a) => a.recommendations.map((r) => r.rule);

test('the real e2e report (no agent steps) yields no records and costs nothing', () => {
  const report = makeReport([{ title: 'locators only', attempts: [[]] }], { run: 0 });
  assert.deepEqual(extractSteps(report), []);
  const a = analyze([], [], {});
  assert.equal(a.run.costUsd, 0);
  assert.deepEqual(a.recommendations, []);
});

test('extracts every agent step of every attempt, retries included', () => {
  assert.equal(current.length, 8); // 3 + 1 + 1 + 1 + 2 (retry)
  const retry = current.filter((r) => r.attemptIndex === 1);
  assert.equal(retry.length, 1);
  assert.equal(retry[0].api, 'agent.extract');
});

test('step keys survive line moves and differ across instructions', () => {
  const pay = records.map((run) => run.find((r) => r.label.startsWith('pay with')).key);
  assert.equal(new Set(pay).size, 1);
  assert.notEqual(pay[0], current.find((r) => r.label.startsWith('open the billing')).key);
});

test('totals: cost, act replay counts, cost by api and model', () => {
  const a = analyze(current, history, { runsPerDay: 30 });
  assert.ok(Math.abs(a.run.costUsd - (0.31 + 0.08 + 0.62 + 0.02 + 0.004)) < 1e-9);
  assert.deepEqual(a.run.cache, { replayed: 1, handedOff: 0, missed: 4, uncached: 0 });
  assert.ok(Math.abs(a.projectedMonthlyUsd - a.run.costUsd * 900) < 1e-9);
  assert.equal(a.historyRuns, 5);
  assert.equal(a.topTests[0].title, 'imports a CSV of 200 contacts');
});

test('local models cost nothing and are not flagged as unpriced', () => {
  const a = analyze(current, history);
  assert.equal(a.run.unpricedSteps, 0);
  assert.ok(!rules(a).includes('unpriced'));
});

test('flags each leak in the scenario with the right rule', () => {
  const a = analyze(current, history, { runsPerDay: 30 });
  const r = rules(a);
  for (const rule of ['act-truncated', 'act-churn', 'route-cheaper', 'dense-screen', 'act-gap', 'act-no-change']) {
    assert.ok(r.includes(rule), `missing ${rule} in ${r.join(', ')}`);
  }
  // A step that replays fine is never flagged.
  assert.ok(!a.recommendations.some((x) => x.title.includes('open the billing settings')));
});

test('ranks by severity, then by savings', () => {
  const a = analyze(current, history, { runsPerDay: 30 });
  assert.equal(a.recommendations[0].rule, 'act-truncated');
  const churn = a.recommendations.find((x) => x.rule === 'act-churn');
  assert.ok(Math.abs(churn.monthlySavingsUsd - churn.monthlyCostUsd * 0.8) < 1e-9);
  assert.equal(churn.where, 'tests/checkout.e2e.ts:8');
});

test('churn needs history: one run is not a pattern', () => {
  const a = analyze(current, [], { runsPerDay: 30 });
  assert.ok(!rules(a).includes('act-churn'));
  assert.ok(rules(a).includes('act-truncated')); // structural problems show from the first run
});

test('an agent.act that now replays is not routed to a cheaper model, and keeps its model name', () => {
  const step = (live) =>
    live
      ? { api: 'agent.act', label: 'add one item to the cart', line: 5, model: 'big', calls: 2, inTok: 8400, outTok: 180, costUsd: 0.14, actionSteps: 1, cache: { mode: 'missed', reason: 'no-entry', write: 'saved' } }
      : { api: 'agent.act', label: 'add one item to the cart', line: 5, calls: 0, actionSteps: 1, cache: { mode: 'self-finalized', write: 'kept', replayedActions: 1, totalActions: 1 } };
  const [first, second] = [true, false].map((live, run) => extractSteps(makeReport([{ title: 'adds an item', attempts: [[step(live)]] }], { run })));
  const a = analyze(second, first);
  assert.ok(!rules(a).includes('route-cheaper'));
  assert.equal(a.topSteps[0].model, 'claude-opus-5');
});

test('steps that no longer exist drop out of the report', () => {
  const renamed = current.map((r) => (r.label.startsWith('pay with') ? { ...r, key: 'new-key', label: 'pay by card' } : r));
  const a = analyze(renamed, history);
  assert.ok(!a.topSteps.some((s) => s.label.startsWith('pay with the test card')));
});

test('pricing overrides e2e estimates and prices unknown models', () => {
  const report = makeReport(
    [{ title: 't', attempts: [[{ api: 'agent.act', label: 'x', model: 'big', calls: 1, inTok: 1_000_000, outTok: 100_000, cacheReadTokens: 500_000, costUsd: 9 }]] }],
    { run: 9 },
  );
  const [rec] = extractSteps(report, { 'anthropic/claude-opus-5': { input: 2, output: 10, cachedInput: 0.2 } });
  assert.equal(rec.costSource, 'pricing');
  assert.ok(Math.abs(rec.costUsd - (0.5 * 2 + 0.5 * 0.2 + 0.1 * 10)) < 1e-9);
  const [unpriced] = extractSteps(makeReport(
    [{ title: 't', attempts: [[{ api: 'agent.act', label: 'x', model: 'small', calls: 1, inTok: 10, outTok: 1 }]] }],
    { run: 9 },
  ));
  assert.equal(unpriced.costSource, 'unknown');
  assert.ok(rules(analyze([unpriced], [])).includes('unpriced'));
});

test('pricing bills prompt-cache writes at cacheWrite, and at input when it is unset', () => {
  // Token counts from a real two-call agent.act run on claude-sonnet-5-5.
  const report = makeReport(
    [{ title: 't', attempts: [[{ api: 'agent.act', label: 'x', model: 'big', calls: 2, inTok: 20371, outTok: 144, cacheReadTokens: 10111, cacheWriteTokens: 10111 }]] }],
    { run: 9 },
  );
  const price = { input: 2, cachedInput: 0.1, output: 10 };
  const [withWrite] = extractSteps(report, { 'claude-opus-5': { ...price, cacheWrite: 2.5 } });
  assert.ok(Math.abs(withWrite.costUsd - (149 * 2 + 10111 * 0.1 + 10111 * 2.5 + 144 * 10) / 1e6) < 1e-12);
  const [withoutWrite] = extractSteps(report, { 'claude-opus-5': price });
  assert.ok(Math.abs(withoutWrite.costUsd - 0.0229711) < 1e-12);
});

test('retry spend is flagged when retries are a big share of the run', () => {
  const step = { api: 'agent.act', label: 'flaky', model: 'big', calls: 2, inTok: 1000, outTok: 10, costUsd: 0.2, cache: { mode: 'missed', reason: 'retry', write: 'saved' } };
  const report = makeReport([{ title: 't', attempts: [[step], [step]] }], { run: 7 });
  const a = analyze(extractSteps(report), []);
  assert.ok(Math.abs(a.run.retryCostUsd - 0.2) < 1e-9);
  assert.ok(rules(a).includes('retry-spend'));
});

test('CI steps with no committed recording are flagged', () => {
  const step = { api: 'agent.act', label: 'sign up', model: 'small', calls: 3, inTok: 3000, outTok: 50, costUsd: 0.01, actionSteps: 3, cache: { mode: 'missed', reason: 'no-entry', write: 'kept' } };
  const recs = [0, 1, 2].map((run) => extractSteps(makeReport([{ title: 't', attempts: [[step]] }], { run, ci: true })));
  const a = analyze(recs[2], recs.slice(0, 2).flat());
  assert.ok(rules(a).includes('act-ci-no-recording'));
});

test('history appends, dedupes a rerun of the same run id, and prunes to maxRuns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-cost-'));
  const path = join(dir, 'h.jsonl');
  for (const run of records) await appendRun(path, run, 3);
  await appendRun(path, records.at(-1), 3); // the same run again
  const kept = await readHistory(path);
  assert.equal(new Set(kept.map((r) => r.runId)).size, 3);
  assert.equal(kept.length, records.slice(-3).flat().length);
});

test('a torn last line does not lose the history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-cost-'));
  const path = join(dir, 'h.jsonl');
  await appendRun(path, records[0], 50);
  const { appendFile } = await import('node:fs/promises');
  await appendFile(path, '{"key":"torn');
  assert.equal((await readHistory(path)).length, records[0].length);
});

test('markdown renders the headline numbers and fixes', () => {
  const md = renderMarkdown(analyze(current, history, { runsPerDay: 30 }));
  assert.match(md, /Projected monthly \| \*\*\$931\*\*/);
  assert.match(md, /## Fixes, ranked by savings/);
  assert.match(md, /tests\/import\.e2e\.ts:6/);
});

test('reporter: writes files, keeps history across runs, returns summary rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-cost-'));
  const reporter = costReporter({ runsPerDay: 30, budgetUsd: 0.5 });
  let rows;
  for (const report of runs) {
    const run = { report, projectRoot: dir, outputDir: join(dir, '.e2e') };
    const files = await reporter.reportFiles(run, new AbortController().signal);
    assert.deepEqual(files.map((f) => f.path), [join(dir, '.e2e/cost-report.md'), join(dir, '.e2e/cost-report.json')]);
    rows = await reporter.onRunFinished(run, new AbortController().signal);
  }
  const labels = rows.map((r) => r.label);
  assert.deepEqual(labels, ['AI cost', 'Act replay', 'Top leak', 'Over budget']);
  const hist = await readFile(join(dir, '.e2e/cost-history.jsonl'), 'utf8');
  assert.equal(new Set(hist.trim().split('\n').map((l) => JSON.parse(l).runId)).size, 5);
});

test('reads a report written by a real e2e run with a live agent step', async () => {
  const { validate } = await import('./fixtures.mjs');
  const real = validate(JSON.parse(await readFile(new URL('./fixtures/real-agent-report.json', import.meta.url), 'utf8')));
  const [step] = extractSteps(real, { 'anthropic/claude-opus-5': { input: 15, output: 75 } });
  assert.equal(step.api, 'agent.act');
  assert.equal(step.modelCalls, 2);
  assert.equal(step.cacheReason, 'target-not-found');
  assert.match(step.cacheDetail, /tap button "Put in cart"/);
  assert.ok(Math.abs(step.costUsd - (8400 * 15 + 180 * 75) / 1e6) < 1e-12);
});
