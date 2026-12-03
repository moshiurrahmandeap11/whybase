import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { CONTEXT_DIR } from '../core/decisions.js';
import { syncWhyBase } from '../core/store.js';
import { installPostCommitHook } from '../core/git-hook.js';
import type { WhyBaseGraph } from '../core/types.js';
import { detectEditorsStatus } from '../ui/ide-opener.js';
import { syncRulesToEditors, type RuleTarget } from './rules-sync.js';

export type IdeTarget = 'cursor' | 'vscode' | 'windsurf' | 'claude' | 'continue' | 'antigravity';

export const VALID_IDE_TARGETS: IdeTarget[] = [
  'cursor',
  'vscode',
  'windsurf',
  'claude',
  'continue',
  'antigravity',
];

export interface InitOptions {
  repoRoot: string;
  configureAllIdes?: boolean;
  ides?: IdeTarget[];
  env?: NodeJS.ProcessEnv;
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
  detectedIdes: IdeTarget[];
  configuredTargets: string[];
  hookInstalled: boolean;
  syncedRuleFiles: string[];
  backupPaths: string[];
  plannedActions: string[];
}

export function detectIdeTargetsFromEnv(env: NodeJS.ProcessEnv = process.env): IdeTarget[] {
  const detected: IdeTarget[] = [];

  const askpass = env.VSCODE_GIT_ASKPASS_MAIN || '';
  const termProg = env.TERM_PROGRAM || '';
  const isAntigravity = Boolean(
    env.ANTIGRAVITY_AGENT ||
      env.ANTIGRAVITY_CLI_ALIAS ||
      env.ANTIGRAVITY_APP_DATA_DIR ||
      /antigravity/i.test(askpass) ||
      /antigravity/i.test(termProg)
  );
  const isCursor = Boolean(
    env.CURSOR_TRACE_ID ||
      env.CURSOR_CLI ||
      /cursor/i.test(askpass) ||
      /cursor/i.test(termProg)
  );
  const isWindsurf = Boolean(
    env.WINDSURF_CLI ||
      /windsurf/i.test(askpass) ||
      /windsurf/i.test(termProg)
  );
  const isClaude = Boolean(env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT);
  const isContinue = Boolean(env.CONTINUE_GLOBAL_DIR);
  const isVscode =
    !isAntigravity &&
    !isCursor &&
    !isWindsurf &&
    Boolean(termProg === 'vscode' || env.VSCODE_IPC_HOOK_CLI || env.VSCODE_GIT_IPC_HANDLE);

  if (isAntigravity) detected.push('antigravity');
  if (isCursor) detected.push('cursor');
  if (isWindsurf) detected.push('windsurf');
  if (isClaude) detected.push('claude');
  if (isVscode) detected.push('vscode');
  if (isContinue) detected.push('continue');

  return detected;
}

