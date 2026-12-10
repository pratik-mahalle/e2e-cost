import type { CacheMode, CacheReason, CacheWrite, StepRecord } from './types.js';

export interface AnalyzeOptions {
  /** How many times the suite runs per day, for the monthly projection. Default 1. */
  runsPerDay?: number;
  /** A step needs this many runs of history before a miss rate counts as a pattern. Default 3. */
  minRuns?: number;
  /** Miss or hand-off share of an `agent.act` that counts as churn. Default 0.5. */
  churnRate?: number;
  /** Cost of one model call above which a step is a routing candidate. Default $0.05. */
  expensiveCallUsd?: number;
  /** Average observation size per action above which a screen counts as dense. Default 48 KiB. */
  denseObservationBytes?: number;
  /** Share of run cost that makes one live judgment step worth flagging. Default 0.1. */
  judgmentShare?: number;
}

export interface CacheCounts {
  replayed: number;
  handedOff: number;
  missed: number;
  /** `agent.act` steps run with the cache off or before any cache info existed. */
  uncached: number;
}

export interface RunTotals {
  runId: string;
  startedAt: string;
  ci: boolean;
  agentSteps: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  /** Steps that called a model whose price nobody knows. Their cost is missing from `costUsd`. */
  unpricedSteps: number;
  retryCostUsd: number;
  cache: CacheCounts;
  costByApi: Record<string, number>;
  costByModel: Record<string, number>;
}

export interface TestCost {
  file: string;
  title: string;
  target: string;
  agent: string;
  costUsd: number;
  modelCalls: number;
  steps: number;
}

export interface StepStats {
  key: string;
  file: string;
  line?: number;
  title: string;
  api: string;
  label: string;
  agent: string;
  model?: string;
  runs: number;
  executions: number;
  totalCostUsd: number;
  avgCostPerRunUsd: number;
  avgCallsPerExecution: number;
  avgCostPerCallUsd: number;
  avgObservationBytesPerAction: number;
  /** For `agent.act`: share of executions that were not a full replay. */
  missRate?: number;
  /** The cache outcome of the newest execution. */
  lastCacheMode?: CacheMode;
  reasons: Partial<Record<CacheReason, number>>;
  writes: Partial<Record<CacheWrite, number>>;
  derived: Record<string, number>;
  ciNoEntry: number;
  /** Runs that used an instruction no earlier run did. Equals `runs` when the instruction changes every run. */
  newLabelRuns: number;
  /** The most recent note from e2e on where replay stopped. */
  lastMissDetail?: string;
  vision: number;
  passRate: number;
}

export type Severity = 'high' | 'medium' | 'low';

export interface Recommendation {
  rule: string;
  severity: Severity;
  title: string;
  why: string;
  fix: string;
  where?: string;
  stepKey?: string;
  /** What this step or pattern costs per month at the configured run rate. */
  monthlyCostUsd?: number;
  /** What the fix would save per month, when the fix removes the model calls outright. */
  monthlySavingsUsd?: number;
}

export interface StepChange {
  key: string;
  where: string;
  api: string;
  label: string;
  /** `new`: no earlier run had it. `removed`: its test ran this time without it. */
  status: 'new' | 'removed' | 'changed';
  runUsd: number;
  /** Its average cost per run over the earlier runs. */
  usualUsd: number;
  monthlyDeltaUsd: number;
}

/** This run against the average of the earlier runs in history: in CI, a pull request against the main branch's runs. */
export interface CostChange {
  baselineRuns: number;
  monthlyDeltaUsd: number;
  /** Biggest change first; steps that cost the same are left out. */
  steps: StepChange[];
}

export interface Analysis {
  run: RunTotals;
  historyRuns: number;
  /** Runs of history the history-based rules need. */
  minRuns: number;
  runsPerDay: number;
  projectedMonthlyUsd: number;
  /** Absent with no earlier run to compare with. */
  change?: CostChange;
  topTests: TestCost[];
  topSteps: StepStats[];
  recommendations: Recommendation[];
}

const CHURN_REASONS: ReadonlySet<CacheReason> = new Set(['target-not-found', 'target-ambiguous', 'end-mismatch']);

