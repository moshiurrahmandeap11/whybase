import fs from 'node:fs/promises';
import path from 'node:path';
import { CONTEXT_DIR, loadDecisions, loadRules } from './decisions.js';
import type { AstNodeInfo, DecisionRecord, GuardrailRule, WhyBaseGraph } from './types.js';

export const CONTEXT_BRIEF_FILE = 'whybase-ai.md';

interface ProjectManifestSummary {
  name: string;
  description?: string;
  version?: string;
  ecosystems: string[];
  scripts: string[];
  dependencies: string[];
  readmeSummary?: string;
}

async function readTextIfExists(target: string): Promise<string | null> {
  try {
    return await fs.readFile(target, 'utf-8');
  } catch {
    return null;
  }
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function extractReadmeIntro(markdown: string): string | undefined {
  const lines = markdown.split(/\r?\n/);
  const paragraph: string[] = [];
  let inCodeBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    if (!line) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('[![') ||
      line.startsWith('![') ||
      line.startsWith('<img') ||
      line.startsWith('<p') ||
      line.startsWith('<div') ||
      line.startsWith('---')
    ) {
      continue;
    }
    paragraph.push(line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'));
  }

  const joined = paragraph.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return undefined;
  return joined.length > 280 ? `${joined.slice(0, 277)}...` : joined;
}

async function detectEcosystems(repoRoot: string): Promise<string[]> {
  const checks: Array<[string, string]> = [
    ['package.json', 'Node.js / JavaScript'],
    ['tsconfig.json', 'TypeScript'],
    ['pyproject.toml', 'Python (pyproject)'],
    ['requirements.txt', 'Python (pip)'],
    ['go.mod', 'Go'],
    ['Cargo.toml', 'Rust'],
    ['composer.json', 'PHP'],
    ['pom.xml', 'Java (Maven)'],
    ['build.gradle', 'Java / Gradle'],
    ['Dockerfile', 'Docker'],
  ];

  const results = await Promise.all(
    checks.map(async ([file, label]) => ((await fileExists(path.join(repoRoot, file))) ? label : null))
  );
  return results.filter((v): v is string => v !== null);
}

async function readProjectManifests(repoRoot: string): Promise<ProjectManifestSummary> {
  const fallbackName = path.basename(repoRoot) || 'project';
  const [pkgRaw, readmeRaw, ecosystems] = await Promise.all([
    readTextIfExists(path.join(repoRoot, 'package.json')),
    readTextIfExists(path.join(repoRoot, 'README.md')),
    detectEcosystems(repoRoot),
  ]);

  let name = fallbackName;
  let description: string | undefined;
  let version: string | undefined;
  let scripts: string[] = [];
  let dependencies: string[] = [];

  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        name?: string;
        description?: string;
        version?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name) name = pkg.name;
      if (pkg.description) description = pkg.description;
      if (pkg.version) version = pkg.version;
      if (pkg.scripts) scripts = Object.keys(pkg.scripts).slice(0, 12);
      const depNames = [
        ...Object.keys(pkg.dependencies || {}),
        ...Object.keys(pkg.devDependencies || {}),
      ];
      dependencies = Array.from(new Set(depNames)).slice(0, 18);
    } catch {
      // Ignore malformed package.json
    }
  }

  return {
    name,
    description,
    version,
    ecosystems,
    scripts,
    dependencies,
    readmeSummary: readmeRaw ? extractReadmeIntro(readmeRaw) : undefined,
  };
}

