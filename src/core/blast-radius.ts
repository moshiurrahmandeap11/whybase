import type { BlastRadiusResult, WhyBaseGraph } from './types.js';

const TEST_FILE_RE = /(\.(test|spec)\.|^test\/|^tests\/|__tests__)/i;

/**
 * Traverses reverse dependencies from a target file (and optionally filters direct
 * callers down to a specific exported symbol) to compute direct callers, transitive
 * dependents, symbol-level callers, affected routes, and related test files.
 */
export function computeBlastRadius(
  graph: WhyBaseGraph,
  targetPath: string,
  maxDepth = 5,
  symbol?: string
): BlastRadiusResult {
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const symMap = graph.symbolDependents?.[normalized] || {};

  const symbolCallers = Object.entries(symMap)
    .map(([sym, callers]) => ({ symbol: sym, callers: [...callers].sort() }))
    .sort((a, b) => b.callers.length - a.callers.length || a.symbol.localeCompare(b.symbol));

  let directDependents = graph.dependents[normalized] || [];
  if (symbol) {
    const exact = symMap[symbol] || [];
    const wildcard = symMap['*'] || [];
    const combined = Array.from(new Set([...exact, ...wildcard])).sort();
    if (combined.length > 0 || Object.keys(symMap).length > 0) {
      directDependents = combined;
    }
  }

  const visited = new Map<string, number>();
  const queue: Array<{ path: string; hops: number }> = directDependents.map((p) => ({
    path: p,
    hops: 1,
  }));

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current.path) || current.path === normalized) continue;
    visited.set(current.path, current.hops);

    if (current.hops < maxDepth) {
      const nextCallers = graph.dependents[current.path] || [];
      for (const caller of nextCallers) {
        if (!visited.has(caller) && caller !== normalized) {
          queue.push({ path: caller, hops: current.hops + 1 });
        }
      }
    }
  }

  const transitiveDependents = Array.from(visited.entries())
    .map(([path, hops]) => ({ path, hops }))
    .sort((a, b) => a.hops - b.hops || a.path.localeCompare(b.path));

  const affectedRoutes = new Set<string>();
  const relatedTests = new Set<string>();

  const checkFile = (filePath: string): void => {
    const entry = graph.files[filePath];
    if (entry?.ast?.routeHints) {
      for (const route of entry.ast.routeHints) {
        affectedRoutes.add(`${filePath} (${route})`);
      }
    }
    if (TEST_FILE_RE.test(filePath)) {
      relatedTests.add(filePath);
    }
  };

  checkFile(normalized);
  for (const dep of transitiveDependents) {
    checkFile(dep.path);
  }

  return {
    target: normalized,
    ...(symbol ? { targetSymbol: symbol } : {}),
    directDependents,
    transitiveDependents,
    ...(symbolCallers.length > 0 ? { symbolCallers } : {}),
    affectedRoutes: Array.from(affectedRoutes),
    relatedTests: Array.from(relatedTests),
    totalImpacted: transitiveDependents.length,
  };
}
