import type { FileGitStats, WhyBaseConfig, WhyBaseGraph } from './types.js';

export interface OllamaStatus {
  online: boolean;
  models: string[];
}

export async function checkOllamaStatus(baseUrl = 'http://127.0.0.1:11434'): Promise<OllamaStatus> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  try {
    const resp = await fetch(`${cleanBase}/api/tags`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!resp.ok) return { online: false, models: [] };
    const data = (await resp.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models || []).map((m) => m.name || '').filter(Boolean);
    return { online: true, models };
  } catch {
    return { online: false, models: [] };
  }
}

async function summarizeHotspot(
  baseUrl: string,
  model: string,
  hotspot: FileGitStats
): Promise<string | null> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const commitLines = hotspot.recentCommits
    .slice(0, 6)
    .map((c) => `- ${c.subject}`)
    .join('\n');

  const prompt = [
    `In 1-2 concise sentences (no markdown bullets), explain why "${hotspot.path}" is fragile or risky to edit based on these recent commits:`,
    commitLines,
  ].join('\n');

  try {
    const resp = await fetch(`${cleanBase}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { response?: string };
    const text = (data.response || '').trim().replace(/\s+/g, ' ');
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Optionally enriches top fragile hotspots with concise local Ollama summaries.
 * Fails gracefully if Ollama is offline or model is unavailable.
 */
export async function enrichHotspotsWithOllama(
  graph: WhyBaseGraph,
  ollamaConfig: WhyBaseConfig['ollama'],
  maxHotspots = 5
): Promise<Record<string, string>> {
  if (!ollamaConfig.enabled) return {};

  const status = await checkOllamaStatus(ollamaConfig.baseUrl);
  if (!status.online) return {};

  const modelToUse =
    status.models.includes(ollamaConfig.model) || status.models.length === 0
      ? ollamaConfig.model
      : status.models[0];

  const summaries: Record<string, string> = {};
  const candidates = graph.hotspots
    .filter((h) => h.bugFixes > 0 || h.reverts > 0)
    .slice(0, maxHotspots);

  for (const hotspot of candidates) {
    const summary = await summarizeHotspot(ollamaConfig.baseUrl, modelToUse, hotspot);
    if (summary) {
      summaries[hotspot.path] = summary;
    }
  }

  return summaries;
}
