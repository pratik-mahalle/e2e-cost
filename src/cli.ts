#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { analyze } from './analyze.js';
import { extractSteps } from './extract.js';
import { appendRun, readHistory } from './history.js';
import { renderMarkdown, summaryRows, usd } from './render.js';
import type { Pricing, ReportLike, StepRecord } from './types.js';

const HELP = `e2e-cost: AI cost and replay-cache analytics for e2e runs

Usage:
  e2e-cost analyze [report.json ...] [options]

With several reports (for example, downloaded from CI runs), the newest is
the current run and the others are its history.

Options:
  --history <file>      Read (and with --save, append to) a JSON Lines history
  --save                Append the current run to --history
  --runs-per-day <n>    Suite runs per day, for the monthly projection (default 1)
  --pricing <file>      JSON of USD per million tokens: {"provider/model": {"input": 3, "output": 15}}
  --budget <usd>        Exit 1 when the current run costs more than this
  --format <md|json|summary>  Output on stdout (default md)
  --out <file>          Write the output to a file instead of stdout
  -h, --help            Show this help
`;

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      history: { type: 'string' },
      save: { type: 'boolean', default: false },
      'runs-per-day': { type: 'string' },
      pricing: { type: 'string' },
      budget: { type: 'string' },
      format: { type: 'string', default: 'md' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...files] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }
  if (command !== 'analyze') {
    process.stderr.write(`unknown command "${command}"\n\n${HELP}`);
    return 2;
  }
  const reportPaths = files.length ? files : ['.e2e/report.json'];
  const pricing = values.pricing ? await readJson<Pricing>(values.pricing) : undefined;

  const runs: StepRecord[][] = [];
  for (const path of reportPaths) {
    try {
      runs.push(extractSteps(await readJson<ReportLike>(path), pricing));
    } catch (error) {
      process.stderr.write(`${path}: ${(error as Error).message}\n`);
      return 2;
    }
  }
  // The newest run is the current one, whatever order the files came in.
  runs.sort((a, b) => ((a[0]?.runStartedAt ?? '') < (b[0]?.runStartedAt ?? '') ? -1 : 1));
  const current = runs.at(-1) ?? [];
  let history = runs.slice(0, -1).flat();
  if (values.history) {
    history = values.save
      ? [...history, ...(await appendRun(values.history, current, 50))]
      : [...history, ...(await readHistory(values.history))];
  }

  const runsPerDay = values['runs-per-day'] ? Number(values['runs-per-day']) : undefined;
  if (runsPerDay !== undefined && !(runsPerDay > 0)) {
    process.stderr.write('--runs-per-day must be a positive number\n');
    return 2;
  }
  const analysis = analyze(current, history, { runsPerDay });

  let output: string;
  switch (values.format) {
    case 'json':
      output = `${JSON.stringify(analysis, null, 2)}\n`;
      break;
    case 'summary':
      output = summaryRows(analysis).map((r) => `${r.label.padStart(12)}  ${r.text}`).join('\n') + '\n';
      break;
    case 'md':
      output = renderMarkdown(analysis);
      break;
    default:
      process.stderr.write(`unknown --format "${values.format}"\n`);
      return 2;
  }
  if (values.out) await writeFile(values.out, output);
  else process.stdout.write(output);

  if (values.budget !== undefined) {
    const budget = Number(values.budget);
    if (analysis.run.costUsd > budget) {
      process.stderr.write(`over budget: ${usd(analysis.run.costUsd)} > ${usd(budget)}\n`);
      return 1;
    }
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`e2e-cost: ${(error as Error).message}\n`);
    process.exit(2);
  },
);
