import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { CONTEXT_DIR, DECISIONS_DIR, RULES_FILE, loadDecisions, loadRules } from './decisions.js';
import {
  CONTEXT_BRIEF_FILE,
  readWhyBaseAiBriefIfExists,
  writeWhyBaseAiBrief,
} from './context-brief.js';
import { analyzeGitHistory } from './git-analyzer.js';
import { buildAstGraph } from './ast-graph.js';
import { enrichHotspotsWithOllama } from './ollama-enricher.js';
import type { WhyBaseConfig, WhyBaseGraph } from './types.js';

const CACHE_DIR = '.cache';
const GRAPH_FILE = 'graph.json';
const CONFIG_FILE = 'config.yaml';
const SUMMARIES_FILE = 'summaries.json';

export const DEFAULT_CONFIG: WhyBaseConfig = {
  version: '1.0',
  ignore: ['node_modules', 'dist', '.git', '.ai-context'],
  maxGitCommits: 400,
  ollama: {
    enabled: false,
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5-coder:7b',
  },
};

export async function ensureContextScaffold(repoRoot: string): Promise<void> {
  const baseDir = path.join(repoRoot, CONTEXT_DIR);
  const decisionsDir = path.join(baseDir, DECISIONS_DIR);
  const cacheDir = path.join(baseDir, CACHE_DIR);

  await fs.mkdir(decisionsDir, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });

  const configPath = path.join(baseDir, CONFIG_FILE);
  try {
    await fs.access(configPath);
  } catch {
    await fs.writeFile(configPath, YAML.stringify(DEFAULT_CONFIG), 'utf-8');
  }

  const rulesPath = path.join(baseDir, RULES_FILE);
  try {
    await fs.access(rulesPath);
  } catch {
    const starterRules = {
      rules: [
        {
          id: 'preserve-defensive-guards',
          severity: 'must',
          paths: ['**'],
          rule: 'Before removing null checks, retries, locks, or delays, verify why they exist with WhyBase.',
        },
        {
          id: 'check-blast-radius',
          severity: 'warn',
          paths: ['src/**'],
          rule: 'Check blast radius before changing exported function signatures or shared types.',
        },
      ],
    };
    await fs.writeFile(rulesPath, YAML.stringify(starterRules), 'utf-8');
  }

  // Ensure .ai-context/.cache/ is ignored in .gitignore
  const gitignorePath = path.join(repoRoot, '.gitignore');
  try {
    const current = await fs.readFile(gitignorePath, 'utf-8');
    if (!current.includes('.ai-context/.cache/')) {
      const separator = current.endsWith('\n') ? '' : '\n';
      await fs.writeFile(gitignorePath, `${current}${separator}.ai-context/.cache/\n`, 'utf-8');
    }
  } catch {
    // Do not force-create .gitignore if repo has none
  }
}

