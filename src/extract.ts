import { createHash } from 'node:crypto';
import type { Pricing, ReportLike, ReportStepLike, StepModel, StepRecord } from './types.js';

interface Owner {
  file: string;
  titlePath: readonly string[];
  target: string;
  agent: string;
}

/**
 * A stable identity for one agent step across runs. Line numbers are left out so edits above a step don't reset its history,
 * and every word holding a digit (counters, timestamps, ISO dates, UUIDs, hex IDs) becomes `#`, so `order ${Date.now()}` keeps one key.
 */
export function stepKey(owner: Owner, api: string, label: string): string {
  // ponytail: an ID made only of letters (rare) still changes the key.
  const stable = label.replace(/\b(?=[\w-]*\d)[\w-]+/g, '#');
  return createHash('sha256')
    .update(JSON.stringify([owner.file, owner.titlePath, owner.target, owner.agent, api, stable]))
    .digest('hex')
    .slice(0, 16);
}

export function priceFor(model: StepModel, pricing: Pricing | undefined): number | undefined {
  if (!pricing) return undefined;
  const price = pricing[`${model.provider}/${model.model}`] ?? pricing[model.model];
  if (!price) return undefined;
  // e2e's inputTokens is the total: fresh input plus prompt-cache reads and writes.
  const cached = Math.min(model.cacheReadTokens ?? 0, model.inputTokens);
  const written = Math.min(model.cacheWriteTokens ?? 0, model.inputTokens - cached);
  const fresh = model.inputTokens - cached - written;
  return (
    (fresh * price.input +
      cached * (price.cachedInput ?? price.input) +
      written * (price.cacheWrite ?? price.input) +
      model.outputTokens * price.output) /
    1_000_000
  );
}

function isAgentStep(step: ReportStepLike): boolean {
  return step.kind === 'agent' || step.model !== undefined || step.cache !== undefined;
}

function toRecord(
  report: ReportLike,
  owner: Owner,
  step: ReportStepLike,
  attemptIndex: number,
  pricing: Pricing | undefined,
): StepRecord {
  const m = step.model;
  let costUsd: number | undefined;
  let costSource: StepRecord['costSource'] = 'none';
  if (m) {
    // A configured price wins over e2e's estimate, so teams with negotiated rates see their own numbers.
    const priced = priceFor(m, pricing);
    if (priced !== undefined) {
      costUsd = priced;
      costSource = 'pricing';
    } else if (m.estimatedCostUsd !== undefined) {
      costUsd = m.estimatedCostUsd;
      costSource = 'e2e';
    } else if (m.endpoint === 'local') {
      costUsd = 0;
      costSource = 'local';
    } else {
      costSource = 'unknown';
    }
  } else {
    costUsd = 0;
  }
  const agent = step.agent ?? owner.agent;
  return {
    key: stepKey({ ...owner, agent }, step.api, step.label),
    runId: report.run.id,
    runStartedAt: report.run.startedAt,
    ci: isCi(report),
    file: owner.file,
    titlePath: owner.titlePath,
    target: owner.target,
    agent,
    api: step.api,
    label: step.label,
    line: step.source?.line,
    attemptIndex,
    status: step.status,
    durationMs: step.durationMs,
    provider: m?.provider,
    model: m?.model,
    modelCalls: m?.calls ?? step.metrics?.modelCalls ?? 0,
    inputTokens: m?.inputTokens ?? 0,
    outputTokens: m?.outputTokens ?? 0,
    cacheReadTokens: m?.cacheReadTokens ?? 0,
    costUsd,
    costSource,
    cacheMode: step.cache?.mode,
    cacheReason: step.cache?.reason,
    cacheWrite: step.cache?.write,
    cacheDerived: step.cache?.derived,
    cacheDetail: step.cache?.detail,
    actionSteps: step.metrics?.actionSteps ?? 0,
    observationBytes: step.metrics?.observationBytes ?? 0,
    vision: step.visionInput === true,
  };
}

export function isCi(report: ReportLike): boolean {
  const run = report.run;
  return run.environment?.ci === true || (run.ci !== undefined && run.ci !== null);
}

/** Every agent step of every attempt in the report, retries included: retries cost money too. */
export function extractSteps(report: ReportLike, pricing?: Pricing): StepRecord[] {
  if (!report || typeof report !== 'object' || !report.run) {
    throw new Error('not an e2e report: expected { schemaVersion, run }');
  }
  if (typeof report.schemaVersion === 'string' && !report.schemaVersion.startsWith('report-1')) {
    throw new Error(`unsupported report schema "${report.schemaVersion}"; e2e-cost reads report-1`);
  }
  const out: StepRecord[] = [];
  for (const result of report.run.results ?? []) {
    const owner: Owner = {
      file: result.file,
      titlePath: result.titlePath,
      target: result.targetId,
      agent: result.agent ?? 'default',
    };
    for (const attempt of result.attempts ?? []) {
      for (const step of attempt.steps ?? []) {
        if (isAgentStep(step)) out.push(toRecord(report, owner, step, attempt.index, pricing));
      }
    }
  }
  // Serial members' titles live on their result records, which hold no attempts of their own.
  const titles = new Map<string, readonly string[]>();
  for (const result of report.run.results ?? []) titles.set(result.testId, result.titlePath);
  for (const group of report.run.serialGroups ?? []) {
    for (const attempt of group.attempts ?? []) {
      if (attempt.cutRetry === true) continue;
      for (const member of attempt.members ?? []) {
        const owner: Owner = {
          file: group.file,
          titlePath: titles.get(member.testId) ?? [...group.titlePath, member.testId],
          target: group.targetId,
          agent: group.agent ?? 'default',
        };
        for (const step of member.steps ?? []) {
          if (isAgentStep(step)) out.push(toRecord(report, owner, step, attempt.index, pricing));
        }
      }
    }
  }
  return out;
}
