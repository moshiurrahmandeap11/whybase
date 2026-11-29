import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import type { DecisionRecord, GuardrailRule } from './types.js';
import { toPosixPath } from './git-analyzer.js';

export const CONTEXT_DIR = '.ai-context';
export const DECISIONS_DIR = 'decisions';
export const RULES_FILE = 'rules.yaml';

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'decision'
  );
}

function globToRegExp(glob: string): RegExp {
  let re = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

export function matchesPathScope(targetPath: string, patterns: string[]): boolean {
  if (patterns.length === 0) return true;
  const normTarget = toPosixPath(targetPath);

  return patterns.some((rawPattern) => {
    const pattern = toPosixPath(rawPattern).replace(/\/+$/, '');
    if (!pattern || pattern === '*' || pattern === '**') return true;
    if (!pattern.includes('*') && !pattern.includes('?')) {
      return normTarget === pattern || normTarget.startsWith(`${pattern}/`);
    }
    return globToRegExp(pattern).test(normTarget);
  });
}

export async function loadRules(repoRoot: string): Promise<GuardrailRule[]> {
  const rulesPath = path.join(repoRoot, CONTEXT_DIR, RULES_FILE);
  try {
    const raw = await fs.readFile(rulesPath, 'utf-8');
    const parsed = YAML.parse(raw) as {
      rules?: Array<{ id?: string; rule?: string; paths?: string[]; severity?: 'warn' | 'must' } | string>;
    };
    if (!parsed?.rules || !Array.isArray(parsed.rules)) return [];

    return parsed.rules
      .map((item, idx): GuardrailRule | null => {
        if (typeof item === 'string') {
          return {
            id: `rule-${idx + 1}`,
            rule: item,
            paths: [],
            severity: 'must',
            source: 'rules.yaml',
          };
        }
        if (!item?.rule) return null;
        return {
          id: item.id || `rule-${idx + 1}`,
          rule: item.rule,
          paths: Array.isArray(item.paths) ? item.paths : [],
          severity: item.severity === 'warn' ? 'warn' : 'must',
          source: 'rules.yaml',
        };
      })
      .filter((r): r is GuardrailRule => r !== null);
  } catch {
    return [];
  }
}

export async function saveRules(repoRoot: string, rules: GuardrailRule[]): Promise<void> {
  const dir = path.join(repoRoot, CONTEXT_DIR);
  await fs.mkdir(dir, { recursive: true });
  const payload = {
    rules: rules.map((r) => ({
      id: r.id,
      severity: r.severity,
      paths: r.paths,
      rule: r.rule,
    })),
  };
  await fs.writeFile(path.join(dir, RULES_FILE), YAML.stringify(payload), 'utf-8');
}

export async function addRule(
  repoRoot: string,
  input: { rule: string; severity?: 'warn' | 'must'; paths?: string[] }
): Promise<GuardrailRule> {
  const existing = await loadRules(repoRoot);
  const next: GuardrailRule = {
    id: slugify(input.rule).slice(0, 32) || `rule-${existing.length + 1}`,
    rule: input.rule.trim(),
    severity: input.severity === 'warn' ? 'warn' : 'must',
    paths: (input.paths || []).map(toPosixPath).filter(Boolean),
    source: 'rules.yaml',
  };
  await saveRules(repoRoot, [...existing, next]);
  return next;
}

export async function deleteRule(repoRoot: string, id: string): Promise<boolean> {
  const existing = await loadRules(repoRoot);
  const filtered = existing.filter((r) => r.id !== id);
  if (filtered.length === existing.length) return false;
  await saveRules(repoRoot, filtered);
  return true;
}

export async function loadDecisions(repoRoot: string): Promise<DecisionRecord[]> {
  const dir = path.join(repoRoot, CONTEXT_DIR, DECISIONS_DIR);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const records: DecisionRecord[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const absPath = path.join(dir, entry.name);
    const relPath = toPosixPath(path.relative(repoRoot, absPath));
    try {
      const content = await fs.readFile(absPath, 'utf-8');
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
      if (fmMatch) {
        const meta = (YAML.parse(fmMatch[1]) || {}) as {
          id?: string;
          title?: string;
          rule?: string;
          paths?: string[];
          createdAt?: string;
          source?: 'human' | 'ai-mcp';
          status?: 'human-reviewed' | 'ai-unreviewed';
        };
        records.push({
          id: meta.id || entry.name.replace(/\.md$/, ''),
          title: meta.title || entry.name,
          context: fmMatch[2].trim(),
          rule: meta.rule || '',
          paths: Array.isArray(meta.paths) ? meta.paths : [],
          createdAt: meta.createdAt || '',
          filePath: relPath,
          source: meta.source || 'human',
          status: meta.status || (meta.source === 'ai-mcp' ? 'ai-unreviewed' : 'human-reviewed'),
        });
      } else {
        records.push({
          id: entry.name.replace(/\.md$/, ''),
          title: entry.name,
          context: content.trim(),
          rule: '',
          paths: [],
          createdAt: '',
          filePath: relPath,
        });
      }
    } catch {
      // Skip malformed decision files
    }
  }
  return records;
}

async function writeDecisionFile(absPath: string, record: DecisionRecord): Promise<void> {
  const frontmatter = YAML.stringify({
    id: record.id,
    title: record.title,
    rule: record.rule,
    paths: record.paths,
    source: record.source || 'human',
    status: record.status || 'human-reviewed',
    createdAt: record.createdAt,
  }).trimEnd();
  const body = `---\n${frontmatter}\n---\n\n${record.context.trim()}\n`;
  await fs.writeFile(absPath, body, 'utf-8');
}

export async function recordDecision(
  repoRoot: string,
  input: {
    title: string;
    context: string;
    rule: string;
    paths?: string[];
    source?: 'human' | 'ai-mcp';
    status?: 'human-reviewed' | 'ai-unreviewed';
  }
): Promise<DecisionRecord> {
  const dir = path.join(repoRoot, CONTEXT_DIR, DECISIONS_DIR);
  await fs.mkdir(dir, { recursive: true });

  const existing = await fs.readdir(dir).catch(() => []);
  const numericPrefixes = existing
    .map((f) => parseInt(f.split('-')[0], 10))
    .filter((n) => !Number.isNaN(n));
  const nextNum = (numericPrefixes.length > 0 ? Math.max(...numericPrefixes) : 0) + 1;
  const padded = String(nextNum).padStart(3, '0');
  const id = `${padded}-${slugify(input.title)}`;
  const fileName = `${id}.md`;
  const absPath = path.join(dir, fileName);
  const createdAt = new Date().toISOString();
  const paths = (input.paths || []).map(toPosixPath).filter(Boolean);
  const source = input.source || 'human';
  const status = input.status || (source === 'ai-mcp' ? 'ai-unreviewed' : 'human-reviewed');

  const record: DecisionRecord = {
    id,
    title: input.title,
    context: input.context.trim(),
    rule: input.rule,
    paths,
    source,
    status,
    createdAt,
    filePath: toPosixPath(path.relative(repoRoot, absPath)),
  };
  await writeDecisionFile(absPath, record);
  return record;
}

export async function updateDecision(
  repoRoot: string,
  id: string,
  patch: {
    title?: string;
    rule?: string;
    context?: string;
    paths?: string[];
    status?: 'human-reviewed' | 'ai-unreviewed';
  }
): Promise<DecisionRecord | null> {
  const decisions = await loadDecisions(repoRoot);
  const existing = decisions.find((d) => d.id === id);
  if (!existing) return null;

  const updated: DecisionRecord = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    rule: patch.rule !== undefined ? patch.rule.trim() : existing.rule,
    context: patch.context !== undefined ? patch.context.trim() : existing.context,
    paths: patch.paths !== undefined ? patch.paths.map(toPosixPath).filter(Boolean) : existing.paths,
    status: patch.status !== undefined ? patch.status : existing.status,
  };
  await writeDecisionFile(path.join(repoRoot, existing.filePath), updated);
  return updated;
}

