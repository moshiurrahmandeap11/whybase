import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CommitSummary, FileGitStats, HotspotTuningConfig } from './types.js';

const execFileAsync = promisify(execFile);

const COMMIT_MARKER = '__WHYBASE_COMMIT__';
const DEFAULT_BUG_FIX_RE = /\b(fix|fixed|fixes|bug|hotfix|patch|race|crash|issue|resolve|workaround|regression|prevent|guard)\b/i;
const REVERT_RE = /\brevert\b/i;

function compileBugFixRegex(keywords?: string[]): RegExp {
  if (!keywords || keywords.length === 0) return DEFAULT_BUG_FIX_RE;
  const escaped = keywords.map((k) => k.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
  if (escaped.length === 0) return DEFAULT_BUG_FIX_RE;
  return new RegExp(`\\b(${escaped.join('|')})\\b`, 'i');
}

const HOTSPOT_CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.php',
  '.rs',
  '.java',
  '.vue',
  '.svelte',
  '.sql',
  '.prisma',
]);

const IGNORED_FILENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'cargo.lock',
  'poetry.lock',
]);

export function isAnalyzableCodeFile(filePath: string): boolean {
  const base = path.posix.basename(filePath).toLowerCase();
  if (IGNORED_FILENAMES.has(base)) return false;
  const ext = path.posix.extname(base);
  return HOTSPOT_CODE_EXTENSIONS.has(ext);
}

const SKIP_DISCOVERY_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-test',
  'build',
  '.next',
  '.ai-context',
  'coverage',
  'venv',
  '.venv',
  'target',
  'vendor',
]);

export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Discovers Git repositories under `repoRoot`.
 * If `repoRoot/.git` exists, returns `[repoRoot]`.
 * Otherwise scans subdirectories (up to `maxDepth`) for nested `.git` repos.
 */
export async function discoverGitRepos(repoRoot: string, maxDepth = 2): Promise<string[]> {
  const resolvedRoot = path.resolve(repoRoot);
  if (await pathExists(path.join(resolvedRoot, '.git'))) {
    return [resolvedRoot];
  }

  const repos: string[] = [];

  async function scan(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_DISCOVERY_DIRS.has(entry.name)) continue;

      const childDir = path.join(dir, entry.name);
      if (await pathExists(path.join(childDir, '.git'))) {
        repos.push(childDir);
      } else if (depth < maxDepth) {
        await scan(childDir, depth + 1);
      }
    }
  }

  await scan(resolvedRoot, 1);
  return repos.sort();
}

async function runGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

function recencyWeight(isoDate: string): number {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return 1.0;
  const ageDays = Math.max(0, (Date.now() - ts) / 86_400_000);
  if (ageDays <= 30) return 1.25;
  if (ageDays <= 180) return 1.0;
  if (ageDays <= 365) return 0.65;
  return 0.4;
}

export interface GitAnalysisOutput {
  totalCommitsScanned: number;
  reposScanned: number;
  fileStats: Record<string, FileGitStats>;
  hotspots: FileGitStats[];
}

interface MutableScoreWeights {
  weightedBugFixes: number;
  weightedReverts: number;
}