function mapIdeToRuleTargets(ides: IdeTarget[]): RuleTarget[] {
  const targets = new Set<RuleTarget>();
  for (const ide of ides) {
    if (ide === 'cursor') targets.add('cursor');
    else if (ide === 'claude') targets.add('claude');
    else if (ide === 'continue') targets.add('continue');
    else targets.add('agents');
  }
  return Array.from(targets);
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

async function resolveSelectedIdes(repoRoot: string, options: InitOptions): Promise<IdeTarget[]> {
  if (options.ides && options.ides.length > 0) {
    return Array.from(new Set(options.ides));
  }
  if (options.configureAllIdes) {
    return ['claude', 'cursor', 'vscode', 'windsurf', 'continue', 'antigravity'];
  }

  const fromEnv = detectIdeTargetsFromEnv(options.env ?? process.env);
  if (fromEnv.length > 0) {
    return fromEnv;
  }

  // Fallback: check editors currently open with this repoRoot
  try {
    const statuses = await detectEditorsStatus(repoRoot);
    const openIdes: IdeTarget[] = [];
    for (const s of statuses) {
      if (!s.projectOpen) continue;
      if (s.id === 'antigravity') openIdes.push('antigravity');
      else if (s.id === 'cursor') openIdes.push('cursor');
      else if (s.id === 'code' || s.id === 'code-insiders' || s.id === 'codium') openIdes.push('vscode');
    }
    if (openIdes.length > 0) {
      return Array.from(new Set(openIdes));
    }
  } catch {
    // Ignore editor process detection errors
  }

  // Fallback: inspect existing IDE config folders in the workspace
  const existing: IdeTarget[] = [];
  if (await pathExists(path.join(repoRoot, '.cursor'))) existing.push('cursor');
  if (await pathExists(path.join(repoRoot, '.vscode'))) existing.push('vscode');
  if (await pathExists(path.join(repoRoot, '.windsurf'))) existing.push('windsurf');
  if (await pathExists(path.join(repoRoot, 'CLAUDE.md'))) existing.push('claude');
  if (existing.length > 0) return existing;

  return [];
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const spec = getMcpCommandSpec(repoRoot, Boolean(options.useLocalBin));
  const plannedActions: string[] = [];
  const backupPaths: string[] = [];

  const detectedIdes = await resolveSelectedIdes(repoRoot, options);
  const ideSet = new Set<IdeTarget>(detectedIdes);

  const cursorDir = path.join(repoRoot, '.cursor');
  const vscodeDir = path.join(repoRoot, '.vscode');
  const windsurfDir = path.join(repoRoot, '.windsurf');
  const continueCfg = path.join(os.homedir(), '.continue', 'config.yaml');

  const willAll = Boolean(options.configureAllIdes);
  const willCursor = willAll || ideSet.has('cursor');
  const willVscode = willAll || ideSet.has('vscode');
  const willWindsurf = willAll || ideSet.has('windsurf');
  const willRootMcp = willAll || ideSet.has('claude') || ideSet.has('antigravity') || detectedIdes.length === 0;
  const willContinue = !options.skipGlobal && (willAll || ideSet.has('continue')) && (await pathExists(continueCfg));

  const ruleTargets: RuleTarget[] = willAll
    ? ['cursor', 'claude', 'continue', 'agents']
    : detectedIdes.length > 0
      ? mapIdeToRuleTargets(detectedIdes)
      : ['agents'];

  if (options.dryRun) {
    plannedActions.push(`Create/update ${CONTEXT_DIR}/ (config.yaml, rules.yaml, whybase-ai.md, decisions/, .cache/graph.json)`);
    if (willRootMcp) plannedActions.push('Write/merge .mcp.json');
    if (willCursor) plannedActions.push('Write/merge .cursor/mcp.json');
    if (willVscode) plannedActions.push('Write/merge .vscode/mcp.json');
    if (willWindsurf) plannedActions.push('Write/merge .windsurf/mcp.json');
    if (willContinue) plannedActions.push('Backup ~/.continue/config.yaml -> ~/.continue/config.yaml.whybase.bak and register MCP server');
    if (options.installHook !== false) plannedActions.push('Install non-blocking git post-commit hook');
    if (options.syncRules) {
      plannedActions.push(`Update WhyBase marker blocks in rule targets: ${ruleTargets.join(', ')}`);
    }

    const targets: string[] = [];
    if (willRootMcp) targets.push('.mcp.json');
    if (willCursor) targets.push('.cursor/mcp.json');
    if (willVscode) targets.push('.vscode/mcp.json');
    if (willWindsurf) targets.push('.windsurf/mcp.json');
    if (willContinue) targets.push('~/.continue/config.yaml');

    return {
      dryRun: true,
      detectedIdes,
      configuredTargets: targets,
      hookInstalled: false,
      syncedRuleFiles: [],
      backupPaths,
      plannedActions,
    };
  }

  const graph = await syncWhyBase(repoRoot, { useOllama: options.useOllama });
  const configuredTargets: string[] = [];

  if (willRootMcp) {
    const rootMcpPath = path.join(repoRoot, '.mcp.json');
    await mergeJsonMcpFile(rootMcpPath, 'mcpServers', 'whybase', spec);
    configuredTargets.push('.mcp.json');
  }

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
    syncedRuleFiles = await syncRulesToEditors(repoRoot, ruleTargets);
  }

  return {
    dryRun: false,
    graph,
    detectedIdes,
    configuredTargets,
    hookInstalled,
    syncedRuleFiles,
    backupPaths,
    plannedActions,
  };
}
