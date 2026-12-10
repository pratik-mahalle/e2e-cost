import { isAbsolute, join } from 'node:path';
import type { FinishedRun, Reporter, ReportFile } from 'e2e';
import { analyze, type AnalyzeOptions, type Analysis } from './analyze.js';
import { extractSteps } from './extract.js';
import { appendRun, readHistory } from './history.js';
import { renderMarkdown, summaryRows, usd } from './render.js';
import type { Pricing, ReportLike, StepRecord } from './types.js';

export interface CostReporterOptions extends AnalyzeOptions {
  /** Where to keep per-step history across runs (JSON Lines). Default `<output>/cost-history.jsonl`. `false` disables history. */
  history?: string | false;
  /** How many runs of history to keep. Default 50. */
  maxRuns?: number;
  /** Your own prices in USD per million tokens, keyed `provider/model` or `model`. Overrides e2e's estimate. */
  pricing?: Pricing;
  /** Markdown report path, from the project root. Default `<output>/cost-report.md`. `false` skips it. */
  markdown?: string | false;
  /** JSON analysis path. Default `<output>/cost-report.json`. `false` skips it. */
  json?: string | false;
  /**
   * Print a warning row when this run's cost goes over this many USD. It can't fail the run: e2e ignores reporters
   * for the exit code. To fail CI, use the GitHub Action's `budget-usd` or `e2e-cost analyze --budget`.
   */
  budgetUsd?: number;
  /** Rows of each table in the Markdown report. Default 10. */
  maxRows?: number;
}

/**
 * An e2e reporter that tracks AI spend per test and step, the replay cache's
 * hit rate, and ranks fixes by what they would save.
 *
 * ```ts
 * import { costReporter } from 'e2e-cost';
 * export default defineConfig({ reporters: ['list', costReporter({ runsPerDay: 30 })] });
 * ```
 */
export function costReporter(options: CostReporterOptions = {}): Reporter {
  // Workers load the config too, so construction does nothing; all work happens in the hooks.
  // Keyed by run id: under --watch one reporter sees every run.
  let computed: { runId: string; analysis: Analysis; records: StepRecord[] } | undefined;
  let historyError: string | undefined;

  const resolve = (run: FinishedRun, path: string) => (isAbsolute(path) ? path : join(run.projectRoot, path));
  const outPath = (run: FinishedRun, option: string | false | undefined, name: string): string | undefined =>
    option === false ? undefined : option ? resolve(run, option) : join(run.outputDir, name);

  async function compute(run: FinishedRun) {
    const runId = (run.report as unknown as ReportLike).run.id;
    if (computed?.runId === runId) return computed;
    historyError = undefined;
    const records = extractSteps(run.report as unknown as ReportLike, options.pricing);
    let history: StepRecord[] = [];
    const historyPath = outPath(run, options.history, 'cost-history.jsonl');
    if (historyPath) {
      try {
        history = await appendRun(historyPath, records, options.maxRuns ?? 50);
      } catch (error) {
        historyError = `history not updated: ${(error as Error).message}`;
        history = await readHistory(historyPath).catch(() => []);
      }
    }
    computed = { runId, analysis: analyze(records, history, options), records };
    return computed;
  }

  return {
    name: 'e2e-cost',

    async reportFiles(run: FinishedRun): Promise<readonly ReportFile[]> {
      const { analysis } = await compute(run);
      const files: ReportFile[] = [];
      const md = outPath(run, options.markdown, 'cost-report.md');
      if (md) files.push({ path: md, content: renderMarkdown(analysis, { maxRows: options.maxRows }), label: 'Cost report' });
      const json = outPath(run, options.json, 'cost-report.json');
      if (json) files.push({ path: json, content: `${JSON.stringify(analysis, null, 2)}\n` });
      return files;
    },

    async onRunFinished(run: FinishedRun) {
      const { analysis } = await compute(run);
      // reportFiles already labels the Markdown path, so it isn't repeated here.
      const rows = summaryRows(analysis);
      if (options.budgetUsd !== undefined && analysis.run.costUsd > options.budgetUsd) {
        rows.push({ label: 'Over budget', text: `${usd(analysis.run.costUsd)} > ${usd(options.budgetUsd)} budget` });
      }
      if (historyError) rows.push({ label: 'e2e-cost', text: historyError });
      return rows;
    },
  };
}