async function analyzeSingleRepo(
  gitRoot: string,
  workspaceRoot: string,
  maxCommits: number,
  bugFixRe: RegExp,
  fileStats: Record<string, FileGitStats>,
  authorSets: Record<string, Set<string>>,
  scoreWeights: Record<string, MutableScoreWeights>
): Promise<number> {
  const raw = await runGit(gitRoot, [
    'log',
    '-M',
    '-n',
    String(maxCommits),
    `--format=${COMMIT_MARKER}%H%x09%aI%x09%an%x09%s`,
    '--name-status',
    '--no-merges',
  ]);

  if (!raw) return 0;

  const relPrefix = toPosixPath(path.relative(workspaceRoot, gitRoot));
  const prefixPath = (p: string): string => (relPrefix && relPrefix !== '.' ? `${relPrefix}/${p}` : p);

  // Maps historical renamed paths -> latest canonical path (log walks newest -> oldest)
  const renameAliasMap = new Map<string, string>();
  const resolveCanonical = (p: string): string => {
    let cur = p;
    const seen = new Set<string>();
    while (renameAliasMap.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = renameAliasMap.get(cur)!;
    }
    return cur;
  };

  let commitsInRepo = 0;
  const blocks = raw.split(COMMIT_MARKER).filter((b) => b.trim().length > 0);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const [hash, date, author, ...subjectParts] = lines[0].split('\t');
    const subject = subjectParts.join('\t') || '';
    if (!hash) continue;

    commitsInRepo++;
    const isBugFix = bugFixRe.test(subject);
    const isRevert = REVERT_RE.test(subject);
    const weight = recencyWeight(date || '');
    const commitSummary: CommitSummary = {
      hash: hash.slice(0, 8),
      date: date || '',
      author: author || 'unknown',
      subject,
      isBugFix,
      isRevert,
    };

    const changedSet = new Set<string>();
    for (const statusLine of lines.slice(1)) {
      const cols = statusLine.split('\t');
      const status = cols[0] || '';
      if (status.startsWith('R') && cols.length >= 3) {
        const oldPath = toPosixPath(cols[1]);
        const newPath = resolveCanonical(toPosixPath(cols[2]));
        renameAliasMap.set(oldPath, newPath);
        if (!newPath.startsWith('.ai-context/') && isAnalyzableCodeFile(newPath)) {
          changedSet.add(prefixPath(newPath));
        }
      } else if (cols.length >= 2) {
        const rawPath = resolveCanonical(toPosixPath(cols[1]));
        if (!rawPath.startsWith('.ai-context/') && isAnalyzableCodeFile(rawPath)) {
          changedSet.add(prefixPath(rawPath));
        }
      }
    }

    const changedFiles = Array.from(changedSet);

    for (const filePath of changedFiles) {
      if (!fileStats[filePath]) {
        fileStats[filePath] = {
          path: filePath,
          commits: 0,
          bugFixes: 0,
          reverts: 0,
          lastModified: date || '',
          authors: [],
          recentCommits: [],
          coChangedWith: {},
          fragileScore: 0,
        };
        authorSets[filePath] = new Set();
        scoreWeights[filePath] = { weightedBugFixes: 0, weightedReverts: 0 };
      }

      const stat = fileStats[filePath];
      const sw = scoreWeights[filePath];
      stat.commits++;
      if (isBugFix) {
        stat.bugFixes++;
        sw.weightedBugFixes += weight;
      }
      if (isRevert) {
        stat.reverts++;
        sw.weightedReverts += weight;
      }
      if (!stat.lastModified && date) stat.lastModified = date;
      if (author) authorSets[filePath].add(author);
      if (stat.recentCommits.length < 8) {
        stat.recentCommits.push(commitSummary);
      }

      if (changedFiles.length <= 20) {
        for (const peer of changedFiles) {
          if (peer !== filePath) {
            stat.coChangedWith[peer] = (stat.coChangedWith[peer] || 0) + 1;
          }
        }
      }
    }
  }

  return commitsInRepo;
}

/**
 * Analyzes repository commit history (supporting both single repos and
 * multi-repo parent workspaces, rename tracking, and time-decay scoring)
 * to compute churn, bug-fix hotspots, reverts, and co-change coupling per file.
 */
