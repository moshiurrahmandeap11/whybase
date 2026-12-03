#!/usr/bin/env node

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import pc from 'picocolors';
import { computeBlastRadius } from '../core/blast-radius.js';
import { CONTEXT_BRIEF_FILE, refreshContextBriefIfCached } from '../core/context-brief.js';
import { CONTEXT_DIR, getGuardrailsForPath, recordDecision } from '../core/decisions.js';
import { toPosixPath } from '../core/git-analyzer.js';
import { hasWhyBaseHook, installPostCommitHook, removePostCommitHook } from '../core/git-hook.js';
import { checkOllamaStatus } from '../core/ollama-enricher.js';
import { getOrSyncGraph, loadConfig, syncWhyBase, watchWhyBase } from '../core/store.js';
import { startMcpStdioServer } from '../mcp/server.js';
import { startUiServer } from '../ui/server.js';
import { runInit, VALID_IDE_TARGETS, type IdeTarget } from './init.js';
import { evaluatePrGate, formatPrReportMarkdown, runPrCheck } from './pr-check.js';
import { syncRulesToEditors, type RuleTarget } from './rules-sync.js';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json') as { version?: string };
const CLI_VERSION = pkg.version || '0.1.3';

const program = new Command();

function printBanner(): void {
  console.log('');
  console.log(pc.cyan(`  WHYBASE v${CLI_VERSION}`) + pc.dim('  |  Universal .ai-context MCP Knowledge Server'));
  console.log(pc.dim('  By Moshiur Rahman Deap  |  moshiur.pro'));
  console.log('');
}

program
  .name('whybase')
  .description('Local Knowledge Graph & MCP server giving AI tools memory of why code exists.')
  .version(CLI_VERSION);

program
  .command('init')
  .description('Initialize .ai-context/, index Git & AST graph, and configure active AI editor(s).')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .option('-a, --all', 'Generate MCP configs and rules for all supported editors (Cursor, VS Code, Windsurf, Claude, Continue)', false)
  .option('--ide <editors>', 'Comma-separated editors to configure: cursor,vscode,windsurf,claude,continue,antigravity')
  .option('--local', 'Point MCP config to this local Node CLI build instead of npx', false)
  .option('--ollama', 'Enrich top hotspot summaries using local Ollama during init', false)
  .option('--no-hook', 'Skip installing git post-commit auto-sync hook')
  .option('--no-global', 'Skip modifying global ~/.continue/config.yaml')
  .option('--dry-run', 'Preview planned file writes without modifying anything on disk', false)
  .option('--sync-rules', 'Also sync rules to detected editor rule files (.cursorrules, CLAUDE.md, .continuerules, or AGENTS.md)', false)
  .action(
    async (opts: {
      repo: string;
      all: boolean;
      ide?: string;
      local: boolean;
      ollama: boolean;
      hook: boolean;
      global: boolean;
      dryRun: boolean;
      syncRules: boolean;
    }) => {
      printBanner();
      const repoRoot = path.resolve(opts.repo);
      const ides = opts.ide
        ? opts.ide
            .split(',')
            .map((v) => v.trim().toLowerCase() as IdeTarget)
            .filter((v) => VALID_IDE_TARGETS.includes(v))
        : undefined;
      const result = await runInit({
        repoRoot,
        configureAllIdes: opts.all,
        ides,
        useLocalBin: opts.local,
        useOllama: opts.ollama,
        installHook: opts.hook,
        skipGlobal: !opts.global,
        dryRun: opts.dryRun,
        syncRules: opts.syncRules,
      });

      if (result.dryRun) {
        console.log(pc.cyan('  [DRY RUN] Planned actions (no files modified):'));
        if (result.detectedIdes.length > 0 && !opts.all) {
          console.log(`    - Target IDE(s): ${result.detectedIdes.join(', ')}`);
        }
        for (const action of result.plannedActions) {
          console.log(`    - ${action}`);
        }
        console.log('');
        return;
      }

      const graph = result.graph!;
      const repoCount = graph.reposScanned ?? 0;
      console.log(
        pc.green('  [OK] ') +
          `Indexed ${graph.totalFilesIndexed} code files (${graph.totalCommitsScanned} commits across ${repoCount} git repo${repoCount === 1 ? '' : 's'})`
      );
      console.log(pc.green('  [OK] ') + `Detected ${graph.hotspots.length} fragile/hotspot files`);
      if (!opts.all && result.detectedIdes.length > 0) {
        console.log(pc.cyan('  [IDE] ') + `Active IDE detected: ${result.detectedIdes.join(', ')}`);
      }
      console.log(pc.green('  [OK] ') + `Configured MCP targets: ${result.configuredTargets.join(', ')}`);
      if (result.backupPaths.length > 0) {
        console.log(pc.yellow('  [BK] ') + `Backed up global config -> ${result.backupPaths.join(', ')}`);
      }
      if (result.hookInstalled) {
        console.log(pc.green('  [OK] ') + 'Installed non-blocking git post-commit sync hook');
      }
      if (result.syncedRuleFiles.length > 0) {
        console.log(pc.green('  [OK] ') + `Synced rules: ${result.syncedRuleFiles.join(', ')}`);
      }
      console.log('');
      console.log(pc.dim('  Next: open this project in Cursor, Claude Code, Windsurf, or VS Code Continue.'));
      console.log('');
    }
  );

