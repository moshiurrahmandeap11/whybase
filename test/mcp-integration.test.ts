import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runInit } from '../src/cli/init.js';
import { createWhyBaseServer } from '../src/mcp/server.js';

test('MCP server exposes all 6 tools and 3 resources end-to-end', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-mcp-'));
  try {
    execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@whybase.local'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'WhyBase Test'], { cwd: tmpDir, stdio: 'ignore' });

    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'src', 'core.ts'), 'export const LOCK_MS = 500;\n', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, 'src', 'api.ts'),
      'import { LOCK_MS } from "./core.js";\nexport function run() { return LOCK_MS; }\n',
      'utf-8'
    );
    execFileSync('git', ['add', '.'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'fix: add LOCK_MS delay to avoid race condition'], {
      cwd: tmpDir,
      stdio: 'ignore',
    });

    const initRes = await runInit({ repoRoot: tmpDir, configureAllIdes: true, useLocalBin: true });
    assert.ok(initRes.configuredTargets.includes('.mcp.json'));
    assert.ok(initRes.configuredTargets.includes('.cursor/mcp.json'));
    assert.ok(initRes.configuredTargets.includes('.vscode/mcp.json'));

    const server = createWhyBaseServer(tmpDir);
    const client = new Client({ name: 'whybase-test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      'get_architecture_map',
      'get_blast_radius',
      'get_fragile_zones',
      'get_guardrails',
      'record_decision',
      'why_this_exists',
    ]);

    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri).sort();
    assert.deepEqual(uris, ['whybase://guardrails', 'whybase://hotspots', 'whybase://overview']);

    const blastRes = await client.callTool({
      name: 'get_blast_radius',
      arguments: { path: 'src/core.ts' },
    });
    const blastJson = JSON.parse((blastRes.content as Array<{ text: string }>)[0].text);
    assert.deepEqual(blastJson.directDependents, ['src/api.ts']);

    const recRes = await client.callTool({
      name: 'record_decision',
      arguments: {
        title: 'Keep LOCK_MS delay',
        context: 'Prevents upstream webhook race condition.',
        rule: 'Do not remove LOCK_MS without distributed lock.',
        paths: ['src/core.ts'],
      },
    });
    const recJson = JSON.parse((recRes.content as Array<{ text: string }>)[0].text);
    assert.equal(recJson.saved, true);

    const whyRes = await client.callTool({
      name: 'why_this_exists',
      arguments: { path: 'src/core.ts', symbol: 'LOCK_MS' },
    });
    const whyJson = JSON.parse((whyRes.content as Array<{ text: string }>)[0].text);
    assert.equal(whyJson.gitHistory.bugFixes, 1);
    assert.equal(whyJson.symbolHistory.length, 1);
    assert.equal(whyJson.applicableDecisions.length, 1);

    await client.close();
    await server.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
