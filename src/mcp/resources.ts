import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getGuardrailsForPath } from '../core/decisions.js';
import { getOrSyncGraph } from '../core/store.js';

export function registerWhyBaseResources(server: McpServer, repoRoot: string): void {
  server.registerResource(
    'overview',
    'whybase://overview',
    {
      title: 'Project Overview',
      description: 'High-level WhyBase summary of indexed files, commits, and top hotspots.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const graph = await getOrSyncGraph(repoRoot);
      const lines = [
        `# WhyBase Project Context`,
        `- Files Indexed: ${graph.totalFilesIndexed}`,
        `- Commits Scanned: ${graph.totalCommitsScanned}`,
        `- Generated At: ${graph.generatedAt}`,
        '',
        `## Top Fragile Zones`,
        ...graph.hotspots
          .slice(0, 10)
          .map((h) => `- \`${h.path}\` (score: ${h.fragileScore}, fixes: ${h.bugFixes}, reverts: ${h.reverts})`),
      ];
      return {
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: lines.join('\n') }],
      };
    }
  );

  server.registerResource(
    'guardrails',
    'whybase://guardrails',
    {
      title: 'Project Guardrails & Decisions',
      description: 'Engineering rules and recorded ADRs from .ai-context/.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const { rules, decisions } = await getGuardrailsForPath(repoRoot);
      const lines = [
        `# Engineering Guardrails`,
        ...rules.map((r) => `- **[${r.severity.toUpperCase()}]** ${r.rule}`),
        '',
        `# Architectural Decisions`,
        ...decisions.map((d) => `## ${d.title}\n- Rule: ${d.rule}\n- Context: ${d.context}`),
      ];
      return {
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: lines.join('\n') }],
      };
    }
  );

  server.registerResource(
    'hotspots',
    'whybase://hotspots',
    {
      title: 'Fragile Zones',
      description: 'Files with high bug-fix frequency and churn.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const graph = await getOrSyncGraph(repoRoot);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(graph.hotspots.slice(0, 15), null, 2),
          },
        ],
      };
    }
  );
}
