/**
 * Minimal structural views of e2e's report-1 document. Only the fields this
 * package reads are declared, so newer e2e releases that add fields keep
 * working. See `node_modules/e2e/schema/report-v1.schema.json`.
 */

export interface ReportSource {
  file: string;
  line: number;
  column: number;
}

export interface StepModel {
  provider: string;
  model: string;
  /** `local` for a model served on this machine, which costs nothing per token. */
  endpoint?: string;
  calls: number;
  tokenAccounting?: 'provider' | 'adapter-upper-bound';
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimatedCostUsd?: number;
}

export type CacheMode = 'self-finalized' | 'agent-concluded' | 'missed';

export type CacheReason =
  | 'retry'
  | 'no-entry'
  | 'invalid-entry'
  | 'truncated'
  | 'wrong-context'
  | 'gap'
  | 'target-not-found'
  | 'target-ambiguous'
  | 'viewport-changed'
  | 'action-failed'
  | 'action-uncertain'
  | 'end-mismatch';

export type CacheWrite = 'saved' | 'kept' | 'unconfirmed' | 'evicted' | 'no-change' | 'not-written';

export interface StepCache {
  mode: CacheMode;
  reason?: CacheReason;
  write?: CacheWrite;
  derived?: string;
  replayedActions: number;
  totalActions: number;
  detail?: string;
}

export interface StepMetrics {
  modelCalls: number;
  actionSteps: number;
  observationBytes: number;
  contextBytes: number;
  pixelBytes?: number;
}

export interface ReportStepLike {
  id: string;
  index: number;
  kind: string;
  api: string;
  label: string;
  source?: ReportSource;
  status: string;
  durationMs: number;
  agent?: string;
  phase?: string;
  model?: StepModel;
  metrics?: StepMetrics;
  cache?: StepCache;
  visionInput?: boolean;
}

export interface AttemptLike {
  id: string;
  index: number;
  status: string;
  steps: readonly ReportStepLike[];
}

export interface ResultLike {
  id: string;
  testId: string;
  titlePath: readonly string[];
  file: string;
  targetId: string;
  agent?: string;
  repeat?: number;
  status: string;
  attempts: readonly AttemptLike[];
}

export interface SerialMemberLike {
  testId: string;
  steps: readonly ReportStepLike[];
}

export interface SerialAttemptLike {
  id: string;
  index: number;
  cutRetry?: boolean;
  members: readonly SerialMemberLike[];
}

export interface SerialGroupLike {
  file: string;
  titlePath: readonly string[];
  targetId: string;
  agent?: string;
  memberTestIds: readonly string[];
  attempts: readonly SerialAttemptLike[];
}

export interface ReportLike {
  schemaVersion: string;
  run: {
    id: string;
    status: string;
    startedAt: string;
    durationMs?: number;
    runner?: { name: string; version: string };
    environment?: { ci?: boolean };
    vcs?: { commit?: string; branch?: string };
    git?: { commit?: string; branch?: string };
    ci?: Record<string, unknown>;
    results: readonly ResultLike[];
    serialGroups?: readonly SerialGroupLike[];
    usage?: { modelTokens?: number; modelCachedTokens?: number; estimatedCostUsd?: number };
  };
}

/** One agent step from one attempt, flattened. The unit everything else aggregates. */
export interface StepRecord {
  /** Stable across runs: test location + agent + api + instruction. */
  key: string;
  runId: string;
  runStartedAt: string;
  ci: boolean;
  file: string;
  titlePath: readonly string[];
  target: string;
  agent: string;
  api: string;
  label: string;
  line?: number;
  attemptIndex: number;
  status: string;
  durationMs: number;
  provider?: string;
  model?: string;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** From e2e's estimate, or the `pricing` option, or undefined when neither knows the model. */
  costUsd?: number;
  costSource: 'e2e' | 'pricing' | 'local' | 'unknown' | 'none';
  cacheMode?: CacheMode;
  cacheReason?: CacheReason;
  cacheWrite?: CacheWrite;
  cacheDerived?: string;
  /** e2e's note on where replay stopped, such as `at action 1 of 1, tap button "Save"`. */
  cacheDetail?: string;
  actionSteps: number;
  observationBytes: number;
  vision: boolean;
}

/** USD per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Price of prompt-cache reads; defaults to `input`. */
  cachedInput?: number;
  /** Price of prompt-cache writes; defaults to `input`. Anthropic bills 1.25× input for 5-minute writes. */
  cacheWrite?: number;
}

/** Keyed by `provider/model` or bare `model`. */
export type Pricing = Readonly<Record<string, ModelPrice>>;
