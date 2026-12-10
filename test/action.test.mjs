// Runs the GitHub Action's post-run script with a stub `gh` on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../action/finish.sh', import.meta.url));

async function finish({ env = {}, report = true, costUsd = 1.5, existingComment = '' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-cost-action-'));
  const log = join(dir, 'gh.log');
  // A GET lists the comments; the stub answers with the id the --jq filter would pick.
  await writeFile(join(dir, 'gh'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\ncase "$*" in *--jq*) echo "${existingComment}";; esac\n`);
  await chmod(join(dir, 'gh'), 0o755);
  if (report) {
    await writeFile(join(dir, 'cost-report.md'), '# e2e AI cost report\n');
    await writeFile(join(dir, 'cost-report.json'), JSON.stringify({ run: { costUsd } }));
  }
  const summary = join(dir, 'summary.md');
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      OUTPUT_DIR: dir,
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_STEP_SUMMARY: summary,
      COMMENT: 'true',
      BUDGET_USD: '',
      PR_NUMBER: '',
      E2E_EXIT: '0',
      ...env,
    },
  });
  const read = (p) => readFile(p, 'utf8').catch(() => '');
  return { code: r.status, out: r.stdout + r.stderr, gh: await read(log), summary: await read(summary) };
}

test('action: posts one comment on a pull request, then updates it', async () => {
  const first = await finish({ env: { PR_NUMBER: '7' } });
  assert.equal(first.code, 0);
  assert.match(first.gh, /repos\/acme\/shop\/issues\/7\/comments -f body=<!-- e2e-cost -->\n# e2e AI cost report/);
  assert.match(first.summary, /# e2e AI cost report/);
  const again = await finish({ env: { PR_NUMBER: '7' }, existingComment: '42' });
  assert.match(again.gh, /-X PATCH repos\/acme\/shop\/issues\/comments\/42 -f body=/);
});

test('action: no comment outside a pull request or when turned off', async () => {
  assert.equal((await finish()).gh, '');
  assert.equal((await finish({ env: { PR_NUMBER: '7', COMMENT: 'false' } })).gh, '');
});

test('action: fails over budget, and otherwise keeps e2e\'s exit code', async () => {
  const over = await finish({ env: { BUDGET_USD: '1' } });
  assert.equal(over.code, 1);
  assert.match(over.out, /::error::.*\$1\.50.*\$1 budget/);
  assert.equal((await finish({ env: { BUDGET_USD: '2' } })).code, 0);
  assert.equal((await finish({ env: { BUDGET_USD: '2', E2E_EXIT: '3' } })).code, 3);
  assert.equal((await finish({ env: { BUDGET_USD: 'two' } })).code, 1);
});

test('action: a missing report warns and keeps e2e\'s exit code', async () => {
  const r = await finish({ report: false, env: { E2E_EXIT: '1', PR_NUMBER: '7' } });
  assert.equal(r.code, 1);
  assert.match(r.out, /::warning::.*costReporter\(\)/);
  assert.equal(r.gh, '');
});

test('action: a key gives each matrix job its own comment', async () => {
  const r = await finish({ env: { PR_NUMBER: '7', KEY: 'chromium' } });
  assert.match(r.gh, /startswith\("<!-- e2e-cost:chromium -->"\)/);
  assert.match(r.gh, /-f body=<!-- e2e-cost:chromium -->\n\*\*chromium\*\*\n\n# e2e AI cost report/);
  assert.match((await finish({ env: { PR_NUMBER: '7' } })).gh, /startswith\("<!-- e2e-cost -->"\)/);
});