export async function analyzeGitHistory(
  repoRoot: string,
  maxCommits = 400,
  tuning: HotspotTuningConfig = {}
): Promise<GitAnalysisOutput> {
  const resolvedRoot = path.resolve(repoRoot);
  const gitRepos = await discoverGitRepos(resolvedRoot);

  if (gitRepos.length === 0) {
    return { totalCommitsScanned: 0, reposScanned: 0, fileStats: {}, hotspots: [] };
  }

  const bugFixRe = compileBugFixRegex(tuning.bugFixKeywords);
  const bugFixWeight = tuning.bugFixWeight ?? 3;
  const revertWeight = tuning.revertWeight ?? 5;
  const commitWeight = tuning.commitWeight ?? 0.5;
  const minScore = tuning.minScore ?? 0;

  const fileStats: Record<string, FileGitStats> = {};
  const authorSets: Record<string, Set<string>> = {};
  const scoreWeights: Record<string, MutableScoreWeights> = {};
  let totalCommitsScanned = 0;

  const perRepoLimit =
    gitRepos.length === 1
      ? maxCommits
      : Math.max(120, Math.floor(maxCommits / Math.min(gitRepos.length, 3)));

  for (const gitRoot of gitRepos) {
    totalCommitsScanned += await analyzeSingleRepo(
      gitRoot,
      resolvedRoot,
      perRepoLimit,
      bugFixRe,
      fileStats,
      authorSets,
      scoreWeights
    );
  }

  for (const [filePath, stat] of Object.entries(fileStats)) {
    stat.authors = Array.from(authorSets[filePath]);
    const sw = scoreWeights[filePath] || { weightedBugFixes: stat.bugFixes, weightedReverts: stat.reverts };
    stat.fragileScore = Number(
      (
        sw.weightedBugFixes * bugFixWeight +
        sw.weightedReverts * revertWeight +
        Math.min(stat.commits, 20) * commitWeight
      ).toFixed(1)
    );
  }

  const hotspots = Object.values(fileStats)
    .filter((s) => (s.bugFixes > 0 || s.reverts > 0 || s.commits >= 3) && s.fragileScore >= minScore)
    .sort((a, b) => b.fragileScore - a.fragileScore)
    .slice(0, 30);

  return {
    totalCommitsScanned,
    reposScanned: gitRepos.length,
    fileStats,
    hotspots,
  };
}

/**
 * Fetches recent commit history specifically touching a symbol (via `git log -S --follow`),
 * resolving the owning git repository in multi-repo workspaces.
 */
export async function getSymbolHistory(
  repoRoot: string,
  filePath: string,
  symbol: string
): Promise<CommitSummary[]> {
  const resolvedRoot = path.resolve(repoRoot);
  const normFile = toPosixPath(filePath);
  const gitRepos = await discoverGitRepos(resolvedRoot);

  // Match longest prefix first so nested sub-repos resolve accurately
  const sortedRepos = [...gitRepos].sort((a, b) => b.length - a.length);

  let targetRepo = resolvedRoot;
  let relFileInRepo = normFile;

  for (const gitRoot of sortedRepos) {
    const prefix = toPosixPath(path.relative(resolvedRoot, gitRoot));
    if (!prefix || prefix === '.') {
      targetRepo = gitRoot;
      relFileInRepo = normFile;
      break;
    }
    if (normFile.startsWith(`${prefix}/`)) {
      targetRepo = gitRoot;
      relFileInRepo = normFile.slice(prefix.length + 1);
      break;
    }
  }

  const raw = await runGit(targetRepo, [
    'log',
    '--follow',
    '-n',
    '10',
    '-S',
    symbol,
    '--format=%H%x09%aI%x09%an%x09%s',
    '--',
    relFileInRepo,
  ]);
  if (!raw) return [];

  const commits: CommitSummary[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [hash, date, author, ...subjectParts] = trimmed.split('\t');
    const subject = subjectParts.join('\t') || '';
    commits.push({
      hash: (hash || '').slice(0, 8),
      date: date || '',
      author: author || 'unknown',
      subject,
      isBugFix: DEFAULT_BUG_FIX_RE.test(subject),
      isRevert: REVERT_RE.test(subject),
    });
  }
  return commits;
}
