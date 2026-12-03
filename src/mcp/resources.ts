import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getGuardrailsForPath } from '../core/decisions.js';
import { getOrBuildAiBrief, getOrSyncGraph } from '../core/store.js';

export function registerWhyBaseResources(server: McpServer, repoRoot: string): void {
  server.registerResource(
    'overview',
    'whybase://overview',
    {
      title: 'Project Overview (@whybase-ai)',
      description: 'Full WhyBase project context brief: stack, architecture, hubs, hotspots, routes, and guardrails.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const brief = await getOrBuildAiBrief(repoRoot);
      return {
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: brief }],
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

  server.registerPrompt(
    'whybase-ai',
    {
      title: 'WhyBase Project Context (@whybase-ai)',
      description: 'Loads the full live project overview, architecture map, blast hubs, fragile hotspots, and guardrails.',
    },
    async () => {
      const brief = await getOrBuildAiBrief(repoRoot);
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: brief,
            },
          },
        ],
      };
    }
  );
}
