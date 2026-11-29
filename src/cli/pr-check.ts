import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { computeBlastRadius } from '../core/blast-radius.js';
import { getGuardrailsForPath } from '../core/decisions.js';
import { discoverGitRepos, toPosixPath } from '../core/git-analyzer.js';
import { syncWhyBase } from '../core/store.js';
import type { BlastRadiusResult, DecisionRecord, GuardrailRule } from '../core/types.js';

const execFileAsync = promisify(execFile);

export interface PrFileReport {
  path: string;
  fragileScore: number;
  bugFixes: number;
  blast: BlastRadiusResult;
  decisions: DecisionRecord[];
  rules: GuardrailRule[];
}

export interface PrCheckResult {
  baseRef: string;
  changedFiles: string[];
  reports: PrFileReport[];
  totalImpactedFiles: number;
  fragileWarnings: number;
}

export interface PrGatePolicy {
  maxFragileScore?: number;
  maxImpact?: number;
}

export interface PrGateEvaluation {
  passed: boolean;
  violations: string[];
}

export function evaluatePrGate(result: PrCheckResult, policy: PrGatePolicy): PrGateEvaluation {
  const violations: string[] = [];
  if (typeof policy.maxFragileScore === 'number') {
    for (const r of result.reports) {
      if (r.fragileScore >= policy.maxFragileScore) {
        violations.push(`${r.path} fragileScore (${r.fragileScore}) >= threshold (${policy.maxFragileScore})`);
      }
    }
  }
  if (typeof policy.maxImpact === 'number' && result.totalImpactedFiles > policy.maxImpact) {
    violations.push(
      `Total downstream impacted files (${result.totalImpactedFiles}) > maxImpact (${policy.maxImpact})`
    );
  }
  return {
    passed: violations.length === 0,
    violations,
  };
}

async function getChangedFiles(repoRoot: string, baseRef: string): Promise<string[]> {
  const resolvedRoot = path.resolve(repoRoot);
  const gitRepos = await discoverGitRepos(resolvedRoot);
  const allChanged = new Set<string>();

  for (const gitRoot of gitRepos) {
    const relPrefix = toPosixPath(path.relative(resolvedRoot, gitRoot));
    const prefixPath = (f: string): string => (relPrefix && relPrefix !== '.' ? `${relPrefix}/${f}` : f);

    const tryGit = async (args: string[]): Promise<string[] | null> => {
      try {
        const { stdout } = await execFileAsync('git', args, { cwd: gitRoot, windowsHide: true });
        return stdout
          .split(/\r?\n/)
          .map((l) => toPosixPath(l.trim()))
          .filter((f) => f.length > 0 && !f.startsWith('.ai-context/'))
          .map(prefixPath);
      } catch {
        return null;
      }
    };

    const files =
      (await tryGit(['diff', '--name-only', `${baseRef}...HEAD`])) ??
      (await tryGit(['diff', '--name-only', 'HEAD~1', 'HEAD'])) ??
      (await tryGit(['diff', '--name-only'])) ??
      [];

    for (const f of files) allChanged.add(f);
  }

  return Array.from(allChanged).sort();
}

export async function runPrCheck(repoRoot: string, baseRef = 'main'): Promise<PrCheckResult> {
  const [changedFiles, graph] = await Promise.all([
    getChangedFiles(repoRoot, baseRef),
    syncWhyBase(repoRoot),
  ]);

  const reports: PrFileReport[] = [];
  const impactedSet = new Set<string>();
  let fragileWarnings = 0;

  for (const filePath of changedFiles) {
    const entry = graph.files[filePath];
    const blast = computeBlastRadius(graph, filePath);
    const guardrails = await getGuardrailsForPath(repoRoot, filePath);
    const fragileScore = entry?.git?.fragileScore || 0;
    const bugFixes = entry?.git?.bugFixes || 0;

    if (fragileScore >= 4 || bugFixes > 0) {
      fragileWarnings++;
    }
    for (const dep of blast.transitiveDependents) {
      impactedSet.add(dep.path);
    }

    reports.push({
      path: filePath,
      fragileScore,
      bugFixes,
      blast,
      decisions: guardrails.decisions,
      rules: guardrails.rules,
    });
  }

  return {
    baseRef,
    changedFiles,
    reports,
    totalImpactedFiles: impactedSet.size,
    fragileWarnings,
  };
}

export function formatPrReportMarkdown(result: PrCheckResult): string {
  const lines: string[] = [
    '## WhyBase PR Context & Blast-Radius Report',
    '',
    `- **Changed Files:** ${result.changedFiles.length}`,
    `- **Total Downstream Impacted Files:** ${result.totalImpactedFiles}`,
    `- **Fragile Zone Warnings:** ${result.fragileWarnings}`,
    '',
  ];

  if (result.reports.length === 0) {
    lines.push('No changed source files detected against `' + result.baseRef + '`.');
    return lines.join('\n');
  }

  lines.push('| File | Fragile Score | Direct Callers | Total Impact | Guardrails |');
  lines.push('| :--- | :---: | :---: | :---: | :---: |');
  for (const r of result.reports) {
    const guardCount = r.decisions.length + r.rules.length;
    lines.push(
      `| \`${r.path}\` | ${r.fragileScore} | ${r.blast.directDependents.length} | ${r.blast.totalImpacted} | ${guardCount} |`
    );
  }

  const flagged = result.reports.filter((r) => r.fragileScore >= 4 || r.decisions.length > 0);
  if (flagged.length > 0) {
    lines.push('', '### Warnings & Recorded Decisions');
    for (const r of flagged) {
      lines.push(`- **\`${r.path}\`** (fragileScore: ${r.fragileScore}, bugFixes: ${r.bugFixes})`);
      for (const d of r.decisions) {
        lines.push(`  - Decision (${d.title}): ${d.rule}`);
      }
    }
  }

  return lines.join('\n');
}