const REASON_FIX: Partial<Record<CacheReason, string>> = {
  'target-not-found':
    'A recorded control stopped appearing. Give unnamed controls labels or test IDs, or put them in named containers, so replay can find them.',
  'target-ambiguous':
    'Several controls matched where the recording expected one. Give repeated controls distinct names, or use unique test data via unique().',
  'end-mismatch':
    'Every action replayed but the end state differed. Look for leftover data from earlier runs, flaky banners, or a real regression.',
  'wrong-context':
    'The step started on a different route than when it was recorded. Open the same screen (app.open or a waitFor) before the step.',
  'viewport-changed': 'A coordinate action was recorded at another viewport size. Keep the viewport fixed in the target config.',
};

const DERIVED_FIX: Record<string, string> = {
  pixels: 'the agent typed a value it read from a screenshot',
  'whole-node': 'the agent typed a value it read off the screen',
  'minted-token': 'the agent typed a freshly generated code or token',
  date: 'the agent typed a value worked out from the current date',
};

function isAct(api: string): boolean {
  return api === 'agent.act';
}

function isJudgment(api: string): boolean {
  return api === 'agent.assert' || api === 'agent.waitFor' || api === 'agent.extract';
}

function inc<K extends string>(map: Partial<Record<K, number>>, key: K | undefined, by = 1): void {
  if (key === undefined) return;
  map[key] = (map[key] ?? 0) + by;
}

function cost(r: StepRecord): number {
  return r.costUsd ?? 0;
}

function title(titlePath: readonly string[]): string {
  return titlePath.join(' > ');
}

export function runTotals(records: readonly StepRecord[]): RunTotals {
  const first = records[0];
  const totals: RunTotals = {
    runId: first?.runId ?? '',
    startedAt: first?.runStartedAt ?? '',
    ci: first?.ci ?? false,
    agentSteps: records.length,
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    costUsd: 0,
    unpricedSteps: 0,
    retryCostUsd: 0,
    cache: { replayed: 0, handedOff: 0, missed: 0, uncached: 0 },
    costByApi: {},
    costByModel: {},
  };
  for (const r of records) {
    totals.modelCalls += r.modelCalls;
    totals.inputTokens += r.inputTokens;
    totals.outputTokens += r.outputTokens;
    totals.cacheReadTokens += r.cacheReadTokens;
    totals.costUsd += cost(r);
    if (r.costSource === 'unknown') totals.unpricedSteps += 1;
    if (r.attemptIndex > 0) totals.retryCostUsd += cost(r);
    inc(totals.costByApi, r.api, cost(r));
    if (r.model) inc(totals.costByModel, r.provider ? `${r.provider}/${r.model}` : r.model, cost(r));
    if (isAct(r.api)) {
      if (r.cacheMode === 'self-finalized') totals.cache.replayed += 1;
      else if (r.cacheMode === 'agent-concluded') totals.cache.handedOff += 1;
      else if (r.cacheMode === 'missed') totals.cache.missed += 1;
      else totals.cache.uncached += 1;
    }
  }
  return totals;
}

export function testCosts(records: readonly StepRecord[]): TestCost[] {
  const byTest = new Map<string, TestCost>();
  for (const r of records) {
    const id = JSON.stringify([r.file, r.titlePath, r.target, r.agent]);
    let t = byTest.get(id);
    if (!t) {
      t = { file: r.file, title: title(r.titlePath), target: r.target, agent: r.agent, costUsd: 0, modelCalls: 0, steps: 0 };
      byTest.set(id, t);
    }
    t.costUsd += cost(r);
    t.modelCalls += r.modelCalls;
    t.steps += 1;
  }
  return [...byTest.values()].sort((a, b) => b.costUsd - a.costUsd);
}

