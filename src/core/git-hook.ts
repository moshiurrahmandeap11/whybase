import fs from 'node:fs/promises';
import path from 'node:path';
import { discoverGitRepos } from './git-analyzer.js';

const HOOK_START = '# --- WHYBASE POST-COMMIT HOOK START ---';
const HOOK_END = '# --- WHYBASE POST-COMMIT HOOK END ---';

async function resolveHooksDir(gitRepoRoot: string): Promise<string | null> {
  const dotGit = path.join(gitRepoRoot, '.git');
  try {
    const st = await fs.stat(dotGit);
    if (st.isDirectory()) {
      return path.join(dotGit, 'hooks');
    }
    if (st.isFile()) {
      const raw = await fs.readFile(dotGit, 'utf-8');
      const m = raw.match(/^gitdir:\s*(.+)$/im);
      if (m) {
        const resolved = path.resolve(gitRepoRoot, m[1].trim());
        return path.join(resolved, 'hooks');
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function hasWhyBaseHook(repoRoot: string): Promise<boolean> {
  const repos = await discoverGitRepos(repoRoot);
  if (repos.length === 0) return false;

  for (const gitRepo of repos) {
    const hooksDir = await resolveHooksDir(gitRepo);
    if (!hooksDir) continue;
    try {
      const content = await fs.readFile(path.join(hooksDir, 'post-commit'), 'utf-8');
      if (content.includes(HOOK_START)) return true;
    } catch {
      // continue checking remaining repos
    }
  }
  return false;
}

/**
 * Installs a non-blocking git post-commit hook across the repo (or all nested
 * sub-repos in a multi-repo workspace) to keep `.ai-context/` synced.
 */
export async function installPostCommitHook(
  repoRoot: string,
  commandToRun = 'npx --no-install whybase sync'
): Promise<{ installed: boolean; hookPath: string; hooksInstalled: number; reason?: string }> {
  const resolvedWorkspace = path.resolve(repoRoot);
  const repos = await discoverGitRepos(resolvedWorkspace);
  if (repos.length === 0) {
    return { installed: false, hookPath: '', hooksInstalled: 0, reason: 'No git repository found' };
  }

  const snippet = [
    HOOK_START,
    `(${commandToRun} --repo "${resolvedWorkspace.replace(/\\/g, '/')}" >/dev/null 2>&1 &)`,
    HOOK_END,
  ].join('\n');
  const blockRe = new RegExp(`${HOOK_START}[\\s\\S]*?${HOOK_END}`, 'm');

  let hooksInstalled = 0;
  let firstHookPath = '';

  for (const gitRepo of repos) {
    const hooksDir = await resolveHooksDir(gitRepo);
    if (!hooksDir) continue;

    await fs.mkdir(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, 'post-commit');

    let existing = '';
    try {
      existing = await fs.readFile(hookPath, 'utf-8');
    } catch {
      existing = '#!/bin/sh\n';
    }

    const nextContent = blockRe.test(existing)
      ? existing.replace(blockRe, snippet)
      : `${existing}${existing.endsWith('\n') || existing.length === 0 ? '' : '\n'}${snippet}\n`;

    await fs.writeFile(hookPath, nextContent, { encoding: 'utf-8', mode: 0o755 });
    try {
      await fs.chmod(hookPath, 0o755);
    } catch {
      // Windows chmod is a no-op
    }

    if (!firstHookPath) firstHookPath = hookPath;
    hooksInstalled++;
  }

  return {
    installed: hooksInstalled > 0,
    hookPath: firstHookPath,
    hooksInstalled,
  };
}

export async function removePostCommitHook(repoRoot: string): Promise<boolean> {
  const repos = await discoverGitRepos(repoRoot);
  let removedAny = false;
  const blockRe = new RegExp(`\\r?\\n?${HOOK_START}[\\s\\S]*?${HOOK_END}\\r?\\n?`, 'm');

  for (const gitRepo of repos) {
    const hooksDir = await resolveHooksDir(gitRepo);
    if (!hooksDir) continue;
    const hookPath = path.join(hooksDir, 'post-commit');
    try {
      const existing = await fs.readFile(hookPath, 'utf-8');
      if (!blockRe.test(existing)) continue;
      const cleaned = existing.replace(blockRe, '\n').trim();
      if (!cleaned || cleaned === '#!/bin/sh') {
        await fs.unlink(hookPath);
      } else {
        await fs.writeFile(hookPath, `${cleaned}\n`, { encoding: 'utf-8', mode: 0o755 });
      }
      removedAny = true;
    } catch {
      // ignore missing hook
    }
  }
  return removedAny;
}
