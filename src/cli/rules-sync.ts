import fs from 'node:fs/promises';
import path from 'node:path';
import { getGuardrailsForPath } from '../core/decisions.js';
import { getOrSyncGraph } from '../core/store.js';

export type RuleTarget = 'cursor' | 'claude' | 'continue' | 'agents';

const TARGET_FILES: Record<RuleTarget, string> = {
  cursor: '.cursorrules',
  claude: 'CLAUDE.md',
  continue: '.continuerules',
  agents: 'AGENTS.md',
};

const BLOCK_START = '<!-- WHYBASE:START -->';
const BLOCK_END = '<!-- WHYBASE:END -->';

export async function renderWhyBaseRulesBlock(repoRoot: string): Promise<string> {
  const [{ rules, decisions }, graph] = await Promise.all([
    getGuardrailsForPath(repoRoot),
    getOrSyncGraph(repoRoot),
  ]);

  const lines: string[] = [
    BLOCK_START,
    '# WhyBase Project Guardrails & Context',
    '*(Auto-synced from `.ai-context/` — edit `.ai-context/rules.yaml` or run `npx whybase decide`)*',
    '',
    '## Rules',
  ];

  if (rules.length === 0) {
    lines.push('- Check WhyBase MCP tools (`why_this_exists`, `get_blast_radius`) before refactoring shared code.');
  } else {
    for (const r of rules) {
      const scope = r.paths.length > 0 ? ` [${r.paths.join(', ')}]` : '';
      lines.push(`- **[${r.severity.toUpperCase()}]**${scope} ${r.rule}`);
    }
  }

  const reviewedDecisions = decisions.filter((d) => d.status !== 'ai-unreviewed');
  if (reviewedDecisions.length > 0) {
    lines.push('', '## Architectural Decisions');
    for (const d of reviewedDecisions) {
      const scope = d.paths.length > 0 ? ` (${d.paths.join(', ')})` : '';
      lines.push(`- **${d.title}**${scope}: ${d.rule || d.context}`);
    }
  }

  if (graph.hotspots.length > 0) {
    lines.push('', '## Fragile Zones (Check Before Editing)');
    for (const h of graph.hotspots.slice(0, 5)) {
      lines.push(`- \`${h.path}\` — ${h.bugFixes} bug fixes, ${h.reverts} reverts (score ${h.fragileScore})`);
    }
  }

  lines.push(BLOCK_END);
  return lines.join('\n');
}

async function upsertManagedBlock(filePath: string, block: string): Promise<void> {
  let existing = '';
  try {
    existing = await fs.readFile(filePath, 'utf-8');
  } catch {
    existing = '';
  }

  const blockRe = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}`, 'm');
  let nextContent: string;
  if (blockRe.test(existing)) {
    nextContent = existing.replace(blockRe, block);
  } else if (existing.trim().length > 0) {
    const sep = existing.endsWith('\n') ? '\n' : '\n\n';
    nextContent = `${existing}${sep}${block}\n`;
  } else {
    nextContent = `${block}\n`;
  }

  await fs.writeFile(filePath, nextContent.endsWith('\n') ? nextContent : `${nextContent}\n`, 'utf-8');
}

export async function syncRulesToEditors(
  repoRoot: string,
  targets: RuleTarget[] = ['cursor', 'claude', 'continue', 'agents']
): Promise<string[]> {
  const block = await renderWhyBaseRulesBlock(repoRoot);
  const updated: string[] = [];

  for (const target of targets) {
    const fileName = TARGET_FILES[target];
    if (!fileName) continue;
    const absPath = path.join(repoRoot, fileName);
    await upsertManagedBlock(absPath, block);
    updated.push(fileName);
  }

  return updated;
}