export function stepStats(history: readonly StepRecord[]): StepStats[] {
  const groups = new Map<string, StepRecord[]>();
  for (const r of history) {
    const list = groups.get(r.key);
    if (list) list.push(r);
    else groups.set(r.key, [r]);
  }
  const out: StepStats[] = [];
  for (const [key, list] of groups) {
    // The newest record names the step: its line and model are what the user sees today.
    const latest = newest(list);
    // A replayed run calls no model, so name the model from the newest run that did.
    const modeled = list.filter((r) => r.model);
    const runs = new Set(list.map((r) => r.runId)).size;
    const total = list.reduce((s, r) => s + cost(r), 0);
    const calls = list.reduce((s, r) => s + r.modelCalls, 0);
    const actions = list.reduce((s, r) => s + r.actionSteps, 0);
    const bytes = list.reduce((s, r) => s + r.observationBytes, 0);
    const stats: StepStats = {
      key,
      file: latest.file,
      line: latest.line,
      title: title(latest.titlePath),
      api: latest.api,
      label: latest.label,
      agent: latest.agent,
      model: latest.model ?? (modeled.length ? newest(modeled).model : undefined),
      lastCacheMode: latest.cacheMode,
      runs,
      executions: list.length,
      totalCostUsd: total,
      avgCostPerRunUsd: runs ? total / runs : 0,
      avgCallsPerExecution: list.length ? calls / list.length : 0,
      avgCostPerCallUsd: calls ? total / calls : 0,
      avgObservationBytesPerAction: bytes / Math.max(1, actions || calls),
      reasons: {},
      writes: {},
      derived: {},
      ciNoEntry: 0,
      newLabelRuns: newLabelRuns(list),
      vision: list.filter((r) => r.vision).length,
      passRate: list.filter((r) => r.status === 'passed').length / list.length,
    };
    if (isAct(latest.api)) {
      const cached = list.filter((r) => r.cacheMode !== undefined);
      if (cached.length) stats.missRate = cached.filter((r) => r.cacheMode !== 'self-finalized').length / cached.length;
    }
    const missed = list.filter((r) => r.cacheDetail && r.cacheMode !== 'self-finalized');
    if (missed.length) stats.lastMissDetail = newest(missed).cacheDetail;
    for (const r of list) {
      inc(stats.reasons, r.cacheReason);
      inc(stats.writes, r.cacheWrite);
      if (r.cacheDerived) stats.derived[r.cacheDerived] = (stats.derived[r.cacheDerived] ?? 0) + 1;
      if (r.ci && r.cacheMode === 'missed' && r.cacheReason === 'no-entry') stats.ciNoEntry += 1;
    }
    out.push(stats);
  }
  return out.sort((a, b) => b.avgCostPerRunUsd - a.avgCostPerRunUsd);
}

function newLabelRuns(records: readonly StepRecord[]): number {
  const byRun = new Map<string, Set<string>>();
  for (const r of [...records].sort((a, b) => (a.runStartedAt < b.runStartedAt ? -1 : a.runStartedAt > b.runStartedAt ? 1 : 0))) {
    byRun.set(r.runId, (byRun.get(r.runId) ?? new Set()).add(r.label));
  }
  const seen = new Set<string>();
  let n = 0;
  for (const labels of byRun.values()) {
    if ([...labels].some((l) => !seen.has(l))) n += 1;
    for (const l of labels) seen.add(l);
  }
  return n;
}

function newest(records: readonly StepRecord[]): StepRecord {
  return records.reduce((a, b) => (b.runStartedAt >= a.runStartedAt ? b : a));
}

function where(s: StepStats): string {
  return s.line ? `${s.file}:${s.line}` : s.file;
}

