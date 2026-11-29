export interface CommitSummary {
  hash: string;
  date: string;
  author: string;
  subject: string;
  isBugFix: boolean;
  isRevert: boolean;
}

export interface FileGitStats {
  path: string;
  commits: number;
  bugFixes: number;
  reverts: number;
  lastModified: string;
  authors: string[];
  recentCommits: CommitSummary[];
  coChangedWith: Record<string, number>;
  fragileScore: number;
}

export interface AstNodeInfo {
  path: string;
  language: string;
  exports: string[];
  imports: string[];
  importedSymbols?: Record<string, string[]>;
  resolvedDeps: string[];
  resolvedSymbolDeps?: Record<string, string[]>;
  routeHints: string[];
  mtimeMs?: number;
}

export interface DecisionRecord {
  id: string;
  title: string;
  context: string;
  rule: string;
  paths: string[];
  createdAt: string;
  filePath: string;
  source?: 'human' | 'ai-mcp';
  status?: 'human-reviewed' | 'ai-unreviewed';
}

export interface GuardrailRule {
  id: string;
  rule: string;
  paths: string[];
  severity: 'warn' | 'must';
  source: 'rules.yaml' | 'decision';
}

export interface HotspotTuningConfig {
  minScore?: number;
  bugFixWeight?: number;
  revertWeight?: number;
  commitWeight?: number;
  bugFixKeywords?: string[];
}

export interface WhyBaseConfig {
  version: string;
  ignore: string[];
  maxGitCommits: number;
  hotspots?: HotspotTuningConfig;
  ollama: {
    enabled: boolean;
    baseUrl: string;
    model: string;
  };
}

export interface WhyBaseGraph {
  version: string;
  generatedAt: string;
  repoRoot: string;
  reposScanned?: number;
  totalCommitsScanned: number;
  totalFilesIndexed: number;
  files: Record<
    string,
    {
      git?: FileGitStats;
      ast?: AstNodeInfo;
    }
  >;
  dependents: Record<string, string[]>;
  symbolDependents?: Record<string, Record<string, string[]>>;
  hotspots: FileGitStats[];
  aiHotspotNotes?: Record<string, string>;
}

export interface BlastRadiusResult {
  target: string;
  targetSymbol?: string;
  directDependents: string[];
  transitiveDependents: Array<{ path: string; hops: number }>;
  symbolCallers?: Array<{ symbol: string; callers: string[] }>;
  affectedRoutes: string[];
  relatedTests: string[];
  totalImpacted: number;
}
