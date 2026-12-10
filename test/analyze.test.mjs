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

// An agent.act whose instruction embeds a value that changes every run, as `create order ${Date.now()}` does.
const dynamicRuns = (labels, ci = true) =>
  labels.map((label, run) =>
    extractSteps(makeReport(
      [{ title: 'creates an order', attempts: [[{ api: 'agent.act', label, model: 'small', calls: 3, inTok: 3000, outTok: 50, costUsd: 0.01, actionSteps: 3, cache: { mode: 'missed', reason: 'no-entry', write: 'kept' } }]] }],
      { run, ci },
    )),
  );

test('timestamps, UUIDs and ISO dates in an instruction do not change its step key', () => {
  const keys = (labels) => new Set(dynamicRuns(labels).map(([r]) => r.key));
  assert.equal(keys(['create order 1765360800000', 'create order 1765447200000']).size, 1);
  assert.equal(keys(['open order 3f2a1b4c-9d8e-4f6a-beef-0123456789ab', 'open order 7c1d2e3f-aaaa-4bbb-8ccc-fedcba987654']).size, 1);
  assert.equal(keys(['book for 2026-12-10T10:00:00.000Z', 'book for 2026-12-11T09:30:00.000Z']).size, 1);
  assert.equal(keys(['open ticket a3f9c2e1d7', 'open ticket 0b8e44f1c2']).size, 1);
  assert.equal(keys(['create order 1765360800000', 'cancel order 1765447200000']).size, 2);
});

test('an instruction that changes every run is flagged act-dynamic-instruction, not act-ci-no-recording', () => {
  const recs = dynamicRuns(['create order 1765360800000', 'create order 1765447200000', 'create order 1765533600000']);
  const a = analyze(recs[2], recs.slice(0, 2).flat());
  const r = rules(a);
  assert.ok(r.includes('act-dynamic-instruction'), r.join(', '));
  assert.ok(!r.includes('act-ci-no-recording'));
  assert.match(a.recommendations.find((x) => x.rule === 'act-dynamic-instruction').fix, /unique\(/);
});

test('a one-off edit is not a dynamic instruction', () => {
  const recs = dynamicRuns(['wait 5 seconds', 'wait 10 seconds', 'wait 10 seconds'], false);
  assert.ok(!rules(analyze(recs[2], recs.slice(0, 2).flat())).includes('act-dynamic-instruction'));
});

test('two numbered steps in one test are not a dynamic instruction', () => {
  const step = (label) => ({ api: 'agent.act', label, model: 'small', calls: 1, inTok: 100, outTok: 5, costUsd: 0.001, cache: { mode: 'missed', reason: 'no-entry', write: 'saved' } });
  const recs = [0, 1, 2].map((run) => extractSteps(makeReport([{ title: 't', attempts: [[step('fill row 1'), step('fill row 2')]] }], { run })));
  assert.ok(!rules(analyze(recs[2], recs.slice(0, 2).flat())).includes('act-dynamic-instruction'));
});

test('history written with older step keys is re-keyed on read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-cost-'));
  const path = join(dir, 'h.jsonl');
  const recs = dynamicRuns(['create order 1765360800000', 'create order 1765447200000']);
  for (const [i, run] of recs.entries()) await appendRun(path, run.map((r) => ({ ...r, key: `old-${i}` })), 50);
  const keys = (await readHistory(path)).map((r) => r.key);
  assert.deepEqual(keys, [recs[0][0].key, recs[1][0].key]);
});

test('cost change vs history: new, removed and changed steps, and tests this run skipped', () => {
  const step = (api, label, line, costUsd) => ({ api, label, line, model: 'big', calls: 1, inTok: 1000, outTok: 10, costUsd, cache: api === 'agent.act' ? { mode: 'missed', reason: 'no-entry', write: 'saved' } : undefined });
  const base = [0, 1, 2].map((run) => extractSteps(makeReport([
    { title: 'checks out', attempts: [[step('agent.act', 'add to cart', 5, 0.1), step('agent.act', 'apply coupon', 6, 0.05)]] },
    { title: 'other shard', file: 'tests/other.e2e.ts', attempts: [[step('agent.act', 'big step', 4, 1)]] },
  ], { run }))).flat();
  const current = extractSteps(makeReport([
    { title: 'checks out', attempts: [[step('agent.act', 'add to cart', 5, 0.3), step('agent.assert', 'the order total is right', 12, 0.4)]] },
  ], { run: 3 }));
  const { change } = analyze(current, base);
  assert.equal(change.baselineRuns, 3);
  const by = Object.fromEntries(change.steps.map((s) => [s.label, s]));
  assert.equal(by['the order total is right'].status, 'new');
  assert.equal(by['apply coupon'].status, 'removed');
  assert.equal(by['add to cart'].status, 'changed');
  assert.ok(!('big step' in by), 'a test this run did not run is not a removed step');
  assert.ok(Math.abs(by['add to cart'].monthlyDeltaUsd - 6) < 1e-9);
  assert.ok(Math.abs(change.monthlyDeltaUsd - (12 + 6 - 1.5)) < 1e-9);
  assert.equal(change.steps[0].where, 'tests/checkout.e2e.ts:12'); // biggest change first
  const md = renderMarkdown(analyze(current, base));
  assert.match(md, /\*\*\+\$16\.50\/mo\*\* vs the average of the last 3 run\(s\), mostly `tests\/checkout\.e2e\.ts:12`/);
  assert.equal(analyze(current, []).change, undefined); // nothing to compare with
});

test('the report says when history-based checks have too few runs', () => {
  assert.match(renderMarkdown(analyze(current, [])), /start after 3 runs of history \(you have 1\)/);
  assert.doesNotMatch(renderMarkdown(analyze(current, history)), /you have/);
});

test('cost change: a chance replay miss is not a change, a step that never missed before is', () => {
  const live = { api: 'agent.act', label: 'pay', line: 8, model: 'big', calls: 6, inTok: 42000, outTok: 900, costUsd: 0.31, actionSteps: 5, cache: { mode: 'missed', reason: 'target-not-found', write: 'saved' } };
  const replay = { api: 'agent.act', label: 'pay', line: 8, calls: 0, actionSteps: 5, cache: { mode: 'self-finalized', write: 'kept', replayedActions: 5, totalActions: 5 } };
  const runs = (steps) => steps.map((s, run) => extractSteps(makeReport([{ title: 'pays', attempts: [[s]] }], { run })));
  const flaky = runs([live, replay, replay, replay, live]); // replays most runs, missed this one
  const a = analyze(flaky.at(-1), flaky.slice(0, -1).flat());
  assert.deepEqual(a.change.steps, []);
  assert.match(renderMarkdown(a), /No step costs more or less than in the last 4 run\(s\)/);
  const broken = runs([replay, replay, replay, live]); // always replayed, misses now
  const [step] = analyze(broken.at(-1), broken.slice(0, -1).flat()).change.steps;
  assert.equal(step.usualUsd, 0);
  assert.ok(Math.abs(step.monthlyDeltaUsd - 0.31 * 30) < 1e-9);
});