program
  .command('sync')
  .description('Re-scan Git history and AST dependencies to update .ai-context/.')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .option('--ollama', 'Enrich top hotspot summaries using local Ollama (if running)')
  .action(async (opts: { repo: string; ollama?: boolean }) => {
    const repoRoot = path.resolve(opts.repo);
    const graph = await syncWhyBase(repoRoot, { useOllama: opts.ollama });
    const repoCount = graph.reposScanned ?? 0;
    console.log(
      pc.green('  [OK] ') +
        `Synced ${graph.totalFilesIndexed} files, ${graph.totalCommitsScanned} commits (${repoCount} git repo${repoCount === 1 ? '' : 's'}), ${graph.hotspots.length} hotspots.`
    );
  });

program
  .command('watch')
  .description('Watch workspace files and keep .ai-context/ knowledge graph updated live.')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (opts: { repo: string }) => {
    printBanner();
    const repoRoot = path.resolve(opts.repo);
    const initial = await syncWhyBase(repoRoot);
    console.log(
      pc.green('  [OK] ') + `Initial index: ${initial.totalFilesIndexed} files. Watching for changes...`
    );
    const watcher = watchWhyBase(repoRoot, (graph, changedFile) => {
      console.log(
        pc.cyan('  [SYNC] ') + `${changedFile} -> ${graph.totalFilesIndexed} files indexed`
      );
    });
    process.on('SIGINT', () => {
      watcher.close();
      process.exit(0);
    });
  });

program
  .command('rules-sync')
  .description('Mirror .ai-context/rules.yaml & decisions into .cursorrules, CLAUDE.md, .continuerules, and AGENTS.md.')
  .option('-t, --targets <list>', 'Comma-separated targets: cursor,claude,continue,agents', 'cursor,claude,continue,agents')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (opts: { targets: string; repo: string }) => {
    const repoRoot = path.resolve(opts.repo);
    const valid: RuleTarget[] = ['cursor', 'claude', 'continue', 'agents'];
    const requested = opts.targets
      .split(',')
      .map((t) => t.trim().toLowerCase() as RuleTarget)
      .filter((t) => valid.includes(t));
    const synced = await syncRulesToEditors(repoRoot, requested.length > 0 ? requested : valid);
    console.log(pc.green('  [OK] ') + `Synced guardrails to: ${synced.join(', ')}`);
  });

program
  .command('hook <action>')
  .description('Install or remove the git post-commit auto-sync hook ("install" or "remove").')
  .option('--local', 'Use local Node CLI build inside hook', false)
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (action: string, opts: { local: boolean; repo: string }) => {
    const repoRoot = path.resolve(opts.repo);
    if (action === 'install') {
      const cliEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.js').replace(/\\/g, '/');
      const cmd = opts.local ? `node "${cliEntry}" sync` : 'npx --no-install whybase sync';
      const res = await installPostCommitHook(repoRoot, cmd);
      if (res.installed) {
        console.log(pc.green('  [OK] ') + `Installed post-commit hook -> ${res.hookPath}`);
      } else {
        console.log(pc.yellow('  [>>] ') + (res.reason || 'Could not install git hook'));
      }
    } else if (action === 'remove') {
      const removed = await removePostCommitHook(repoRoot);
      console.log(removed ? pc.green('  [OK] ') + 'Removed WhyBase post-commit hook' : pc.dim('  [--] No WhyBase hook found'));
    } else {
      console.error(pc.red(`  [!!] Unknown hook action "${action}". Use "install" or "remove".`));
      process.exit(1);
    }
  });