export async function loadConfig(repoRoot: string): Promise<WhyBaseConfig> {
  const configPath = path.join(repoRoot, CONTEXT_DIR, CONFIG_FILE);
  try {
    const raw = await fs.readFile(configPath, 'utf-8');
    const parsed = (YAML.parse(raw) || {}) as Partial<WhyBaseConfig>;
    return {
      version: parsed.version || DEFAULT_CONFIG.version,
      ignore: Array.isArray(parsed.ignore) ? parsed.ignore : DEFAULT_CONFIG.ignore,
      maxGitCommits: typeof parsed.maxGitCommits === 'number' ? parsed.maxGitCommits : DEFAULT_CONFIG.maxGitCommits,
      hotspots: parsed.hotspots
        ? {
            minScore: typeof parsed.hotspots.minScore === 'number' ? parsed.hotspots.minScore : undefined,
            bugFixWeight: typeof parsed.hotspots.bugFixWeight === 'number' ? parsed.hotspots.bugFixWeight : undefined,
            revertWeight: typeof parsed.hotspots.revertWeight === 'number' ? parsed.hotspots.revertWeight : undefined,
            commitWeight: typeof parsed.hotspots.commitWeight === 'number' ? parsed.hotspots.commitWeight : undefined,
            bugFixKeywords: Array.isArray(parsed.hotspots.bugFixKeywords) ? parsed.hotspots.bugFixKeywords : undefined,
          }
        : undefined,
      ollama: {
        enabled: Boolean(parsed.ollama?.enabled),
        baseUrl: parsed.ollama?.baseUrl || DEFAULT_CONFIG.ollama.baseUrl,
        model: parsed.ollama?.model || DEFAULT_CONFIG.ollama.model,
      },
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export async function loadGraph(repoRoot: string): Promise<WhyBaseGraph | null> {
  const graphPath = path.join(repoRoot, CONTEXT_DIR, CACHE_DIR, GRAPH_FILE);
  try {
    const raw = await fs.readFile(graphPath, 'utf-8');
    return JSON.parse(raw) as WhyBaseGraph;
  } catch {
    return null;
  }
}

export async function syncWhyBase(
  repoRoot: string,
  options: { useOllama?: boolean } = {}
): Promise<WhyBaseGraph> {
  await ensureContextScaffold(repoRoot);
  const [config, previousGraph] = await Promise.all([loadConfig(repoRoot), loadGraph(repoRoot)]);
  const effectiveOllama = {
    ...config.ollama,
    enabled: options.useOllama ?? config.ollama.enabled,
  };

  const [gitOut, astOut, decisions, rules] = await Promise.all([
    analyzeGitHistory(repoRoot, config.maxGitCommits, config.hotspots),
    buildAstGraph(repoRoot, config.ignore, previousGraph?.files),
    loadDecisions(repoRoot),
    loadRules(repoRoot),
  ]);

  const allPaths = new Set([
    ...Object.keys(astOut.nodes),
    ...Object.keys(gitOut.fileStats),
  ]);

  const files: WhyBaseGraph['files'] = {};
  for (const filePath of Array.from(allPaths).sort()) {
    files[filePath] = {
      git: gitOut.fileStats[filePath],
      ast: astOut.nodes[filePath],
    };
  }

  const graph: WhyBaseGraph = {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    repoRoot,
    reposScanned: gitOut.reposScanned,
    totalCommitsScanned: gitOut.totalCommitsScanned,
    totalFilesIndexed: Object.keys(astOut.nodes).length,
    files,
    dependents: astOut.dependents,
    symbolDependents: astOut.symbolDependents,
    hotspots: gitOut.hotspots,
    aiHotspotNotes: previousGraph?.aiHotspotNotes ? { ...previousGraph.aiHotspotNotes } : {},
  };

  const freshNotes = await enrichHotspotsWithOllama(graph, effectiveOllama);
  if (Object.keys(freshNotes).length > 0) {
    graph.aiHotspotNotes = { ...(graph.aiHotspotNotes || {}), ...freshNotes };
  }

  const cacheGraphPath = path.join(repoRoot, CONTEXT_DIR, CACHE_DIR, GRAPH_FILE);
  await fs.writeFile(cacheGraphPath, JSON.stringify(graph, null, 2), 'utf-8');

  const summariesPath = path.join(repoRoot, CONTEXT_DIR, SUMMARIES_FILE);
  const summarySnapshot = {
    generatedAt: graph.generatedAt,
    reposScanned: graph.reposScanned,
    totalFilesIndexed: graph.totalFilesIndexed,
    totalCommitsScanned: graph.totalCommitsScanned,
    decisionCount: decisions.length,
    topHotspots: graph.hotspots.slice(0, 10).map((h) => ({
      path: h.path,
      fragileScore: h.fragileScore,
      bugFixes: h.bugFixes,
      reverts: h.reverts,
      commits: h.commits,
      aiSummary: graph.aiHotspotNotes?.[h.path] || undefined,
    })),
  };
  await fs.writeFile(summariesPath, JSON.stringify(summarySnapshot, null, 2), 'utf-8');
  await writeWhyBaseAiBrief(repoRoot, graph, decisions, rules);

  return graph;
}

export async function getOrSyncGraph(repoRoot: string): Promise<WhyBaseGraph> {
  const cached = await loadGraph(repoRoot);
  if (cached) return cached;
  return syncWhyBase(repoRoot);
}

export async function getOrBuildAiBrief(repoRoot: string): Promise<string> {
  const existing = await readWhyBaseAiBriefIfExists(repoRoot);
  if (existing) return existing;

  const cached = await loadGraph(repoRoot);
  if (cached) {
    const [decisions, rules] = await Promise.all([loadDecisions(repoRoot), loadRules(repoRoot)]);
    await writeWhyBaseAiBrief(repoRoot, cached, decisions, rules);
    return (await readWhyBaseAiBriefIfExists(repoRoot)) || '';
  }

  await syncWhyBase(repoRoot);
  return (await readWhyBaseAiBriefIfExists(repoRoot)) || `# ${CONTEXT_BRIEF_FILE}\n`;
}

const WATCH_IGNORE_RE = /(^|[\\/])(\.git|\.ai-context|node_modules|dist|dist-test|build|\.next|coverage|target|vendor)([\\/]|$)/;

export interface WhyBaseWatcher {
  close: () => void;
}

/**
 * Watches source files and `.ai-context/` decisions/rules for live changes
 * and triggers debounced incremental syncs automatically.
 */
export function watchWhyBase(
  repoRoot: string,
  onSynced?: (graph: WhyBaseGraph, changedRelPath: string) => void,
  debounceMs = 600
): WhyBaseWatcher {
  const resolvedRoot = path.resolve(repoRoot);
  let closed = false;
  let timer: NodeJS.Timeout | null = null;
  let syncing = false;
  let rerunPending = false;
  let lastTriggerPath = '';

  const runSync = async (): Promise<void> => {
    if (closed) return;
    if (syncing) {
      rerunPending = true;
      return;
    }
    syncing = true;
    try {
      const graph = await syncWhyBase(resolvedRoot);
      if (!closed && onSynced) {
        onSynced(graph, lastTriggerPath);
      }
    } catch {
      // Ignore transient filesystem errors during rapid saves
    } finally {
      syncing = false;
      if (rerunPending && !closed) {
        rerunPending = false;
        void runSync();
      }
    }
  };

  const schedule = (relFile: string): void => {
    if (closed) return;
    lastTriggerPath = relFile;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void runSync();
    }, debounceMs);
  };

  const watchers: fsSync.FSWatcher[] = [];
  const startWatch = (dir: string, recursive: boolean): void => {
    try {
      const watcher = fsSync.watch(dir, { recursive }, (_event, filename) => {
        if (!filename) return;
        const rel = filename.toString().replace(/\\/g, '/');
        if (WATCH_IGNORE_RE.test(rel)) {
          // Allow decision/rule markdown or yaml edits to refresh UI/rules
          if (!rel.includes('.ai-context/decisions/') && !rel.endsWith('.ai-context/rules.yaml')) {
            return;
          }
        }
        schedule(rel);
      });
      watcher.on('error', () => {});
      watchers.push(watcher);
    } catch {
      // Fallback safely if recursive watch is unsupported on host kernel
    }
  };

  startWatch(resolvedRoot, true);

  return {
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
    },
  };
}
