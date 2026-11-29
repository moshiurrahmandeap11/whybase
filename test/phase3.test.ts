import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { formatPrReportMarkdown, runPrCheck } from '../src/cli/pr-check.js';
import { buildAstGraph } from '../src/core/ast-graph.js';
import { analyzeGitHistory } from '../src/core/git-analyzer.js';
import { decodeFileUriToPath, isWorkspaceMatch } from '../src/ui/ide-opener.js';
import { startUiServer } from '../src/ui/server.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('startUiServer serves HTML dashboard and JSON APIs including decision creation', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ui-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'db.ts'), 'export const DB = 1;\n', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, 'src', 'app.ts'),
      'import { DB } from "./db.js";\nexport const res = DB;\n',
      'utf-8'
    );

    const handle = await startUiServer(tmpDir, 0);
    try {
      const htmlResp = await fetch(handle.url);
      assert.equal(htmlResp.status, 200);
      const html = await htmlResp.text();
      assert.ok(html.includes('WhyBase'));
      assert.ok(html.includes('knowledge-graph-svg'));
      assert.ok(html.includes('tab-slider'));
      assert.ok(html.includes('data-toggle-blast-col'));
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch?.[1], 'Expected inline dashboard script');
      new Function(scriptMatch[1]);

      const overviewResp = await fetch(`${handle.url}/api/overview`);
      assert.equal(overviewResp.status, 200);
      const overview = (await overviewResp.json()) as { totalFilesIndexed: number; totalEdges: number };
      assert.equal(overview.totalFilesIndexed, 2);
      assert.equal(overview.totalEdges, 1);

      const graphResp = await fetch(`${handle.url}/api/graph`);
      assert.equal(graphResp.status, 200);
      const graphJson = (await graphResp.json()) as {
        totalNodes: number;
        totalEdges: number;
        nodes: Array<{ id: string }>;
        edges: Array<{ from: string; to: string }>;
      };
      assert.equal(graphJson.totalNodes, 2);
      assert.equal(graphJson.totalEdges, 1);
      assert.deepEqual(graphJson.edges, [{ from: 'src/app.ts', to: 'src/db.ts' }]);

      const blastResp = await fetch(`${handle.url}/api/blast-radius?path=src/db.ts`);
      assert.equal(blastResp.status, 200);
      const blastJson = (await blastResp.json()) as { blast: { directDependents: string[] } };
      assert.deepEqual(blastJson.blast.directDependents, ['src/app.ts']);

      const decResp = await fetch(`${handle.url}/api/decisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WhyBase-Token': handle.csrfToken },
        body: JSON.stringify({
          title: 'Use pooled DB connections',
          rule: 'Never instantiate raw clients inside request handlers.',
          context: 'Prevented connection exhaustion under load.',
          paths: ['src/db.ts'],
        }),
      });
      assert.equal(decResp.status, 201);

      const syncResp = await fetch(`${handle.url}/api/sync`, {
        method: 'POST',
        headers: { 'X-WhyBase-Token': handle.csrfToken },
      });
      assert.equal(syncResp.status, 200);

      const editorsResp = await fetch(`${handle.url}/api/editors`);
      assert.equal(editorsResp.status, 200);
      const editorsJson = (await editorsResp.json()) as { editors: Array<{ id: string }> };
      assert.ok(editorsJson.editors.some((e) => e.id === 'code'));

      const traversalResp = await fetch(`${handle.url}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WhyBase-Token': handle.csrfToken },
        body: JSON.stringify({ path: '../../outside.txt', editor: 'auto' }),
      });
      assert.equal(traversalResp.status, 400);

      const missingResp = await fetch(`${handle.url}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WhyBase-Token': handle.csrfToken },
        body: JSON.stringify({ path: 'src/does-not-exist.ts', editor: 'auto' }),
      });
      assert.equal(missingResp.status, 404);

      // Second server requesting same port automatically falls back cleanly
      const second = await startUiServer(tmpDir, handle.port);
      try {
        assert.notEqual(second.port, handle.port);
      } finally {
        await second.close();
      }
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('runPrCheck computes blast radius and fragile warnings against base commit', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-pr-'));
  try {
    git(tmpDir, ['init', '-b', 'main']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);

    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'core.ts'), 'export const X = 1;\n', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, 'src', 'handler.ts'),
      'import { X } from "./core.js";\nexport const Y = X;\n',
      'utf-8'
    );
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'feat: initial commit']);

    git(tmpDir, ['checkout', '-b', 'feat/update-core']);
    await fs.writeFile(path.join(tmpDir, 'src', 'core.ts'), 'export const X = 2;\n', 'utf-8');
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'fix: guard X race condition']);

    const result = await runPrCheck(tmpDir, 'main');
    assert.deepEqual(result.changedFiles, ['src/core.ts']);
    assert.equal(result.totalImpactedFiles, 1);
    assert.equal(result.fragileWarnings, 1);

    const md = formatPrReportMarkdown(result);
    assert.ok(md.includes('WhyBase PR Context & Blast-Radius Report'));
    assert.ok(md.includes('`src/core.ts`'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildAstGraph resolves @/ aliases in sub-projects and analyzeGitHistory ignores README/lockfiles', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-alias-'));
  try {
    const appDir = path.join(tmpDir, 'web-app');
    await fs.mkdir(path.join(appDir, 'src', 'lib'), { recursive: true });
    await fs.mkdir(path.join(appDir, 'src', 'app'), { recursive: true });

    git(tmpDir, ['init']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);

    await fs.writeFile(path.join(appDir, 'README.md'), '# Docs\n', 'utf-8');
    await fs.writeFile(path.join(appDir, 'package-lock.json'), '{}\n', 'utf-8');
    await fs.writeFile(path.join(appDir, 'src', 'lib', 'auth.ts'), 'export function verify() { return true; }\n', 'utf-8');
    await fs.writeFile(
      path.join(appDir, 'src', 'app', 'page.tsx'),
      'import { verify } from "@/lib/auth";\nexport default function Page() { return verify(); }\n',
      'utf-8'
    );
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'fix: auth verify and update README']);

    const ast = await buildAstGraph(tmpDir);
    assert.deepEqual(ast.nodes['web-app/src/app/page.tsx'].resolvedDeps, ['web-app/src/lib/auth.ts']);
    assert.deepEqual(ast.dependents['web-app/src/lib/auth.ts'], ['web-app/src/app/page.tsx']);

    const gitOut = await analyzeGitHistory(tmpDir);
    assert.equal(gitOut.fileStats['web-app/README.md'], undefined);
    assert.equal(gitOut.fileStats['web-app/package-lock.json'], undefined);
    assert.equal(gitOut.fileStats['web-app/src/lib/auth.ts']?.bugFixes, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('isWorkspaceMatch and decodeFileUriToPath match open IDE workspace URIs accurately', () => {
  const sampleRoot = process.platform === 'win32' ? 'D:\\office\\avirosoft' : '/workspace/avirosoft';
  const sampleUri =
    process.platform === 'win32' ? 'file:///d%3A/office/avirosoft' : 'file:///workspace/avirosoft';

  const decoded = decodeFileUriToPath(sampleUri);
  assert.ok(decoded !== null);
  assert.equal(isWorkspaceMatch(sampleRoot, [sampleUri]), true);
  assert.equal(isWorkspaceMatch(sampleRoot, ['file:///other/project']), false);
});
