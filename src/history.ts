import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { stepKey } from './extract.js';
import type { StepRecord } from './types.js';

/**
 * History is JSON Lines, one StepRecord per line, so runs append cheaply and
 * CI jobs can concatenate files from several shards or restore one from a cache.
 */
export async function readHistory(path: string): Promise<StepRecord[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const out: StepRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const r = JSON.parse(line) as StepRecord;
      // Re-key so history from before a change to stepKey keeps counting toward the same step.
      out.push({ ...r, key: stepKey(r, r.api, r.label) });
    } catch {
      // A torn last line from an interrupted write must not lose the rest of the history.
    }
  }
  return out;
}

/** Keep the newest `maxRuns` runs. Returns the records that remain. */
export function pruneRuns(records: readonly StepRecord[], maxRuns: number): StepRecord[] {
  const starts = new Map<string, string>();
  for (const r of records) if (!starts.has(r.runId)) starts.set(r.runId, r.runStartedAt);
  if (starts.size <= maxRuns) return [...records];
  const keep = new Set(
    [...starts.entries()]
      .sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0))
      .slice(0, maxRuns)
      .map(([id]) => id),
  );
  return records.filter((r) => keep.has(r.runId));
}

/** Append this run, replacing any earlier copy of the same run id (a rerun of a reporter), and prune. */
export async function appendRun(
  path: string,
  run: readonly StepRecord[],
  maxRuns: number,
): Promise<StepRecord[]> {
  const existing = await readHistory(path);
  const runIds = new Set(run.map((r) => r.runId));
  const merged = pruneRuns([...existing.filter((r) => !runIds.has(r.runId)), ...run], maxRuns);
  await mkdir(dirname(path), { recursive: true });
  if (merged.length === existing.length + run.length && runIds.size > 0 && !existing.some((r) => runIds.has(r.runId))) {
    await appendFile(path, run.map((r) => JSON.stringify(r)).join('\n') + (run.length ? '\n' : ''));
  } else {
    await writeFile(path, merged.map((r) => JSON.stringify(r)).join('\n') + (merged.length ? '\n' : ''));
  }
  return merged;
}
