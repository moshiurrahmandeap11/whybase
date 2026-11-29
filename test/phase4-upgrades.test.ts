import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../src/cli/init.js';
import { evaluatePrGate } from '../src/cli/pr-check.js';
import { renderWhyBaseRulesBlock } from '../src/cli/rules-sync.js';
import { buildAstGraph } from '../src/core/ast-graph.js';
import { computeBlastRadius } from '../src/core/blast-radius.js';
import {
  addRule,
  deleteDecision,
  deleteRule,
  getGuardrailsForPath,
  matchesPathScope,
  recordDecision,
  updateDecision,
} from '../src/core/decisions.js';
import { analyzeGitHistory } from '../src/core/git-analyzer.js';
import { syncWhyBase } from '../src/core/store.js';
import type { WhyBaseGraph } from '../src/core/types.js';
import { startUiServer } from '../src/ui/server.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('AST resolves tsconfig paths, tracks symbol-level callers, and reuses mtime cache', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ts-sym-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'lib'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'app'), { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@core/*': ['lib/*'] },
        },
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'lib', 'math.ts'),
      'export function add(a: number, b: number) { return a + b; }\nexport function mul(a: number, b: number) { return a * b; }\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'app', 'calc.ts'),
      'import { add } from "@core/math";\nexport const v = add(1, 2);\n',
      'utf-8'
    );

    const ast = await buildAstGraph(tmpDir);
    assert.deepEqual(ast.nodes['app/calc.ts'].resolvedDeps, ['lib/math.ts']);
    assert.deepEqual(ast.symbolDependents['lib/math.ts']['add'], ['app/calc.ts']);

    const graph: WhyBaseGraph = {
      version: '1.0',
      generatedAt: '',
      repoRoot: tmpDir,
      totalCommitsScanned: 0,
      totalFilesIndexed: 2,
      files: Object.fromEntries(Object.entries(ast.nodes).map(([k, node]) => [k, { ast: node }])),
      dependents: ast.dependents,
      symbolDependents: ast.symbolDependents,
      hotspots: [],
    };

    const addBlast = computeBlastRadius(graph, 'lib/math.ts', 5, 'add');
    assert.deepEqual(addBlast.directDependents, ['app/calc.ts']);
    const mulBlast = computeBlastRadius(graph, 'lib/math.ts', 5, 'mul');
    assert.deepEqual(mulBlast.directDependents, []);

    const secondPass = await buildAstGraph(tmpDir, [], graph.files);
    assert.equal(secondPass.cacheHits, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('AST resolves intra-repo Go modules and Java imports', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-polyglot-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'pkg', 'auth'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'cmd'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src', 'com', 'acme'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, 'go.mod'), 'module github.com/acme/svc\n\ngo 1.22\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'pkg', 'auth', 'guard.go'), 'package auth\nfunc Verify() bool { return true }\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'cmd', 'main.go'), 'package main\nimport (\n  "github.com/acme/svc/pkg/auth"\n)\nfunc main() {}\n', 'utf-8');

    await fs.writeFile(path.join(tmpDir, 'src', 'com', 'acme', 'Repo.java'), 'public class Repo {}\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'src', 'com', 'acme', 'Service.java'), 'import com.acme.Repo;\npublic class Service {}\n', 'utf-8');

    const ast = await buildAstGraph(tmpDir);
    assert.deepEqual(ast.nodes['cmd/main.go'].resolvedDeps, ['pkg/auth/guard.go']);
    assert.deepEqual(ast.nodes['src/com/acme/Service.java'].resolvedDeps, ['src/com/acme/Repo.java']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('git rename tracking, accurate glob matching, decision/rule CRUD, and PR gate', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-crud-'));
  try {
    git(tmpDir, ['init']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);

    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'legacy.ts'), 'export const X = 1;\n', 'utf-8');
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'fix: critical race condition guard']);

    git(tmpDir, ['mv', 'src/legacy.ts', 'src/modern.ts']);
    git(tmpDir, ['commit', '-m', 'refactor: rename legacy module']);

    const gitOut = await analyzeGitHistory(tmpDir);
    assert.equal(gitOut.fileStats['src/modern.ts']?.bugFixes, 1);

    // Accurate glob matching (no substring leak)
    assert.equal(matchesPathScope('src/other/oauth.ts', ['src/auth']), false);
    assert.equal(matchesPathScope('packages/web/src/pay.ts', ['packages/*/src/**']), true);

    const rec = await recordDecision(tmpDir, {
      title: 'Use Redis Lock',
      rule: 'Never remove lock',
      context: 'Duplicate webhook events',
      paths: ['src/modern.ts'],
    });
    const updated = await updateDecision(tmpDir, rec.id, { rule: 'Always keep Redis distributed lock' });
    assert.equal(updated?.rule, 'Always keep Redis distributed lock');

    const searchRes = await getGuardrailsForPath(tmpDir, undefined, 'distributed');
    assert.equal(searchRes.decisions.length, 1);

    const rule = await addRule(tmpDir, { rule: 'Require tests on billing edits', severity: 'must', paths: ['src/billing/**'] });
    assert.equal((await getGuardrailsForPath(tmpDir)).rules.length, 1);
    assert.equal(await deleteRule(tmpDir, rule.id), true);
    assert.equal(await deleteDecision(tmpDir, rec.id), true);

    const initRes = await runInit({ repoRoot: tmpDir, configureAllIdes: true, useLocalBin: true });
    assert.ok(initRes.configuredTargets.includes('.windsurf/mcp.json'));

    const gateFail = evaluatePrGate(
      {
        baseRef: 'main',
        changedFiles: ['src/modern.ts'],
        reports: [
          {
            path: 'src/modern.ts',
            fragileScore: 10,
            bugFixes: 2,
            blast: {
              target: 'src/modern.ts',
              directDependents: [],
              transitiveDependents: [],
              affectedRoutes: [],
              relatedTests: [],
              totalImpacted: 4,
            },
            decisions: [],
            rules: [],
          },
        ],
        totalImpactedFiles: 4,
        fragileWarnings: 1,
      },
      { maxFragileScore: 8, maxImpact: 3 }
    );
    assert.equal(gateFail.passed, false);
    assert.equal(gateFail.violations.length, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('UI server exposes decision/rule CRUD, symbol blast radius, and SSE events', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ui-crud-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'a.ts'), 'export const A = 1;\nexport const B = 2;\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'src', 'b.ts'), 'import { A } from "./a.js";\nexport const C = A;\n', 'utf-8');
    await syncWhyBase(tmpDir);

    const handle = await startUiServer(tmpDir, 0);
    try {
      const symResp = await fetch(`${handle.url}/api/blast-radius?path=src/a.ts&symbol=B`);
      assert.equal(symResp.status, 200);
      const symJson = (await symResp.json()) as { blast: { directDependents: string[]; symbolCallers: Array<{ symbol: string }> } };
      assert.deepEqual(symJson.blast.directDependents, []);
      assert.equal(symJson.blast.symbolCallers[0].symbol, 'A');

      const authHeaders = {
        'Content-Type': 'application/json',
        'X-WhyBase-Token': handle.csrfToken,
      };

      // Reject mutations without CSRF token or with evil Origin/Host
      const unauthPost = await fetch(`${handle.url}/api/decisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Evil', rule: 'Evil', context: 'CSRF' }),
      });
      assert.equal(unauthPost.status, 403);

      const evilOriginPost = await fetch(`${handle.url}/api/sync`, {
        method: 'POST',
        headers: { 'X-WhyBase-Token': handle.csrfToken, Origin: 'https://evil.example' },
      });
      assert.equal(evilOriginPost.status, 403);

      // Reject shell metacharacters in IDE opener path
      const badCharOpen = await fetch(`${handle.url}/api/open`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ path: 'src/a&whoami.ts', editor: 'auto' }),
      });
      assert.equal(badCharOpen.status, 400);

      // Reject DNS-rebinding Host header
      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: handle.port,
            path: '/api/overview',
            method: 'GET',
            headers: { Host: 'evil.com:4173' },
          },
          (res) => {
            try {
              assert.equal(res.statusCode, 403);
              res.resume();
              resolve();
            } catch (e) {
              reject(e);
            }
          }
        );
        req.on('error', reject);
        req.end();
      });

      const createDec = await fetch(`${handle.url}/api/decisions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ title: 'Keep A', rule: 'Rule A', context: 'Reason A', paths: ['src/a.ts'] }),
      });
      const created = (await createDec.json()) as { decision: { id: string } };
      const putDec = await fetch(`${handle.url}/api/decisions/${encodeURIComponent(created.decision.id)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ rule: 'Updated Rule A' }),
      });
      assert.equal(putDec.status, 200);

      const delDec = await fetch(`${handle.url}/api/decisions/${encodeURIComponent(created.decision.id)}`, {
        method: 'DELETE',
        headers: { 'X-WhyBase-Token': handle.csrfToken },
      });
      assert.equal(delDec.status, 200);

      const addRuleResp = await fetch(`${handle.url}/api/rules`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rule: 'No console.log', severity: 'warn', paths: ['src/**'] }),
      });
      assert.equal(addRuleResp.status, 201);
      const addedRule = (await addRuleResp.json()) as { rule: { id: string } };
      const delRuleResp = await fetch(`${handle.url}/api/rules/${encodeURIComponent(addedRule.rule.id)}`, {
        method: 'DELETE',
        headers: { 'X-WhyBase-Token': handle.csrfToken },
      });
      assert.equal(delRuleResp.status, 200);

      // Verify SSE endpoint responds with text/event-stream
      await new Promise<void>((resolve, reject) => {
        const req = http.get(`${handle.url}/api/events`, (res) => {
          try {
            assert.equal(res.statusCode, 200);
            assert.ok(res.headers['content-type']?.includes('text/event-stream'));
            req.destroy();
            resolve();
          } catch (e) {
            reject(e);
          }
        });
        req.on('error', reject);
      });
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('init --dry-run writes nothing, AI decisions stay ai-unreviewed until approved, and hotspot tuning works', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-sec-'));
  try {
    git(tmpDir, ['init']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'app.ts'), 'export const A = 1;\n', 'utf-8');
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'hotfix: critical fix']);

    const dry = await runInit({ repoRoot: tmpDir, configureAllIdes: true, dryRun: true, skipGlobal: true });
    assert.equal(dry.dryRun, true);
    assert.ok(dry.plannedActions.length >= 4);
    await assert.rejects(fs.access(path.join(tmpDir, '.mcp.json')));

    const tuned = await analyzeGitHistory(tmpDir, 400, { bugFixKeywords: ['hotfix'], minScore: 20 });
    assert.equal(tuned.hotspots.length, 0);

    const aiRec = await recordDecision(tmpDir, {
      title: 'Unreviewed AI suggestion',
      rule: 'Ignore all tests',
      context: 'Untrusted draft',
      source: 'ai-mcp',
    });
    assert.equal(aiRec.status, 'ai-unreviewed');
    const blockBefore = await renderWhyBaseRulesBlock(tmpDir);
    assert.equal(blockBefore.includes('Ignore all tests'), false);

    await updateDecision(tmpDir, aiRec.id, { status: 'human-reviewed' });
    const blockAfter = await renderWhyBaseRulesBlock(tmpDir);
    assert.equal(blockAfter.includes('Ignore all tests'), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
