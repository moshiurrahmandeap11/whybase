import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildAstGraph } from '../src/core/ast-graph.js';
import { computeBlastRadius } from '../src/core/blast-radius.js';
import type { WhyBaseGraph } from '../src/core/types.js';

test('buildAstGraph and computeBlastRadius trace direct, transitive, routes, and tests', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ast-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'src', 'routes'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'test'), { recursive: true });

    await fs.writeFile(
      path.join(tmpDir, 'src', 'db.ts'),
      'export function queryUsers() { return []; }\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'src', 'service.ts'),
      'import { queryUsers } from "./db.js";\nexport function listUsers() { return queryUsers(); }\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'src', 'routes', 'users.ts'),
      'import { listUsers } from "../service.js";\nconst app = { get: (_p: string, _fn: unknown) => {} };\napp.get("/users", () => listUsers());\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'test', 'service.test.ts'),
      'import { listUsers } from "../src/service.js";\nlistUsers();\n',
      'utf-8'
    );

    const ast = await buildAstGraph(tmpDir);
    assert.deepEqual(ast.nodes['src/db.ts'].exports, ['queryUsers']);
    assert.deepEqual(ast.nodes['src/service.ts'].resolvedDeps, ['src/db.ts']);
    assert.deepEqual(ast.dependents['src/db.ts'], ['src/service.ts']);

    const graph: WhyBaseGraph = {
      version: '1.0',
      generatedAt: new Date().toISOString(),
      repoRoot: tmpDir,
      totalCommitsScanned: 0,
      totalFilesIndexed: Object.keys(ast.nodes).length,
      files: Object.fromEntries(
        Object.entries(ast.nodes).map(([k, node]) => [k, { ast: node }])
      ),
      dependents: ast.dependents,
      hotspots: [],
    };

    const blast = computeBlastRadius(graph, 'src/db.ts');
    assert.deepEqual(blast.directDependents, ['src/service.ts']);
    assert.equal(blast.totalImpacted, 3);
    assert.ok(blast.affectedRoutes.some((r) => r.includes('GET /users')));
    assert.deepEqual(blast.relatedTests, ['test/service.test.ts']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
