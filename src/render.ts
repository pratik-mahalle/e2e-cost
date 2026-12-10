import type { Analysis, Recommendation } from './analyze.js';

export function usd(n: number | undefined): string {
  if (n === undefined) return '—';
  if (n === 0) return '$0';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function signed(n: number): string {
  return `${n < 0 ? '−' : '+'}${usd(Math.abs(n))}`;
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function pct(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : '—';
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function short(s: string, max = 60): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Rows for e2e's terminal summary: label → text. */
export function summaryRows(a: Analysis, reportPath?: string): { label: string; text: string }[] {
  const r = a.run;
  const acts = r.cache.replayed + r.cache.handedOff + r.cache.missed + r.cache.uncached;
  const rows = [
    {
      label: 'AI cost',
      text:
        `${usd(r.costUsd)} this run · ~${usd(a.projectedMonthlyUsd)}/month at ${a.runsPerDay}/day` +
        (r.unpricedSteps ? ` · ${r.unpricedSteps} step(s) unpriced` : ''),
    },
  ];
  if (acts) {
    rows.push({ label: 'Act replay', text: `${pct(r.cache.replayed, acts)} replayed (${r.cache.replayed}/${acts} agent.act steps)` });
  }
  const top = a.recommendations[0];
  if (top) {
    const saving = top.monthlySavingsUsd !== undefined ? ` (save ~${usd(top.monthlySavingsUsd)}/mo)` : '';
    rows.push({ label: 'Top leak', text: `${short(top.title, 80)}${saving}${top.where ? ` ${top.where}` : ''}` });
  }
  if (reportPath) rows.push({ label: 'Cost report', text: reportPath });
  return rows;
}

function recLine(rec: Recommendation, i: number): string {
  const money: string[] = [];
  if (rec.monthlyCostUsd !== undefined) money.push(`costs ~${usd(rec.monthlyCostUsd)}/mo`);
  if (rec.monthlySavingsUsd !== undefined) money.push(`**save ~${usd(rec.monthlySavingsUsd)}/mo**`);
  return [
    `### ${i + 1}. ${rec.title}`,
    '',
    `\`${rec.severity}\`${rec.where ? ` · \`${rec.where}\`` : ''}${money.length ? ` · ${money.join(' · ')}` : ''}`,
    '',
    `**Why:** ${rec.why}`,
    '',
    `**Fix:** ${rec.fix}`,
    '',
  ].join('\n');
}

export function renderMarkdown(a: Analysis, options: { maxRows?: number } = {}): string {
  const max = options.maxRows ?? 10;
  const r = a.run;
  const acts = r.cache.replayed + r.cache.handedOff + r.cache.missed + r.cache.uncached;
  const lines: string[] = [];
  lines.push('# e2e AI cost report', '');
  lines.push(
    `Run \`${r.runId}\`${r.startedAt ? ` · ${r.startedAt}` : ''}${r.ci ? ' · CI' : ''} · history: ${a.historyRuns} run(s)`,
    '',
  );
  if (a.historyRuns < a.minRuns) {
    lines.push(
      `> Checks for cache churn, a wrong starting screen and changing instructions start after ${a.minRuns} runs of history (you have ${a.historyRuns}).`,
      '',
    );
  }
  lines.push('| | |', '| --- | --- |');
  lines.push(`| Cost this run | **${usd(r.costUsd)}**${r.unpricedSteps ? ` (+ ${r.unpricedSteps} unpriced step(s))` : ''} |`);
  lines.push(`| Projected monthly | **${usd(a.projectedMonthlyUsd)}** at ${a.runsPerDay} run(s)/day |`);
  lines.push(`| Model calls | ${r.modelCalls} |`);
  lines.push(
    `| Tokens | ${tokens(r.inputTokens)} in${r.cacheReadTokens ? ` (${pct(r.cacheReadTokens, r.inputTokens)} prompt-cached)` : ''} · ${tokens(r.outputTokens)} out |`,
  );
  if (acts) {
    lines.push(
      `| agent.act replay | ${pct(r.cache.replayed, acts)} replayed · ${r.cache.handedOff} handed off · ${r.cache.missed} missed${r.cache.uncached ? ` · ${r.cache.uncached} cache off` : ''} |`,
    );
  }
  if (r.retryCostUsd > 0) lines.push(`| Spent on retries | ${usd(r.retryCostUsd)} (${pct(r.retryCostUsd, r.costUsd)}) |`);
  lines.push('');

  const change = a.change;
  if (change && !change.steps.length) {
    lines.push('## Cost change', '', `No step costs more or less than in the last ${change.baselineRuns} run(s).`, '');
  } else if (change) {
    // Name the step that moved the total the most in the total's direction.
    const top = change.steps.find((s) => Math.sign(s.monthlyDeltaUsd) === Math.sign(change.monthlyDeltaUsd));
    lines.push('## Cost change', '');
    lines.push(
      `**${signed(change.monthlyDeltaUsd)}/mo** vs the average of the last ${change.baselineRuns} run(s)${top ? `, mostly \`${cell(top.where)}\` (${top.status})` : ''}.`,
      '',
    );
    lines.push('| Step | Change | This run | Usual | Per month |', '| --- | --- | ---: | ---: | ---: |');
    for (const s of change.steps.slice(0, max)) {
      lines.push(
        `| \`${s.api}\` ${cell(short(s.label))} <br><sub>\`${cell(s.where)}\`</sub> | ${s.status} | ${usd(s.runUsd)} | ${usd(s.usualUsd)} | ${signed(s.monthlyDeltaUsd)} |`,
      );
    }
    lines.push(
      '',
      '<sub>Usual: the average over earlier runs with the same cache outcome (replayed or live), so a chance replay miss is not a change. A step that always replayed and now runs live is.</sub>',
      '',
    );
  }

  lines.push(`## Fixes, ranked by savings (${a.recommendations.length})`, '');
  if (a.recommendations.length === 0) {
    lines.push(
      a.historyRuns < a.minRuns ? 'Nothing stands out yet.' : 'Nothing stands out. Your agent steps replay well.',
      '',
    );
  } else {
    a.recommendations.slice(0, max).forEach((rec, i) => lines.push(recLine(rec, i)));
    if (a.recommendations.length > max) lines.push(`…and ${a.recommendations.length - max} more in cost-report.json.`, '');
  }

  const byApi = Object.entries(r.costByApi).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]);
  const byModel = Object.entries(r.costByModel).sort((x, y) => y[1] - x[1]);
  if (byApi.length || byModel.length) {
    lines.push('## Where the money goes', '');
    lines.push('| Kind | Cost | Share |', '| --- | ---: | ---: |');
    for (const [api, v] of byApi) lines.push(`| \`${api}\` | ${usd(v)} | ${pct(v, r.costUsd)} |`);
    for (const [model, v] of byModel) lines.push(`| model \`${cell(model)}\` | ${usd(v)} | ${pct(v, r.costUsd)} |`);
    lines.push('');
  }

  if (a.topTests.length) {
    lines.push('## Most expensive tests', '');
    lines.push('| Test | Cost | Calls | Agent steps |', '| --- | ---: | ---: | ---: |');
    for (const t of a.topTests.slice(0, max)) {
      lines.push(`| ${cell(short(t.title, 70))} <br><sub>\`${cell(t.file)}\` · ${cell(t.target)}</sub> | ${usd(t.costUsd)} | ${t.modelCalls} | ${t.steps} |`);
    }
    lines.push('');
  }

  if (a.topSteps.length) {
    lines.push('## Most expensive steps (average per run)', '');
    lines.push('| Step | Avg/run | Calls/exec | Miss rate | Runs |', '| --- | ---: | ---: | ---: | ---: |');
    for (const s of a.topSteps.slice(0, max)) {
      const loc = s.line ? `${s.file}:${s.line}` : s.file;
      lines.push(
        `| \`${s.api}\` ${cell(short(s.label))} <br><sub>\`${cell(loc)}\`</sub> | ${usd(s.avgCostPerRunUsd)} | ${s.avgCallsPerExecution.toFixed(1)} | ${s.missRate === undefined ? '—' : pct(s.missRate, 1)} | ${s.runs} |`,
      );
    }
    lines.push('');
  }
  lines.push('<sub>Costs are e2e\'s estimates unless you passed `pricing`. Generated by e2e-cost.</sub>', '');
  return lines.join('\n');
}