export async function deleteDecision(repoRoot: string, id: string): Promise<boolean> {
  const decisions = await loadDecisions(repoRoot);
  const existing = decisions.find((d) => d.id === id);
  if (!existing) return false;
  try {
    await fs.unlink(path.join(repoRoot, existing.filePath));
    return true;
  } catch {
    return false;
  }
}

export async function getGuardrailsForPath(
  repoRoot: string,
  targetPath?: string,
  query?: string
): Promise<{ rules: GuardrailRule[]; decisions: DecisionRecord[] }> {
  const [rules, decisions] = await Promise.all([loadRules(repoRoot), loadDecisions(repoRoot)]);
  const q = query?.trim().toLowerCase() || '';

  const filteredRules = rules.filter((r) => {
    const pathOk = !targetPath || matchesPathScope(targetPath, r.paths);
    const queryOk =
      !q ||
      r.rule.toLowerCase().includes(q) ||
      r.id.toLowerCase().includes(q) ||
      r.paths.some((p) => p.toLowerCase().includes(q));
    return pathOk && queryOk;
  });

  const filteredDecisions = decisions.filter((d) => {
    const pathOk = !targetPath || matchesPathScope(targetPath, d.paths);
    const queryOk =
      !q ||
      d.title.toLowerCase().includes(q) ||
      d.rule.toLowerCase().includes(q) ||
      d.context.toLowerCase().includes(q) ||
      d.paths.some((p) => p.toLowerCase().includes(q));
    return pathOk && queryOk;
  });

  return { rules: filteredRules, decisions: filteredDecisions };
}
