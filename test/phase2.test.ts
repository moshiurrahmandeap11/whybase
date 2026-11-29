import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncRulesToEditors } from '../src/cli/rules-sync.js';
import { buildAstGraph } from '../src/core/ast-graph.js';
import { recordDecision } from '../src/core/decisions.js';
import { hasWhyBaseHook, installPostCommitHook, removePostCommitHook } from '../src/core/git-hook.js';
import { enrichHotspotsWithOllama } from '../src/core/ollama-enricher.js';
import { syncWhyBase } from '../src/core/store.js';

test('installPostCommitHook preserves existing hook and removes cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-hook-'));
  try {
    execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' });
    const hooksDir = path.join(tmpDir, '.git', 'hooks');
    await fs.mkdir(hooksDir, { recursive: true });
    const hookFile = path.join(hooksDir, 'post-commit');
    await fs.writeFile(hookFile, '#!/bin/sh\necho "custom hook"\n', 'utf-8');

    const res = await installPostCommitHook(tmpDir, 'npx --no-install whybase sync');
    assert.equal(res.installed, true);
    assert.equal(await hasWhyBaseHook(tmpDir), true);

    // Re-install is idempotent and preserves existing user hook line
    await installPostCommitHook(tmpDir, 'npx --no-install whybase sync');
    const content = await fs.readFile(hookFile, 'utf-8');
    assert.ok(content.includes('echo "custom hook"'));
    assert.equal(content.match(/WHYBASE POST-COMMIT HOOK START/g)?.length, 1);

    const removed = await removePostCommitHook(tmpDir);
    assert.equal(removed, true);
    assert.equal(await hasWhyBaseHook(tmpDir), false);
    const afterRemove = await fs.readFile(hookFile, 'utf-8');
    assert.ok(afterRemove.includes('echo "custom hook"'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('syncRulesToEditors mirrors rules and decisions while preserving user content', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-rules-'));
  try {
    await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), '# Team Notes\nKeep PRs small.\n', 'utf-8');
    await syncWhyBase(tmpDir);
    await recordDecision(tmpDir, {
      title: 'Strict Zod validation',
      context: 'Prevent malformed webhook payloads.',
      rule: 'Validate every API body with Zod.',
      paths: ['src/api'],
    });

    const synced = await syncRulesToEditors(tmpDir);
    assert.deepEqual(synced, ['.cursorrules', 'CLAUDE.md', '.continuerules', 'AGENTS.md']);

    const claudeMd = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(claudeMd.includes('Keep PRs small.'));
    assert.ok(claudeMd.includes('Strict Zod validation'));
    assert.ok(claudeMd.includes('Validate every API body with Zod.'));

    // Re-sync updates managed block without duplicating
    await syncRulesToEditors(tmpDir, ['claude']);
    const claudeAgain = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.equal(claudeAgain.match(/WHYBASE:START/g)?.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('enrichHotspotsWithOllama summarizes fragile files via Ollama API and falls back offline', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
      return;
    }
    if (req.url === '/api/generate') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ response: 'Handles critical auth token rotation with race-condition guards.' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const fakeGraph = {
      version: '1.0',
      generatedAt: '',
      repoRoot: '.',
      totalCommitsScanned: 3,
      totalFilesIndexed: 1,
      files: {},
      dependents: {},
      hotspots: [
        {
          path: 'src/auth.ts',
          commits: 3,
          bugFixes: 2,
          reverts: 0,
          lastModified: '2026-11-27T00:00:00Z',
          authors: ['dev'],
          recentCommits: [
            {
              hash: 'abc12345',
              date: '2026-11-27',
              author: 'dev',
              subject: 'fix: token refresh race condition',
              isBugFix: true,
              isRevert: false,
            },
          ],
          coChangedWith: {},
          fragileScore: 7.5,
        },
      ],
    };

    const summaries = await enrichHotspotsWithOllama(fakeGraph, {
      enabled: true,
      baseUrl: `http://127.0.0.1:${port}`,
      model: 'qwen2.5-coder:7b',
    });
    assert.ok(summaries['src/auth.ts']?.includes('auth token rotation'));

    // Offline / closed port returns empty object gracefully
    const offline = await enrichHotspotsWithOllama(fakeGraph, {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1',
      model: 'qwen2.5-coder:7b',
    });
    assert.deepEqual(offline, {});
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('buildAstGraph resolves Python relative imports and FastAPI routes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-py-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'app'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'app', 'utils.py'), 'def clean_text(v):\n    return v\n', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, 'app', 'main.py'),
      'from .utils import clean_text\n@app.get("/health")\ndef health():\n    return clean_text("ok")\n',
      'utf-8'
    );

    const ast = await buildAstGraph(tmpDir);
    assert.deepEqual(ast.nodes['app/main.py'].resolvedDeps, ['app/utils.py']);
    assert.deepEqual(ast.dependents['app/utils.py'], ['app/main.py']);
    assert.ok(ast.nodes['app/main.py'].routeHints.includes('GET /health'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
