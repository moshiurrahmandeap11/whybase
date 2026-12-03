import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runInit } from '../src/cli/init.js';
import { recordDecision } from '../src/core/decisions.js';
import { syncWhyBase } from '../src/core/store.js';
import { createWhyBaseServer } from '../src/mcp/server.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('generates .ai-context/whybase-ai.md brief and exposes @whybase-ai via MCP prompt & overview', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-brief-'));
  try {
    git(tmpDir, ['init']);
    git(tmpDir, ['config', 'user.email', 'test@whybase.local']);
    git(tmpDir, ['config', 'user.name', 'WhyBase Test']);

    await fs.writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({
        name: 'sample-app',
        version: '1.2.3',
        description: 'Sample billing and auth API service',
        scripts: { dev: 'tsx watch', test: 'node --test' },
        dependencies: { express: '^5.0.0', zod: '^3.24.0' },
      }),
      'utf-8'
    );
    await fs.mkdir(path.join(tmpDir, 'src', 'auth'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'src', 'routes'), { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'src', 'auth', 'guard.ts'),
      'export function requireAuth() { return true; }\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'src', 'routes', 'orders.ts'),
      'import express from "express";\nimport { requireAuth } from "../auth/guard.js";\nconst app = express();\napp.get("/api/orders", () => requireAuth());\n',
      'utf-8'
    );
    git(tmpDir, ['add', '.']);
    git(tmpDir, ['commit', '-m', 'fix: add requireAuth guard to orders route']);

    await recordDecision(tmpDir, {
      title: 'Keep auth guard on orders route',
      context: 'Prevented unauthenticated order reads in prod incident.',
      rule: 'Always invoke requireAuth before querying orders.',
      paths: ['src/routes/orders.ts'],
      source: 'human',
      status: 'human-reviewed',
    });

    await runInit({ repoRoot: tmpDir, useLocalBin: true, installHook: false });

    const briefPath = path.join(tmpDir, '.ai-context', 'whybase-ai.md');
    const brief = await fs.readFile(briefPath, 'utf-8');
    assert.ok(brief.includes('# @whybase-ai — sample-app Context Brief'));
    assert.ok(brief.includes('Sample billing and auth API service'));
    assert.ok(brief.includes('src/auth/guard.ts'));
    assert.ok(brief.includes('requireAuth'));
    assert.ok(brief.includes('Keep auth guard on orders route'));
    assert.ok(brief.includes('fix: add requireAuth guard to orders route'));

    // Verify existing graph cache & summaries still exist
    const cachePath = path.join(tmpDir, '.ai-context', '.cache', 'graph.json');
    const summariesPath = path.join(tmpDir, '.ai-context', 'summaries.json');
    await fs.access(cachePath);
    await fs.access(summariesPath);

    // Verify MCP server exposes whybase-ai prompt and full overview resource
    const server = createWhyBaseServer(tmpDir);
    const client = new Client({ name: 'whybase-brief-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { prompts } = await client.listPrompts();
    assert.ok(prompts.some((p) => p.name === 'whybase-ai'));

    const promptRes = await client.getPrompt({ name: 'whybase-ai' });
    const promptText = (promptRes.messages[0]?.content as { text: string }).text;
    assert.ok(promptText.includes('sample-app'));
    assert.ok(promptText.includes('Keep auth guard on orders route'));

    const overviewRes = await client.readResource({ uri: 'whybase://overview' });
    const overviewText = (overviewRes.contents[0] as { text: string }).text;
    assert.ok(overviewText.includes('Directory & Module Architecture'));

    // Calling record_decision via MCP refreshes whybase-ai.md with unreviewed count note
    await client.callTool({
      name: 'record_decision',
      arguments: {
        title: 'Rate limit checkout',
        context: 'Prevent double charge retries.',
        rule: 'Keep 5s debounce on checkout submit.',
      },
    });
    const updatedBrief = await fs.readFile(briefPath, 'utf-8');
    assert.ok(updatedBrief.includes('ai-unreviewed'));

    await syncWhyBase(tmpDir);

    await client.close();
    await server.close();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
