import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { computeBlastRadius } from '../core/blast-radius.js';
import { refreshContextBriefIfCached } from '../core/context-brief.js';
import { getGuardrailsForPath, recordDecision } from '../core/decisions.js';
import { getSymbolHistory, toPosixPath } from '../core/git-analyzer.js';
import { getOrSyncGraph } from '../core/store.js';

function textResponse(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: 'text', text }] };
}

export function registerWhyBaseTools(server: McpServer, repoRoot: string): void {
  server.registerTool(
    'get_architecture_map',
    {
      title: 'Get Architecture Map',
      description: 'Returns high-level module directories, entrypoints, detected API routes, and file export summaries.',
      inputSchema: {
        focus: z.string().optional().describe('Optional path prefix to filter modules (e.g. "src/core").'),
        limit: z.number().int().min(1).max(100).optional().describe('Max modules to return (default 40).'),
      },
    },
    async ({ focus, limit }) => {
      const graph = await getOrSyncGraph(repoRoot);
      const maxItems = limit ?? 40;
      const focusNorm = focus ? toPosixPath(focus) : undefined;

      const entries = Object.values(graph.files)
        .filter((f) => f.ast)
        .filter((f) => !focusNorm || f.ast!.path.startsWith(focusNorm));

      const routes: string[] = [];
      const modules = entries.slice(0, maxItems).map((f) => {
        const ast = f.ast!;
        for (const r of ast.routeHints) routes.push(`${ast.path}: ${r}`);
        return {
          path: ast.path,
          language: ast.language,
          exports: ast.exports.slice(0, 10),
          dependencies: ast.resolvedDeps,
          dependentCount: (graph.dependents[ast.path] || []).length,
        };
      });

      return textResponse({
        totalFilesIndexed: graph.totalFilesIndexed,
        totalCommitsScanned: graph.totalCommitsScanned,
        detectedRoutes: routes,
        modules,
      });
    }
  );

  server.registerTool(
    'why_this_exists',
    {
      title: 'Why This Exists',
      description: 'Explains why a file or symbol exists using Git commit history, bug-fix context, AI summary, co-changed files, symbol callers, and recorded ADRs.',
      inputSchema: {
        path: z.string().describe('Workspace-relative file path (e.g. "src/auth/guard.ts").'),
        symbol: z.string().optional().describe('Optional function, class, or variable name to inspect in git history and callers.'),
      },
    },
    async ({ path: targetPath, symbol }) => {
      const normPath = toPosixPath(targetPath);
      const graph = await getOrSyncGraph(repoRoot);
      const entry = graph.files[normPath];
      const guardrails = await getGuardrailsForPath(repoRoot, normPath);
      const symbolCommits = symbol ? await getSymbolHistory(repoRoot, normPath, symbol) : [];
      const symbolCallers = symbol
        ? graph.symbolDependents?.[normPath]?.[symbol] || []
        : undefined;

      const coChanged = Object.entries(entry?.git?.coChangedWith || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([peer, count]) => ({ path: peer, coChanges: count }));

      return textResponse({
        path: normPath,
        symbol: symbol || null,
        aiHotspotSummary: graph.aiHotspotNotes?.[normPath] || null,
        ast: entry?.ast || null,
        symbolCallers,
        gitHistory: entry?.git
          ? {
              commits: entry.git.commits,
              bugFixes: entry.git.bugFixes,
              reverts: entry.git.reverts,
              fragileScore: entry.git.fragileScore,
              authors: entry.git.authors,
              recentCommits: entry.git.recentCommits,
              topCoChangedFiles: coChanged,
            }
          : null,
        symbolHistory: symbolCommits,
        applicableDecisions: guardrails.decisions,
        applicableRules: guardrails.rules,
      });
    }
  );

  server.registerTool(
    'get_blast_radius',
    {
      title: 'Get Blast Radius',
      description: 'Calculates direct callers, symbol-level callers, transitive dependents, affected routes, and related tests if the target file or symbol is modified.',
      inputSchema: {
        path: z.string().describe('Workspace-relative file path to evaluate impact for.'),
        symbol: z.string().optional().describe('Optional exported symbol name to narrow direct callers.'),
        maxDepth: z.number().int().min(1).max(10).optional().describe('Max traversal depth (default 5).'),
      },
    },
    async ({ path: targetPath, symbol, maxDepth }) => {
      const graph = await getOrSyncGraph(repoRoot);
      const result = computeBlastRadius(graph, targetPath, maxDepth ?? 5, symbol);
      return textResponse(result);
    }
  );

  server.registerTool(
    'get_fragile_zones',
    {
      title: 'Get Fragile Zones',
      description: 'Lists the highest-risk files ranked by time-weighted bug-fix commits, reverts, churn, and co-changed coupling.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('Max hotspot files to return (default 15).'),
      },
    },
    async ({ limit }) => {
      const graph = await getOrSyncGraph(repoRoot);
      const hotspots = graph.hotspots.slice(0, limit ?? 15).map((h) => ({
        path: h.path,
        fragileScore: h.fragileScore,
        bugFixes: h.bugFixes,
        reverts: h.reverts,
        commits: h.commits,
        lastModified: h.lastModified,
        aiSummary: graph.aiHotspotNotes?.[h.path] || null,
        topCoChangedFiles: Object.entries(h.coChangedWith || {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([peer, count]) => ({ path: peer, coChanges: count })),
        recentFixSubjects: h.recentCommits.filter((c) => c.isBugFix || c.isRevert).map((c) => c.subject),
      }));
      return textResponse({ hotspots });
    }
  );

  server.registerTool(
    'get_guardrails',
    {
      title: 'Get Guardrails',
      description: 'Returns project-wide, path-scoped, or keyword-searched engineering rules and architectural decisions.',
      inputSchema: {
        path: z.string().optional().describe('Optional file path to filter scoped rules and decisions.'),
        query: z.string().optional().describe('Optional search keyword across rule text, ADR titles, and context.'),
      },
    },
    async ({ path: targetPath, query }) => {
      const guardrails = await getGuardrailsForPath(repoRoot, targetPath, query);
      return textResponse(guardrails);
    }
  );

  server.registerTool(
    'record_decision',
    {
      title: 'Record Architectural Decision',
      description: 'Saves a permanent architectural decision or edge-case warning into .ai-context/decisions/ so all AI tools remember it.',
      inputSchema: {
        title: z.string().min(3).describe('Short title of the decision (e.g. "Payment webhook idempotency lock").'),
        context: z.string().min(5).describe('Why this decision was made or what bug/constraint caused it.'),
        rule: z.string().min(3).describe('Actionable rule for future AI/human edits.'),
        paths: z.array(z.string()).optional().describe('Optional scoped file/directory prefixes (e.g. ["src/billing"]).'),
      },
    },
    async ({ title, context, rule, paths }) => {
      const record = await recordDecision(repoRoot, {
        title,
        context,
        rule,
        paths,
        source: 'ai-mcp',
        status: 'ai-unreviewed',
      });
      await refreshContextBriefIfCached(repoRoot);
      return textResponse({
        saved: true,
        reviewNote: 'Saved with status "ai-unreviewed". A human can approve it in whybase ui or via git review.',
        decision: record,
      });
    }
  );
}
