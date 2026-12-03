import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectIdeTargetsFromEnv, runInit } from '../src/cli/init.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

test('detectIdeTargetsFromEnv distinguishes VS Code forks from VS Code', () => {
  assert.deepEqual(detectIdeTargetsFromEnv({ TERM_PROGRAM: 'vscode' }), ['vscode']);
  assert.deepEqual(
    detectIdeTargetsFromEnv({ ANTIGRAVITY_AGENT: '1', TERM_PROGRAM: 'vscode' }),
    ['antigravity']
  );
  assert.deepEqual(
    detectIdeTargetsFromEnv({ CURSOR_TRACE_ID: 'xyz', TERM_PROGRAM: 'vscode' }),
    ['cursor']
  );
  assert.deepEqual(
    detectIdeTargetsFromEnv({ WINDSURF_CLI: '1', TERM_PROGRAM: 'vscode' }),
    ['windsurf']
  );
  assert.deepEqual(detectIdeTargetsFromEnv({ CLAUDECODE: '1' }), ['claude']);
});

test('runInit without --all only creates MCP and rule files for the detected or specified IDE', async () => {
  const tmpCursor = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ide-cursor-'));
  const tmpVscode = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ide-vscode-'));
  const tmpClaude = await fs.mkdtemp(path.join(os.tmpdir(), 'whybase-ide-claude-'));

  try {
    for (const dir of [tmpCursor, tmpVscode, tmpClaude]) {
      git(dir, ['init']);
      git(dir, ['config', 'user.email', 'test@whybase.local']);
      git(dir, ['config', 'user.name', 'WhyBase Test']);
      await fs.mkdir(path.join(dir, 'src'), { recursive: true });
      await fs.writeFile(path.join(dir, 'src', 'index.ts'), 'export const x = 1;\n', 'utf-8');
      git(dir, ['add', '.']);
      git(dir, ['commit', '-m', 'init']);
    }

    // 1. Cursor terminal: only .cursor/mcp.json and .cursorrules
    const cursorRes = await runInit({
      repoRoot: tmpCursor,
      env: { CURSOR_TRACE_ID: 'trace-1', TERM_PROGRAM: 'vscode' },
      useLocalBin: true,
      installHook: false,
      syncRules: true,
    });
    assert.deepEqual(cursorRes.detectedIdes, ['cursor']);
    assert.deepEqual(cursorRes.configuredTargets, ['.cursor/mcp.json']);
    assert.deepEqual(cursorRes.syncedRuleFiles, ['.cursorrules']);
    await fs.access(path.join(tmpCursor, '.cursor', 'mcp.json'));
    await fs.access(path.join(tmpCursor, '.cursorrules'));
    await assert.rejects(fs.access(path.join(tmpCursor, '.mcp.json')));
    await assert.rejects(fs.access(path.join(tmpCursor, '.vscode', 'mcp.json')));
    await assert.rejects(fs.access(path.join(tmpCursor, '.windsurf', 'mcp.json')));
    await assert.rejects(fs.access(path.join(tmpCursor, 'CLAUDE.md')));

    // 2. VS Code terminal: only .vscode/mcp.json and AGENTS.md
    const vscodeRes = await runInit({
      repoRoot: tmpVscode,
      env: { TERM_PROGRAM: 'vscode' },
      useLocalBin: true,
      installHook: false,
      syncRules: true,
    });
    assert.deepEqual(vscodeRes.detectedIdes, ['vscode']);
    assert.deepEqual(vscodeRes.configuredTargets, ['.vscode/mcp.json']);
    assert.deepEqual(vscodeRes.syncedRuleFiles, ['AGENTS.md']);
    await fs.access(path.join(tmpVscode, '.vscode', 'mcp.json'));
    await fs.access(path.join(tmpVscode, 'AGENTS.md'));
    await assert.rejects(fs.access(path.join(tmpVscode, '.cursor', 'mcp.json')));
    await assert.rejects(fs.access(path.join(tmpVscode, '.mcp.json')));

    // 3. Explicit --ide claude: only .mcp.json and CLAUDE.md
    const claudeRes = await runInit({
      repoRoot: tmpClaude,
      ides: ['claude'],
      useLocalBin: true,
      installHook: false,
      syncRules: true,
    });
    assert.deepEqual(claudeRes.configuredTargets, ['.mcp.json']);
    assert.deepEqual(claudeRes.syncedRuleFiles, ['CLAUDE.md']);
    await fs.access(path.join(tmpClaude, '.mcp.json'));
    await fs.access(path.join(tmpClaude, 'CLAUDE.md'));
    await assert.rejects(fs.access(path.join(tmpClaude, '.cursor', 'mcp.json')));
    await assert.rejects(fs.access(path.join(tmpClaude, '.vscode', 'mcp.json')));
  } finally {
    await fs.rm(tmpCursor, { recursive: true, force: true });
    await fs.rm(tmpVscode, { recursive: true, force: true });
    await fs.rm(tmpClaude, { recursive: true, force: true });
  }
});
