import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discoverGitRepos, getSymbolHistory } from '../src/core/git-analyzer.js';
import { installPostCommitHook, removePostCommitHook } from '../src/core/git-hook.js';
import { syncWhyBase } from '../src/core/store.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('multi-repo workspace auto-discovers child repos, merges hotspots, and installs hooks', async () => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-multi-'));
  try {
    const svcA = path.join(workspace, 'service-a');
    const svcB = path.join(workspace, 'service-b');
    await fs.mkdir(path.join(svcA, 'src'), { recursive: true });
    await fs.mkdir(path.join(svcB, 'src'), { recursive: true });

    // Repo A with bug fix commit
    git(svcA, ['init']);
    git(svcA, ['config', 'user.email', 'test@whybase.local']);
    git(svcA, ['config', 'user.name', 'WhyBase Test']);
    await fs.writeFile(path.join(svcA, 'src', 'pay.ts'), 'export const LOCK = true;\n', 'utf-8');
    git(svcA, ['add', '.']);
    git(svcA, ['commit', '-m', 'fix: prevent double payment race']);

    // Repo B with feature commit
    git(svcB, ['init']);
    git(svcB, ['config', 'user.email', 'test@whybase.local']);
    git(svcB, ['config', 'user.name', 'WhyBase Test']);
    await fs.writeFile(path.join(svcB, 'src', 'server.ts'), 'export const PORT = 3000;\n', 'utf-8');
    git(svcB, ['add', '.']);
    git(svcB, ['commit', '-m', 'feat: initial server']);

    const discovered = await discoverGitRepos(workspace);
    assert.equal(discovered.length, 2);

    const graph = await syncWhyBase(workspace);
    assert.equal(graph.reposScanned, 2);
    assert.equal(graph.totalCommitsScanned, 2);
    assert.equal(graph.totalFilesIndexed, 2);
    assert.ok(graph.hotspots.some((h) => h.path === 'service-a/src/pay.ts'));
    assert.equal(graph.files['service-a/src/pay.ts']?.git?.bugFixes, 1);

    const sym = await getSymbolHistory(workspace, 'service-a/src/pay.ts', 'LOCK');
    assert.equal(sym.length, 1);
    assert.equal(sym[0].isBugFix, true);

    const hookRes = await installPostCommitHook(workspace, 'npx --no-install whybase sync');
    assert.equal(hookRes.installed, true);
    assert.equal(hookRes.hooksInstalled, 2);

    const hookA = await fs.readFile(path.join(svcA, '.git', 'hooks', 'post-commit'), 'utf-8');
    const hookB = await fs.readFile(path.join(svcB, '.git', 'hooks', 'post-commit'), 'utf-8');
    assert.ok(hookA.includes('WHYBASE POST-COMMIT HOOK'));
    assert.ok(hookB.includes('WHYBASE POST-COMMIT HOOK'));

    const removed = await removePostCommitHook(workspace);
    assert.equal(removed, true);
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
  }
});