program
  .command('serve')
  .description('Start the WhyBase MCP server over stdio (used by AI editors).')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (opts: { repo: string }) => {
    const repoRoot = path.resolve(opts.repo);
    await startMcpStdioServer(repoRoot);
  });

program
  .command('decide <title>')
  .description('Record a permanent architectural decision or edge-case rule in .ai-context/decisions/.')
  .requiredOption('--rule <rule>', 'Actionable rule AI and developers must follow')
  .requiredOption('--context <context>', 'Why this decision exists or what bug caused it')
  .option('--paths <paths>', 'Comma-separated path prefixes (e.g. "src/billing,src/auth")')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (title: string, opts: { rule: string; context: string; paths?: string; repo: string }) => {
    const repoRoot = path.resolve(opts.repo);
    const paths = opts.paths
      ? opts.paths
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
    const saved = await recordDecision(repoRoot, {
      title,
      rule: opts.rule,
      context: opts.context,
      paths,
    });
    await refreshContextBriefIfCached(repoRoot);
    console.log(pc.green('  [OK] ') + `Recorded decision -> ${saved.filePath}`);
  });

program
  .command('inspect <file>')
  .description('Inspect Git history, fragile score, blast radius, and guardrails for a file.')
  .option('-s, --symbol <symbol>', 'Optional exported symbol name to narrow blast radius')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (file: string, opts: { symbol?: string; repo: string }) => {
    const repoRoot = path.resolve(opts.repo);
    const norm = toPosixPath(file);
    const graph = await getOrSyncGraph(repoRoot);
    const entry = graph.files[norm];
    const blast = computeBlastRadius(graph, norm, 5, opts.symbol);
    const guardrails = await getGuardrailsForPath(repoRoot, norm);

    console.log('');
    console.log(pc.cyan(`  File: ${norm}${opts.symbol ? ` (symbol: ${opts.symbol})` : ''}`));
    if (entry?.git) {
      console.log(
        `  Git : ${entry.git.commits} commits | ${entry.git.bugFixes} bug-fixes | ${entry.git.reverts} reverts | fragileScore=${entry.git.fragileScore}`
      );
      for (const c of entry.git.recentCommits.slice(0, 5)) {
        console.log(pc.dim(`        ${c.hash} (${c.date.slice(0, 10)}) ${c.subject}`));
      }
    } else {
      console.log(pc.dim('  Git : No commit history recorded'));
    }

    console.log(`  Blast Radius: ${blast.directDependents.length} direct callers, ${blast.totalImpacted} total impacted`);
    if (blast.directDependents.length > 0) {
      console.log(pc.dim(`        Callers: ${blast.directDependents.join(', ')}`));
    }
    if (blast.symbolCallers && blast.symbolCallers.length > 0) {
      console.log(
        pc.dim(
          `        Symbols: ${blast.symbolCallers.map((s) => `${s.symbol}(${s.callers.length})`).join(', ')}`
        )
      );
    }
    if (guardrails.decisions.length > 0 || guardrails.rules.length > 0) {
      console.log(`  Guardrails  : ${guardrails.rules.length} rules, ${guardrails.decisions.length} decisions`);
    }
    console.log('');
  });

program
  .command('ui')
  .description('Open the local WhyBase knowledge graph, fragile heatmap, and decision dashboard.')
  .option('-p, --port <port>', 'Port for local web dashboard', '4173')
  .option('--no-open', 'Do not auto-open the browser')
  .option('--no-watch', 'Disable live file watcher auto-refresh')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (opts: { port: string; open: boolean; watch: boolean; repo: string }) => {
    printBanner();
    const repoRoot = path.resolve(opts.repo);
    const portNum = parseInt(opts.port, 10) || 4173;
    const handle = await startUiServer(repoRoot, portNum, { watch: opts.watch });
    console.log(pc.green('  [OK] ') + `WhyBase UI running at ${pc.cyan(handle.url)}`);
    console.log(pc.dim('  Press Ctrl+C to stop.'));

    if (opts.open) {
      if (process.platform === 'win32') {
        execFile('cmd', ['/c', 'start', '', handle.url], { windowsHide: true }, () => {});
      } else if (process.platform === 'darwin') {
        execFile('open', [handle.url], () => {});
      } else {
        execFile('xdg-open', [handle.url], () => {});
      }
    }

    process.on('SIGINT', async () => {
      await handle.close();
      process.exit(0);
    });
  });

