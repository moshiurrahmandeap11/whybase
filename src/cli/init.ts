import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { CONTEXT_DIR } from '../core/decisions.js';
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
  skipGlobal?: boolean;
  dryRun?: boolean;
}

export interface InitResult {
  dryRun: boolean;
  graph?: WhyBaseGraph;
  configuredTargets: string[];
  hookInstalled: boolean;
  syncedRuleFiles: string[];
  backupPaths: string[];
  plannedActions: string[];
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
): Promise<{ updated: boolean; backupPath?: string }> {
  const continueConfigPath = path.join(os.homedir(), '.continue', 'config.yaml');
  if (!(await pathExists(continueConfigPath))) {
    return { updated: false };
  }

  try {
    const raw = await fs.readFile(continueConfigPath, 'utf-8');
    const backupPath = `${continueConfigPath}.whybase.bak`;
    await fs.writeFile(backupPath, raw, 'utf-8');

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
    return { updated: true, backupPath };
  } catch {
    return { updated: false };
  }
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const spec = getMcpCommandSpec(repoRoot, Boolean(options.useLocalBin));
  const plannedActions: string[] = [];
  const backupPaths: string[] = [];

  const cursorDir = path.join(repoRoot, '.cursor');
  const vscodeDir = path.join(repoRoot, '.vscode');
  const windsurfDir = path.join(repoRoot, '.windsurf');
  const continueCfg = path.join(os.homedir(), '.continue', 'config.yaml');

  const willCursor = Boolean(options.configureAllIdes || (await pathExists(cursorDir)));
  const willVscode = Boolean(options.configureAllIdes || (await pathExists(vscodeDir)));
  const willWindsurf = Boolean(options.configureAllIdes || (await pathExists(windsurfDir)));
  const willContinue = !options.skipGlobal && (await pathExists(continueCfg));

  if (options.dryRun) {
    plannedActions.push(`Create/update ${CONTEXT_DIR}/ (config.yaml, rules.yaml, whybase-ai.md, decisions/, .cache/graph.json)`);
    plannedActions.push('Write/merge .mcp.json');
    if (willCursor) plannedActions.push('Write/merge .cursor/mcp.json');
    if (willVscode) plannedActions.push('Write/merge .vscode/mcp.json');
    if (willWindsurf) plannedActions.push('Write/merge .windsurf/mcp.json');
    if (willContinue) plannedActions.push(`Backup ~/.continue/config.yaml -> ~/.continue/config.yaml.whybase.bak and register MCP server`);
    if (options.installHook !== false) plannedActions.push('Install non-blocking git post-commit hook');
    if (options.syncRules) plannedActions.push('Update WhyBase marker blocks in .cursorrules, CLAUDE.md, .continuerules, AGENTS.md');

    const targets = ['.mcp.json'];
    if (willCursor) targets.push('.cursor/mcp.json');
    if (willVscode) targets.push('.vscode/mcp.json');
    if (willWindsurf) targets.push('.windsurf/mcp.json');
    if (willContinue) targets.push('~/.continue/config.yaml');

    return {
      dryRun: true,
      configuredTargets: targets,
      hookInstalled: false,
      syncedRuleFiles: [],
      backupPaths,
      plannedActions,
    };
  }

  const graph = await syncWhyBase(repoRoot, { useOllama: options.useOllama });
  const configuredTargets: string[] = [];

  // Always write standard workspace .mcp.json (Claude Code & universal)
  const rootMcpPath = path.join(repoRoot, '.mcp.json');
  await mergeJsonMcpFile(rootMcpPath, 'mcpServers', 'whybase', spec);
  configuredTargets.push('.mcp.json');

  if (willCursor) {
    await mergeJsonMcpFile(path.join(cursorDir, 'mcp.json'), 'mcpServers', 'whybase', spec);
    configuredTargets.push('.cursor/mcp.json');
  }

  if (willVscode) {
    await mergeJsonMcpFile(path.join(vscodeDir, 'mcp.json'), 'servers', 'whybase', {
      type: 'stdio',
      ...spec,
    });
    configuredTargets.push('.vscode/mcp.json');
  }

  if (willWindsurf) {
    await mergeJsonMcpFile(path.join(windsurfDir, 'mcp.json'), 'mcpServers', 'whybase', spec);
    configuredTargets.push('.windsurf/mcp.json');
  }

  if (willContinue) {
    const contRes = await registerContinueYaml(spec);
    if (contRes.updated) {
      configuredTargets.push('~/.continue/config.yaml');
      if (contRes.backupPath) backupPaths.push(contRes.backupPath);
    }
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

  return {
    dryRun: false,
    graph,
    configuredTargets,
    hookInstalled,
    syncedRuleFiles,
    backupPaths,
    plannedActions,
  };
}
