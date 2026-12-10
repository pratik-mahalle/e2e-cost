// Stands in for `npx e2e run` in CI's self-test of action.yml: one run of the fixture scenario through the real
// reporter, writing what e2e would. No browser or model needed.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { costReporter } from '../dist/index.js';
import { scenario } from './fixtures.mjs';

const reports = scenario();
// Cycle through the scenario's runs so main's history fills up and a pull request has something to compare with.
const report = reports[Number(process.env.GITHUB_RUN_NUMBER ?? 0) % reports.length];
const run = { report, projectRoot: process.cwd(), outputDir: join(process.cwd(), '.e2e') };
for (const file of await costReporter({ runsPerDay: 30 }).reportFiles(run, new AbortController().signal)) {
  await mkdir(dirname(file.path), { recursive: true });
  await writeFile(file.path, file.content);
}
