// Builds report-1 documents from a real e2e run (base-report.json), adding
// agent steps with model, metrics and cache records, so tests exercise the
// exact shape e2e writes. Every document is validated against e2e's schema.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const base = JSON.parse(readFileSync(new URL('./fixtures/base-report.json', import.meta.url), 'utf8'));
// The schema ships in the package but isn't in its exports map, so read it by path.
const schema = JSON.parse(readFileSync(new URL('../node_modules/e2e/schema/report-v1.schema.json', import.meta.url), 'utf8'));

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

export function validate(report) {
  if (!validateSchema(report)) {
    throw new Error(`fixture is not a valid report-1 document:\n${ajv.errorsText(validateSchema.errors, { separator: '\n' })}`);
  }
  return report;
}

const hex = (seed, n) => createHash('sha256').update(String(seed)).digest('hex').slice(0, n);
const uuid7 = (seed) => {
  const h = hex(seed, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export const MODELS = {
  big: { provider: 'anthropic', model: 'claude-opus-5' },
  small: { provider: 'openai', model: 'gpt-6-luna-fast' },
  local: { provider: 'ollama', model: 'llama-local' },
};

/**
 * spec: { api, label, line, model?: keyof MODELS, calls, inTok, outTok, costUsd?, cache?: {mode, reason?, write?, derived?},
 *         actionSteps?, observationBytes?, status? }
 */
function agentStep(spec, index, startedAt, seed) {
  const step = {
    id: `${uuid7(seed)}:${index}`,
    index,
    kind: 'agent',
    api: spec.api,
    label: spec.label,
    status: spec.status ?? 'passed',
    startedAt,
    durationMs: 1000 + index,
    events: [],
    artifacts: [],
    source: { file: spec.file ?? 'tests/checkout.e2e.ts', line: spec.line ?? 5, column: 3 },
    agent: spec.agent ?? 'default',
    metrics: {
      modelCalls: spec.calls ?? 0,
      actionSteps: spec.actionSteps ?? 0,
      observationBytes: spec.observationBytes ?? 0,
      contextBytes: 0,
      ledgerBytes: 0,
    },
  };
  if (spec.calls > 0) {
    const m = MODELS[spec.model ?? 'big'];
    step.model = {
      ...m,
      endpoint: spec.model === 'local' ? 'local' : 'provider-default',
      adapterVersion: '1',
      policyVersion: '1',
      calls: spec.calls,
      tokenAccounting: 'provider',
      peakTokensPerCall: Math.ceil((spec.inTok ?? 0) / spec.calls),
      inputTokens: spec.inTok ?? 0,
      outputTokens: spec.outTok ?? 0,
      ...(spec.cacheReadTokens !== undefined ? { cacheReadTokens: spec.cacheReadTokens } : {}),
      ...(spec.cacheWriteTokens !== undefined ? { cacheWriteTokens: spec.cacheWriteTokens } : {}),
      ...(spec.costUsd !== undefined ? { estimatedCostUsd: spec.costUsd } : {}),
    };
  }
  if (spec.api === 'agent.assert') {
    // e2e records the screen it judged and why, for every assert verdict.
    step.observationRevision = `rev-${index}`;
    step.explanation = 'The invoice preview lists a prorated line item.';
  }
  if (spec.cache) {
    step.cache = { replayedActions: 0, totalActions: spec.actionSteps ?? 0, ...spec.cache };
  }
  return step;
}

/**
 * tests: [{ title, file?, attempts: [[stepSpec...], ...] }]
 * opts: { run: number, ci?: boolean }
 */
export function makeReport(tests, opts) {
  const report = structuredClone(base);
  const run = report.run;
  const day = String(1 + opts.run).padStart(2, '0');
  run.id = uuid7(`run-${opts.run}`);
  run.startedAt = `2026-12-${day}T10:00:00.000Z`;
  run.finishedAt = `2026-12-${day}T10:05:00.000Z`;
  run.environment.ci = opts.ci ?? false;
  const template = base.run.results[0];
  run.results = tests.map((t, ti) => {
    const file = t.file ?? 'tests/checkout.e2e.ts';
    return {
      ...structuredClone(template),
      id: hex(`${opts.run}-${ti}`, 64),
      testId: `${file}::${encodeURIComponent(t.title)}`,
      declarationIndex: ti,
      titlePath: [t.title],
      file,
      source: { file, line: 3 + ti * 10, column: 1 },
      status: 'passed',
      attempts: t.attempts.map((specs, ai) => ({
        ...structuredClone(template.attempts[0]),
        id: uuid7(`att-${opts.run}-${ti}-${ai}`),
        index: ai,
        status: ai < t.attempts.length - 1 ? 'failed' : 'passed',
        startedAt: run.startedAt,
        steps: specs.map((s, si) => agentStep({ file, ...s }, si, run.startedAt, `step-${opts.run}-${ti}-${ai}`)),
      })),
    };
  });
  let tokens = 0;
  let costUsd = 0;
  for (const r of run.results) for (const a of r.attempts) for (const s of a.steps) {
    if (s.model) {
      tokens += s.model.inputTokens + s.model.outputTokens;
      costUsd += s.model.estimatedCostUsd ?? 0;
    }
  }
  run.usage.modelTokens = tokens;
  if (costUsd) run.usage.estimatedCostUsd = costUsd;
  run.summary = { ...run.summary, discovered: tests.length, selected: tests.length, executed: tests.length, passed: tests.length };
  return validate(report);
}

/** The scenario the tests and the demo share: five nightly runs of a small suite with typical leaks. */
export function scenario() {
  const replayed = { api: 'agent.act', label: 'open the billing settings', line: 4, calls: 0, cache: { mode: 'self-finalized', write: 'kept', replayedActions: 3, totalActions: 3 }, actionSteps: 3 };
  const reports = [];
  for (let run = 0; run < 5; run++) {
    const churnMiss = run !== 2; // replays once in five runs
    reports.push(
      makeReport(
        [
          {
            title: 'pays with a test card',
            attempts: [
              [
                replayed,
                churnMiss
                  ? { api: 'agent.act', label: 'pay with the test card 4242 4242 4242 4242', line: 8, model: 'big', calls: 6, inTok: 42000, outTok: 900, costUsd: 0.31, actionSteps: 5, observationBytes: 30000, cache: { mode: 'missed', reason: 'target-not-found', write: 'saved' } }
                  : { api: 'agent.act', label: 'pay with the test card 4242 4242 4242 4242', line: 8, calls: 0, actionSteps: 5, cache: { mode: 'self-finalized', write: 'kept', replayedActions: 5, totalActions: 5 } },
                { api: 'agent.assert', label: 'the invoice preview shows a prorated amount', line: 9, model: 'big', calls: 1, inTok: 9000, outTok: 120, costUsd: 0.08 },
              ],
            ],
          },
          {
            title: 'imports a CSV of 200 contacts',
            file: 'tests/import.e2e.ts',
            attempts: [
              [{ api: 'agent.act', label: 'import contacts.csv and map every column', line: 6, model: 'big', calls: 14, inTok: 120000, outTok: 2500, costUsd: 0.62, actionSteps: 55, observationBytes: 400000, cache: { mode: 'missed', reason: 'truncated', write: 'not-written' } }],
            ],
          },
          {
            title: 'books a flight',
            file: 'tests/booking.e2e.ts',
            attempts: [
              [{ api: 'agent.act', label: 'pick the cheapest departure next Tuesday', line: 5, model: 'small', calls: 4, inTok: 60000, outTok: 400, costUsd: 0.02, actionSteps: 3, observationBytes: 240000, cache: { mode: 'missed', reason: 'gap', derived: 'date', write: 'saved' } }],
            ],
          },
          {
            title: 'dismisses the cookie banner',
            file: 'tests/home.e2e.ts',
            attempts: [
              [{ api: 'agent.act', label: 'close any banner on the page', line: 4, model: 'small', calls: 2, inTok: 6000, outTok: 80, costUsd: 0.004, actionSteps: 1, cache: { mode: 'missed', reason: 'no-entry', write: 'no-change' } }],
            ],
          },
          {
            title: 'summarizes the dashboard',
            file: 'tests/dashboard.e2e.ts',
            // The last run retries once: the retry runs every step live.
            attempts:
              run === 4
                ? [
                    [{ api: 'agent.extract', label: 'the revenue figure in the header', line: 7, model: 'local', calls: 1, inTok: 5000, outTok: 50, status: 'failed' }],
                    [{ api: 'agent.extract', label: 'the revenue figure in the header', line: 7, model: 'local', calls: 1, inTok: 5000, outTok: 50 }],
                  ]
                : [[{ api: 'agent.extract', label: 'the revenue figure in the header', line: 7, model: 'local', calls: 1, inTok: 5000, outTok: 50 }]],
          },
        ],
        { run, ci: run === 4 },
      ),
    );
  }
  return reports;
}