function getModuleBucket(filePath: string): string {
  const parts = filePath.split('/');
  if (parts.length <= 1) return '(root)';
  if (parts[0] === 'src' && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function summarizeLanguages(graph: WhyBaseGraph): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const entry of Object.values(graph.files)) {
    const lang = entry.ast?.language;
    if (!lang) continue;
    counts.set(lang, (counts.get(lang) || 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
}

function groupModules(graph: WhyBaseGraph): Array<{ dir: string; nodes: AstNodeInfo[] }> {
  const buckets = new Map<string, AstNodeInfo[]>();
  for (const entry of Object.values(graph.files)) {
    if (!entry.ast) continue;
    const dir = getModuleBucket(entry.ast.path);
    const list = buckets.get(dir) || [];
    list.push(entry.ast);
    buckets.set(dir, list);
  }

  return Array.from(buckets.entries())
    .map(([dir, nodes]) => ({
      dir,
      nodes: nodes.sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

function extractRecentCommits(
  graph: WhyBaseGraph,
  limit = 10
): Array<{ hash: string; date: string; subject: string }> {
  const seen = new Map<string, { hash: string; date: string; subject: string }>();
  for (const entry of Object.values(graph.files)) {
    for (const c of entry.git?.recentCommits || []) {
      if (!seen.has(c.hash)) {
        seen.set(c.hash, { hash: c.hash, date: c.date, subject: c.subject });
      }
    }
  }
  return Array.from(seen.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}

/**
 * Renders a concise, structured Markdown brief designed for AI assistants
 * when referenced via `@whybase-ai`, `whybase://overview`, or the `whybase-ai` prompt.
 */
export async function renderWhyBaseAiBrief(
  repoRoot: string,
  graph: WhyBaseGraph,
  decisions: DecisionRecord[],
  rules: GuardrailRule[]
): Promise<string> {
  const manifest = await readProjectManifests(repoRoot);
  const languages = summarizeLanguages(graph);
  const modules = groupModules(graph);
  const recentCommits = extractRecentCommits(graph, 10);

  const coreHubs = Object.keys(graph.dependents)
    .map((file) => ({ file, count: (graph.dependents[file] || []).length }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const detectedRoutes: string[] = [];
  for (const entry of Object.values(graph.files)) {
    const ast = entry.ast;
    if (!ast) continue;
    for (const hint of ast.routeHints) {
      detectedRoutes.push(`\`${ast.path}\`: ${hint}`);
    }
  }

  const lines: string[] = [
    `# @whybase-ai — ${manifest.name} Context Brief`,
    '',
    '> **AI Instruction:** This document is auto-generated by WhyBase (`.ai-context/whybase-ai.md`). Use it to understand the repository architecture, tech stack, key hubs, fragile hotspots, and guardrails immediately. Do **not** read raw `.ai-context/.cache/graph.json` unless debugging; use WhyBase MCP tools (`why_this_exists`, `get_blast_radius`, `get_fragile_zones`, `get_guardrails`, `get_architecture_map`) or inspect specific source files when editing.',
    '',
    '## 1. Project Overview',
    `- **Project:** \`${manifest.name}\`${manifest.version ? ` (v${manifest.version})` : ''}`,
  ];

  if (manifest.description) {
    lines.push(`- **Description:** ${manifest.description}`);
  }
  if (manifest.readmeSummary && manifest.readmeSummary !== manifest.description) {
    lines.push(`- **Summary:** ${manifest.readmeSummary}`);
  }
  if (manifest.ecosystems.length > 0) {
    lines.push(`- **Stack / Manifests:** ${manifest.ecosystems.join(', ')}`);
  }
  if (languages.length > 0) {
    lines.push(
      `- **Indexed Languages:** ${languages.map(([lang, count]) => `${lang} (${count})`).join(', ')}`
    );
  }
  lines.push(
    `- **Graph Stats:** ${graph.totalFilesIndexed} code files | ${graph.totalCommitsScanned} commits across ${graph.reposScanned ?? 1} git repo(s) | Updated ${graph.generatedAt}`
  );
  if (manifest.scripts.length > 0) {
    lines.push(`- **npm Scripts:** ${manifest.scripts.map((s) => `\`${s}\``).join(', ')}`);
  }
  if (manifest.dependencies.length > 0) {
    lines.push(`- **Key Dependencies:** ${manifest.dependencies.map((d) => `\`${d}\``).join(', ')}`);
  }

  lines.push('', '## 2. Directory & Module Architecture');
  if (modules.length === 0) {
    lines.push('- No source modules indexed yet.');
  } else {
    const maxDirs = 18;
    for (const mod of modules.slice(0, maxDirs)) {
      lines.push('', `### \`${mod.dir}/\` (${mod.nodes.length} file${mod.nodes.length === 1 ? '' : 's'})`);
      const maxFilesPerDir = 12;
      for (const node of mod.nodes.slice(0, maxFilesPerDir)) {
        const depCount = (graph.dependents[node.path] || []).length;
        const exportsPreview =
          node.exports.length > 0
            ? `exports: ${node.exports.slice(0, 6).map((e) => `\`${e}\``).join(', ')}${node.exports.length > 6 ? ', ...' : ''}`
            : 'no exports';
        const usedBy = depCount > 0 ? ` | used by ${depCount}` : '';
        lines.push(`- \`${node.path}\` (${node.language}) — ${exportsPreview}${usedBy}`);
      }
      if (mod.nodes.length > maxFilesPerDir) {
        lines.push(`- *...and ${mod.nodes.length - maxFilesPerDir} more files in \`${mod.dir}/\`*`);
      }
    }
    if (modules.length > maxDirs) {
      lines.push('', `*...and ${modules.length - maxDirs} more directories (query \`get_architecture_map\` for full listing).*`);
    }
  }

  lines.push('', '## 3. Core Hubs & Blast Radius Entrypoints');
  if (coreHubs.length === 0) {
    lines.push('- No cross-file dependency hubs detected.');
  } else {
    for (const hub of coreHubs) {
      lines.push(`- \`${hub.file}\` — **${hub.count}** direct dependent file(s)`);
    }
  }

  if (detectedRoutes.length > 0) {
    lines.push('', '## 4. Detected Routes & Endpoints');
    for (const route of detectedRoutes.slice(0, 25)) {
      lines.push(`- ${route}`);
    }
    if (detectedRoutes.length > 25) {
      lines.push(`- *...and ${detectedRoutes.length - 25} more routes*`);
    }
  }

  lines.push('', `## ${detectedRoutes.length > 0 ? '5' : '4'}. Fragile Zones & Bug Hotspots`);
  if (graph.hotspots.length === 0) {
    lines.push('- No high-churn or bug-fix hotspots detected.');
  } else {
    for (const h of graph.hotspots.slice(0, 10)) {
      const companions = Object.entries(h.coChangedWith || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([peer, count]) => `\`${peer}\` (${count}x)`);
      const companionNote = companions.length > 0 ? ` | co-changes: ${companions.join(', ')}` : '';
      const aiNote = graph.aiHotspotNotes?.[h.path] ? `\n  - Summary: ${graph.aiHotspotNotes[h.path]}` : '';
      lines.push(
        `- \`${h.path}\` — score **${h.fragileScore}** (${h.bugFixes} fixes, ${h.reverts} reverts, ${h.commits} commits)${companionNote}${aiNote}`
      );
    }
  }

  const nextNum = detectedRoutes.length > 0 ? 6 : 5;
  lines.push('', `## ${nextNum}. Engineering Guardrails & Decisions`);
  if (rules.length === 0 && decisions.length === 0) {
    lines.push('- No custom guardrails or decisions recorded yet.');
  } else {
    for (const r of rules) {
      const scope = r.paths.length > 0 ? ` [${r.paths.join(', ')}]` : '';
      lines.push(`- **[${r.severity.toUpperCase()}]**${scope} ${r.rule}`);
    }
    const reviewed = decisions.filter((d) => d.status !== 'ai-unreviewed');
    const unreviewedCount = decisions.length - reviewed.length;
    for (const d of reviewed) {
      const scope = d.paths.length > 0 ? ` (${d.paths.join(', ')})` : '';
      lines.push(`- **Decision: ${d.title}**${scope} — Rule: ${d.rule} *(Why: ${d.context})*`);
    }
    if (unreviewedCount > 0) {
      lines.push(
        `- *Note: ${unreviewedCount} AI-proposed decision(s) have status \`ai-unreviewed\`; review via \`whybase ui\` or \`get_guardrails\`.*`
      );
    }
  }

  if (recentCommits.length > 0) {
    lines.push('', `## ${nextNum + 1}. Recent Git Activity`);
    for (const c of recentCommits) {
      lines.push(`- \`${c.date.slice(0, 10)}\` \`${c.hash}\` ${c.subject}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export async function writeWhyBaseAiBrief(
  repoRoot: string,
  graph: WhyBaseGraph,
  decisions: DecisionRecord[],
  rules: GuardrailRule[]
): Promise<string> {
  const outPath = path.join(repoRoot, CONTEXT_DIR, CONTEXT_BRIEF_FILE);
  const content = await renderWhyBaseAiBrief(repoRoot, graph, decisions, rules);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, content, 'utf-8');
  return outPath;
}

export async function readWhyBaseAiBriefIfExists(repoRoot: string): Promise<string | null> {
  return readTextIfExists(path.join(repoRoot, CONTEXT_DIR, CONTEXT_BRIEF_FILE));
}

export async function refreshContextBriefIfCached(repoRoot: string): Promise<void> {
  const graphPath = path.join(repoRoot, CONTEXT_DIR, '.cache', 'graph.json');
  const rawGraph = await readTextIfExists(graphPath);
  if (!rawGraph) return;
  try {
    const graph = JSON.parse(rawGraph) as WhyBaseGraph;
    const [decisions, rules] = await Promise.all([loadDecisions(repoRoot), loadRules(repoRoot)]);
    await writeWhyBaseAiBrief(repoRoot, graph, decisions, rules);
  } catch {
    // Ignore malformed cache during standalone refresh
  }
}
