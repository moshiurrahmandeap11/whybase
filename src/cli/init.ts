import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { installPostCommitHook } from '../core/git-hook.js';
import { syncWhyBase } from '../core/store.js';
import type { WhyBaseGraph } from '../core/types.js';
import { syncRulesToEditors } from './rules-sync.js';

export interface InitOptions {
  repoRoot: string;
  configureAllIdes?: boolean;
  useLocalBin?: boolean;
  useOllama?: boolean;
  installHook?: boolean;
  syncRules?: boolean;
}

export interface InitResult {
  graph: WhyBaseGraph;
  configuredTargets: string[];
  hookInstalled: boolean;
  syncedRuleFiles: string[];
}

function getMcpCommandSpec(repoRoot: string, useLocalBin: boolean): { command: string; args: string[] } {
  if (useLocalBin) {
    const cliEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.js');
    return {
      command: 'node',
      args: [cliEntry, 'serve', '--repo', repoRoot],
    };
  }
  return {
    command: 'npx',
    args: ['-y', 'whybase', 'serve'],
  };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function mergeJsonMcpFile(
  filePath: string,
  topKey: 'mcpServers' | 'servers',
  entryName: string,
  spec: { command: string; args: string[]; type?: string }
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let existing: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') existing = parsed as Record<string, unknown>;
  } catch {
    existing = {};
  }

  const currentMap =
    existing[topKey] && typeof existing[topKey] === 'object'
      ? (existing[topKey] as Record<string, unknown>)
      : {};

  currentMap[entryName] = spec;
  existing[topKey] = currentMap;

  await fs.writeFile(filePath, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
}

async function registerContinueYaml(
  spec: { command: string; args: string[] }
): Promise<boolean> {
  const continueConfigPath = path.join(os.homedir(), '.continue', 'config.yaml');
  if (!(await pathExists(continueConfigPath))) {
    return false;
  }

  try {
    const raw = await fs.readFile(continueConfigPath, 'utf-8');
    const parsed = (YAML.parse(raw) || {}) as Record<string, unknown>;
    const servers = Array.isArray(parsed.mcpServers)
      ? (parsed.mcpServers as Array<Record<string, unknown>>)
      : [];

    const filtered = servers.filter((s) => s?.name !== 'whybase');
    filtered.push({
      name: 'whybase',
      command: spec.command,
      args: spec.args,
    });
    parsed.mcpServers = filtered;

    await fs.writeFile(continueConfigPath, YAML.stringify(parsed), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const graph = await syncWhyBase(repoRoot, { useOllama: options.useOllama });
  const spec = getMcpCommandSpec(repoRoot, Boolean(options.useLocalBin));
  const configuredTargets: string[] = [];

  // Always write standard workspace .mcp.json (Claude Code & universal)
  const rootMcpPath = path.join(repoRoot, '.mcp.json');
  await mergeJsonMcpFile(rootMcpPath, 'mcpServers', 'whybase', spec);
  configuredTargets.push('.mcp.json');

  // Cursor (.cursor/mcp.json)
  const cursorDir = path.join(repoRoot, '.cursor');
  if (options.configureAllIdes || (await pathExists(cursorDir))) {
    await mergeJsonMcpFile(path.join(cursorDir, 'mcp.json'), 'mcpServers', 'whybase', spec);
    configuredTargets.push('.cursor/mcp.json');
  }

  // VS Code Copilot MCP (.vscode/mcp.json)
  const vscodeDir = path.join(repoRoot, '.vscode');
  if (options.configureAllIdes || (await pathExists(vscodeDir))) {
    await mergeJsonMcpFile(path.join(vscodeDir, 'mcp.json'), 'servers', 'whybase', {
      type: 'stdio',
      ...spec,
    });
    configuredTargets.push('.vscode/mcp.json');
  }

  // Windsurf (.windsurf/mcp.json)
  const windsurfDir = path.join(repoRoot, '.windsurf');
  if (options.configureAllIdes || (await pathExists(windsurfDir))) {
    await mergeJsonMcpFile(path.join(windsurfDir, 'mcp.json'), 'mcpServers', 'whybase', spec);
    configuredTargets.push('.windsurf/mcp.json');
  }

  // Continue global config (~/.continue/config.yaml)
  if (await registerContinueYaml(spec)) {
    configuredTargets.push('~/.continue/config.yaml');
  }

  let hookInstalled = false;
  if (options.installHook !== false) {
    const cliEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.js').replace(/\\/g, '/');
    const hookCmd = options.useLocalBin ? `node "${cliEntry}" sync` : 'npx --no-install whybase sync';
    const hookRes = await installPostCommitHook(repoRoot, hookCmd);
    hookInstalled = hookRes.installed;
  }

  let syncedRuleFiles: string[] = [];
  if (options.syncRules) {
    syncedRuleFiles = await syncRulesToEditors(repoRoot);
  }

  return { graph, configuredTargets, hookInstalled, syncedRuleFiles };
}