function short(label: string, max = 70): string {
  const one = label.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function topReason(s: StepStats, among?: ReadonlySet<CacheReason>): CacheReason | undefined {
  let best: CacheReason | undefined;
  let n = 0;
  for (const [reason, count] of Object.entries(s.reasons) as [CacheReason, number][]) {
    if (among && !among.has(reason)) continue;
    if (count > n) {
      best = reason;
      n = count;
    }
  }
  return best;
}

function severityFor(monthly: number | undefined, fallback: Severity): Severity {
  if (monthly === undefined) return fallback;
  if (monthly >= 50) return 'high';
  if (monthly >= 5) return 'medium';
  return 'low';
}

export function recommend(
  run: RunTotals,
  steps: readonly StepStats[],
  options: Required<AnalyzeOptions>,
): Recommendation[] {
  const month = options.runsPerDay * 30;
  const recs: Recommendation[] = [];
  const add = (r: Omit<Recommendation, 'severity'> & { severity?: Severity }) =>
    recs.push({ ...r, severity: r.severity ?? severityFor(r.monthlySavingsUsd ?? r.monthlyCostUsd, 'low') });

  for (const s of steps) {
    const monthly = s.avgCostPerRunUsd * month;
    const name = `${s.api}("${short(s.label)}")`;
    const enough = s.runs >= options.minRuns;

    // Orthogonal to the cache rules below, so it doesn't end this step's checks.
    if (s.avgObservationBytesPerAction >= options.denseObservationBytes && s.avgCostPerRunUsd > 0 && !(s.reasons.truncated ?? 0)) {
      add({
        rule: 'dense-screen',
        title: `${name} reads a dense screen (${Math.round(s.avgObservationBytesPerAction / 1024)} KiB per action)`,
        why: 'Large screen snapshots are re-sent on every model call. Widgets like date grids and long tables are common culprits.',
        fix: 'Drive the dense widget with a locator (or a project tool), scope the goal to a smaller part of the page, and avoid vision on this step unless needed.',
        where: where(s),
        stepKey: s.key,
        monthlyCostUsd: monthly,
      });
    }

    if (isAct(s.api)) {
      const executions = s.executions;
      // First: a new instruction every run explains no-entry misses better than any rule below, and it must not get "commit your cache".
      if (enough && s.newLabelRuns === s.runs) {
        add({
          rule: 'act-dynamic-instruction',
          title: `${name} has a different instruction on every run`,
          why: 'A value in the instruction (a timestamp, ID or counter) changes each run. The instruction is part of the replay-cache key, so no recording ever matches and the step runs live every time.',
          fix: 'Move the changing value into a {placeholder} param wrapped in unique(), e.g. agent.act("create an order named {name}", { params: { name: unique(name) } }). A plain param is part of the cache key too, so it would still miss.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
      const churn = [...CHURN_REASONS].reduce((n, r) => n + (s.reasons[r] ?? 0), 0);
      if (enough && s.missRate !== undefined && s.missRate >= options.churnRate && churn / executions >= options.churnRate / 2) {
        const reason = topReason(s, CHURN_REASONS);
        add({
          rule: 'act-churn',
          title: `${name} misses the replay cache ${Math.round(s.missRate * 100)}% of the time`,
          why: `The UI under this step keeps changing (most often: ${reason}${s.lastMissDetail ? `; last time ${s.lastMissDetail}` : ''}), so the agent runs live on most runs instead of replaying.`,
          fix: `${reason ? REASON_FIX[reason] ?? '' : ''} If this part of the flow is stable enough to script, pin it with screen locators and expect, and keep agent.act for the part that truly varies.`.trim(),
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly * s.missRate,
        });
        continue;
      }
      const wrong = s.reasons['wrong-context'] ?? 0;
      if (enough && wrong / executions >= options.churnRate) {
        add({
          rule: 'act-wrong-context',
          title: `${name} starts on the wrong screen`,
          why: 'Replay checks the starting route first; this step keeps starting somewhere else, so it never replays.',
          fix: REASON_FIX['wrong-context']!,
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
      if ((s.reasons.truncated ?? 0) > 0) {
        add({
          rule: 'act-truncated',
          title: `${name} can never replay: its recording is truncated`,
          why: 'The step took more than 50 actions, typed a very long string or a secret directly, or touched a control with no usable description. Truncated recordings are never replayed, so it runs live every time.',
          fix: 'Split it into smaller agent.act goals, pass secrets as Secret params, and label any undescribed controls.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
      if ((s.reasons.gap ?? 0) > 0) {
        const derived = Object.keys(s.derived).map((d) => DERIVED_FIX[d] ?? d);
        add({
          rule: 'act-gap',
          title: `${name} stops replaying at a gap`,
          why: `Recording stops at an action that can't replay safely${derived.length ? ` (${derived.join('; ')})` : ' (a mutating project tool, or a value read off the screen)'}. Everything after it runs live.`,
          fix: 'Pass the value in params or the instruction so it replays, move the tool call into a fixture before the step, or split the step at the gap so the part before it still replays.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          severity: severityFor(monthly, 'low'),
        });
        continue;
      }
      if ((s.writes['no-change'] ?? 0) / executions >= 0.5 && s.avgCostPerRunUsd > 0) {
        add({
          rule: 'act-no-change',
          title: `${name} is never saved: it causes no visible change`,
          why: 'e2e only records a step that changes a visible control or route. This one doesn\'t (or only touches a cross-origin iframe), so it runs live on every run.',
          fix: 'Fold it into the next goal that does change the screen, or replace it with deterministic locator calls.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
      if ((s.writes.unconfirmed ?? 0) / executions >= 0.5 && s.avgCostPerRunUsd > 0) {
        add({
          rule: 'act-unconfirmed',
          title: `${name} is never saved: nothing verifies it`,
          why: 'Recordings are only written once a later verification check passes. No locator assertion, waitFor, or agent.assert follows this step.',
          fix: 'End the test (or the setup) with a check such as expect(screen.getByRole(...)).toBeVisible() or locator.waitFor(). expect on a plain value and expect.poll do not count.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
      if (s.ciNoEntry > 0 && s.ciNoEntry >= s.executions / 2) {
        add({
          rule: 'act-ci-no-recording',
          title: `${name} runs live in CI because no recording is committed`,
          why: 'CI replays the cache read-only. This step has no entry there, so every CI run pays for it.',
          fix: 'Remove .e2e/cache/ from .gitignore and commit it after a passing local run. Add --strict-cache in CI to fail instead of paying when a recording is missing.',
          where: where(s),
          stepKey: s.key,
          monthlyCostUsd: monthly,
          monthlySavingsUsd: monthly,
        });
        continue;
      }
    }

    if (isJudgment(s.api) && run.costUsd > 0 && s.avgCostPerRunUsd / run.costUsd >= options.judgmentShare) {
      add({
        rule: 'judgment-live',
        title: `${name} costs ${Math.round((s.avgCostPerRunUsd / run.costUsd) * 100)}% of the run and never caches`,
        why: `${s.api} always calls the model; the replay cache only covers agent.act.`,
        fix: 'If it checks an exact text, value, or URL, use expect(locator).toHaveText / toBeVisible / expect(browser).toHaveURL instead: no model call. Keep agent.assert for checks a locator can\'t express.',
        where: where(s),
        stepKey: s.key,
        monthlyCostUsd: monthly,
      });
      continue;
    }

    // An agent.act that replays calls no model, so a cheaper one would save nothing.
    const replays = isAct(s.api) && s.lastCacheMode === 'self-finalized';
    if (!replays && s.avgCostPerCallUsd >= options.expensiveCallUsd && s.passRate >= 0.9 && s.avgCallsPerExecution <= 6) {
      add({
        rule: 'route-cheaper',
        title: `${name} pays $${s.avgCostPerCallUsd.toFixed(3)} per model call on ${s.model ?? 'its model'}`,
        why: 'It passes reliably in a few calls, which suggests a smaller model could handle it.',
        fix: `Define a cheaper agent in e2e.config.ts (agents: { fast: { model: ... } }) and pin this test to it, or set a cheaper judge model for assertions. Run it once with --no-cache to confirm the cheaper model still passes.`,
        where: where(s),
        stepKey: s.key,
        monthlyCostUsd: monthly,
      });
      continue;
    }
  }

  if (run.costUsd > 0 && run.retryCostUsd / run.costUsd >= 0.15) {
    add({
      rule: 'retry-spend',
      title: `${Math.round((run.retryCostUsd / run.costUsd) * 100)}% of this run's spend went to retries`,
      why: 'Retries skip the replay cache and run every agent step live.',
      fix: 'Fix the flaky tests first (the steps above are a good start), lower retries, or run CI with --strict-cache so a stale recording fails fast instead of paying for a live retry.',
      monthlyCostUsd: run.retryCostUsd * month,
      monthlySavingsUsd: run.retryCostUsd * month,
    });
  }
  if (run.unpricedSteps > 0) {
    add({
      rule: 'unpriced',
      severity: 'medium',
      title: `${run.unpricedSteps} agent step(s) used a model e2e has no price for`,
      why: 'Their tokens are counted but their cost is missing from every total in this report.',
      fix: 'Pass pricing to costReporter, e.g. pricing: { "my-provider/my-model": { input: 1, output: 4 } } (USD per million tokens).',
    });
  }

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return recs.sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      (b.monthlySavingsUsd ?? b.monthlyCostUsd ?? 0) - (a.monthlySavingsUsd ?? a.monthlyCostUsd ?? 0),
  );
}

export const DEFAULTS: Required<AnalyzeOptions> = {
  runsPerDay: 1,
  minRuns: 3,
  churnRate: 0.5,
  expensiveCallUsd: 0.05,
  denseObservationBytes: 48 * 1024,
  judgmentShare: 0.1,
};

/** `current` is this run's records; `history` holds earlier runs and may include this one. */
export function analyze(
  current: readonly StepRecord[],
  history: readonly StepRecord[],
  options: AnalyzeOptions = {},
): Analysis {
  const opts: Required<AnalyzeOptions> = { ...DEFAULTS, ...stripUndefined(options) };
  const currentIds = new Set(current.map((r) => r.runId));
  const earlier = history.filter((r) => !currentIds.has(r.runId));
  const all = [...earlier, ...current];
  const run = runTotals(current);
  // History informs the rates, but only steps that still exist get reported: a renamed step starts a new key.
  const currentKeys = new Set(current.map((r) => r.key));
  const steps = stepStats(all).filter((s) => current.length === 0 || currentKeys.has(s.key));
  return {
    run,
    historyRuns: new Set(all.map((r) => r.runId)).size,
    minRuns: opts.minRuns,
    runsPerDay: opts.runsPerDay,
    projectedMonthlyUsd: run.costUsd * opts.runsPerDay * 30,
    change: costChange(current, earlier, opts.runsPerDay * 30),
    topTests: testCosts(current),
    topSteps: steps,
    recommendations: recommend(run, steps, opts),
  };
}

/** Per step key, per run: what the step cost and whether it called a model (a replayed agent.act doesn't). */
function runCosts(records: readonly StepRecord[]): Map<string, { usd: number; live: boolean }[]> {
  const byKey = new Map<string, Map<string, { usd: number; live: boolean }>>();
  for (const r of records) {
    const runs = byKey.get(r.key) ?? new Map<string, { usd: number; live: boolean }>();
    const c = runs.get(r.runId) ?? { usd: 0, live: false };
    runs.set(r.runId, { usd: c.usd + cost(r), live: c.live || r.modelCalls > 0 });
    byKey.set(r.key, runs);
  }
  return new Map([...byKey].map(([key, runs]) => [key, [...runs.values()]]));
}

const avg = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function costChange(current: readonly StepRecord[], baseline: readonly StepRecord[], month: number): CostChange | undefined {
  const baselineRuns = new Set(baseline.map((r) => r.runId)).size;
  if (current.length === 0 || baselineRuns === 0) return undefined;
  const now = new Map(stepStats(current).map((s) => [s.key, s]));
  const usual = new Map(stepStats(baseline).map((s) => [s.key, s]));
  // A sharded or filtered run skips whole tests; only a test that ran without a step has removed it.
  const testOf = (r: StepRecord) => JSON.stringify([r.file, r.titlePath, r.target, r.agent]);
  const ran = new Set(current.map(testOf));
  const removed = new Set(baseline.filter((r) => !now.has(r.key) && ran.has(testOf(r))).map((r) => r.key));
  const steps: StepChange[] = [];
  const push = (s: StepStats, status: StepChange['status'], runUsd: number, usualUsd: number) => {
    if (runUsd !== usualUsd) {
      steps.push({ key: s.key, where: where(s), api: s.api, label: s.label, status, runUsd, usualUsd, monthlyDeltaUsd: (runUsd - usualUsd) * month });
    }
  };
  const nowRuns = runCosts(current);
  const pastRuns = runCosts(baseline);
  for (const s of now.values()) {
    const mine = nowRuns.get(s.key)!;
    const live = mine.some((c) => c.live);
    const past = pastRuns.get(s.key) ?? [];
    // Compare with earlier runs that had the same cache outcome, so a chance replay miss isn't read as a change.
    const same = past.filter((c) => c.live === live);
    push(s, past.length ? 'changed' : 'new', avg(mine.map((c) => c.usd)), avg((same.length ? same : past).map((c) => c.usd)));
  }
  for (const key of removed) push(usual.get(key)!, 'removed', 0, usual.get(key)!.avgCostPerRunUsd);
  steps.sort((a, b) => Math.abs(b.monthlyDeltaUsd) - Math.abs(a.monthlyDeltaUsd));
  return { baselineRuns, monthlyDeltaUsd: steps.reduce((sum, s) => sum + s.monthlyDeltaUsd, 0), steps };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
