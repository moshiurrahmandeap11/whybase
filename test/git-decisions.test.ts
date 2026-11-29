import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getGuardrailsForPath, recordDecision } from '../src/core/decisions.js';
import { analyzeGitHistory } from '../src/core/git-analyzer.js';
import { syncWhyBase } from '../src/core/store.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('analyzeGitHistory scores bug fixes and syncWhyBase persists graph + decisions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-git-'));
  try {
    git(tmpDir, ['init']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);

    await fs.mkdir(path.join(tmpDir, 'src', 'billing'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'billing', 'pay.ts'), 'export const v = 1;\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'src', 'index.ts'), 'import "./billing/pay.js";\n', 'utf-8');
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'feat: initial billing module']);

    await fs.writeFile(
      path.join(tmpDir, 'src', 'billing', 'pay.ts'),
      'export const v = 2; // idempotency lock\n',
      'utf-8'
    );
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'fix: prevent double charge race condition']);

    const gitOut = await analyzeGitHistory(tmpDir);
    assert.equal(gitOut.totalCommitsScanned, 2);
    const payStats = gitOut.fileStats['src/billing/pay.ts'];
    assert.equal(payStats.commits, 2);
    assert.equal(payStats.bugFixes, 1);
    assert.ok(payStats.fragileScore >= 4);
    assert.equal(payStats.coChangedWith['src/index.ts'], 1);

    const decision = await recordDecision(tmpDir, {
      title: 'Payment idempotency lock',
      context: 'Double submit caused duplicate charges under slow 3G.',
      rule: 'Always acquire Redis/DB lock before charging.',
      paths: ['src/billing'],
    });
    assert.ok(decision.id.startsWith('001-'));

    const scopedBilling = await getGuardrailsForPath(tmpDir, 'src/billing/pay.ts');
    assert.equal(scopedBilling.decisions.length, 1);

    const scopedOther = await getGuardrailsForPath(tmpDir, 'src/other.ts');
    assert.equal(scopedOther.decisions.length, 0);

    const graph = await syncWhyBase(tmpDir);
    assert.equal(graph.totalFilesIndexed, 2);
    assert.ok(graph.hotspots.some((h) => h.path === 'src/billing/pay.ts'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