program
  .command('pr-check')
  .description('Analyze changed files against base branch for blast radius, fragile zones, and guardrails.')
  .option('-b, --base <ref>', 'Base git branch or ref', 'main')
  .option('--markdown', 'Output Markdown report suitable for PR comments', false)
  .option('--fail-on-score <score>', 'Exit with code 1 if any changed file fragileScore >= threshold')
  .option('--max-impact <count>', 'Exit with code 1 if total downstream impacted files exceed limit')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(
    async (opts: {
      base: string;
      markdown: boolean;
      failOnScore?: string;
      maxImpact?: string;
      repo: string;
    }) => {
      const repoRoot = path.resolve(opts.repo);
      const result = await runPrCheck(repoRoot, opts.base);
      if (opts.markdown) {
        console.log(formatPrReportMarkdown(result));
      } else {
        printBanner();
        console.log(pc.cyan(`  PR Check vs ${result.baseRef}`));
        console.log(
          `  Changed files: ${result.changedFiles.length} | Downstream impact: ${result.totalImpactedFiles} | Fragile warnings: ${result.fragileWarnings}`
        );
        for (const r of result.reports) {
          console.log(
            `  - ${r.path} (fragile=${r.fragileScore}, callers=${r.blast.directDependents.length}, impacted=${r.blast.totalImpacted})`
          );
        }
        console.log('');
      }

      const policy = {
        maxFragileScore: opts.failOnScore !== undefined ? Number(opts.failOnScore) : undefined,
        maxImpact: opts.maxImpact !== undefined ? Number(opts.maxImpact) : undefined,
      };
      if (policy.maxFragileScore !== undefined || policy.maxImpact !== undefined) {
        const gate = evaluatePrGate(result, policy);
        if (!gate.passed) {
          console.error(pc.red('  [!!] WhyBase PR Gate failed:'));
          for (const v of gate.violations) console.error(pc.red(`       - ${v}`));
          process.exit(1);
        }
      }
    }
  );

program
  .command('doctor')
  .description('Verify WhyBase .ai-context/ setup, graph cache, hooks, and MCP configuration.')
  .option('-r, --repo <path>', 'Target repository directory', process.cwd())
  .action(async (opts: { repo: string }) => {
    printBanner();
    const repoRoot = path.resolve(opts.repo);
    const ctxDir = path.join(repoRoot, CONTEXT_DIR);

    const check = async (label: string, target: string): Promise<void> => {
      try {
        await fs.access(target);
        console.log(pc.green('  [OK] ') + `${label} (${path.relative(repoRoot, target) || '.'})`);
      } catch {
        console.log(pc.yellow('  [--] ') + `${label} not found`);
      }
    };

    await check('.ai-context directory', ctxDir);
    await check(`AI context brief (.ai-context/${CONTEXT_BRIEF_FILE})`, path.join(ctxDir, CONTEXT_BRIEF_FILE));
    await check('Graph cache', path.join(ctxDir, '.cache', 'graph.json'));
    await check('Workspace .mcp.json', path.join(repoRoot, '.mcp.json'));
    await check('Cursor .cursor/mcp.json', path.join(repoRoot, '.cursor', 'mcp.json'));
    await check('VS Code .vscode/mcp.json', path.join(repoRoot, '.vscode', 'mcp.json'));
    await check('Windsurf .windsurf/mcp.json', path.join(repoRoot, '.windsurf', 'mcp.json'));
    await check('Continue ~/.continue/config.yaml', path.join(os.homedir(), '.continue', 'config.yaml'));
    await check('Cursor rules (.cursorrules)', path.join(repoRoot, '.cursorrules'));
    await check('Claude rules (CLAUDE.md)', path.join(repoRoot, 'CLAUDE.md'));
    await check('Continue rules (.continuerules)', path.join(repoRoot, '.continuerules'));

    const hookActive = await hasWhyBaseHook(repoRoot);
    console.log(
      (hookActive ? pc.green('  [OK] ') : pc.yellow('  [--] ')) +
        `Git post-commit hook: ${hookActive ? 'installed' : 'not installed'}`
    );

    const cfg = await loadConfig(repoRoot);
    const ollama = await checkOllamaStatus(cfg.ollama.baseUrl);
    console.log(
      pc.cyan('  [--] ') +
        `Max git commits: ${cfg.maxGitCommits} | Ollama API: ${ollama.online ? `online (${ollama.models.length} models)` : 'offline'} (enricher ${cfg.ollama.enabled ? 'enabled' : 'disabled'})`
    );
    console.log('');
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(pc.red(`  [!!] ${msg}`));
  process.exit(1);
});
