import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type EditorId = 'auto' | 'code' | 'cursor' | 'antigravity' | 'code-insiders' | 'codium';

interface EditorDef {
  id: Exclude<EditorId, 'auto'>;
  name: string;
  cmd: string;
  processNames: string[];
  appDataDir: string;
}

const EDITORS: EditorDef[] = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    cmd: 'antigravity',
    processNames: ['Antigravity'],
    appDataDir: 'Antigravity',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    cmd: 'cursor',
    processNames: ['Cursor'],
    appDataDir: 'Cursor',
  },
  {
    id: 'code',
    name: 'VS Code',
    cmd: 'code',
    processNames: ['Code'],
    appDataDir: 'Code',
  },
  {
    id: 'code-insiders',
    name: 'VS Code Insiders',
    cmd: 'code-insiders',
    processNames: ['Code - Insiders'],
    appDataDir: 'Code - Insiders',
  },
  {
    id: 'codium',
    name: 'VSCodium',
    cmd: 'codium',
    processNames: ['VSCodium', 'codium'],
    appDataDir: 'VSCodium',
  },
];

export interface EditorStatus {
  id: Exclude<EditorId, 'auto'>;
  name: string;
  cliAvailable: boolean;
  running: boolean;
  projectOpen: boolean;
}

export interface OpenFileResult {
  ok: boolean;
  statusCode: number;
  editorName?: string;
  message: string;
}

export function normalizeFsPath(p: string): string {
  const resolved = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function decodeFileUriToPath(uri: string): string | null {
  try {
    if (!uri.startsWith('file://')) return null;
    const parsed = new URL(uri);
    let fsPath = decodeURIComponent(parsed.pathname);
    // Windows `/C:/foo` -> `C:/foo`
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(fsPath)) {
      fsPath = fsPath.slice(1);
    }
    return normalizeFsPath(fsPath);
  } catch {
    return null;
  }
}

export function isWorkspaceMatch(repoRoot: string, openedFoldersOrUris: string[]): boolean {
  const normRoot = normalizeFsPath(repoRoot);
  for (const item of openedFoldersOrUris) {
    const candidate = item.startsWith('file://') ? decodeFileUriToPath(item) : normalizeFsPath(item);
    if (!candidate) continue;
    if (candidate === normRoot || normRoot.startsWith(`${candidate}/`) || candidate.startsWith(`${normRoot}/`)) {
      return true;
    }
  }
  return false;
}

async function findCommandPath(cmd: string): Promise<string | null> {
  const checker = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(checker, [cmd], { windowsHide: true });
    const first = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

async function isCommandOnPath(cmd: string): Promise<boolean> {
  return Boolean(await findCommandPath(cmd));
}

async function getWindowsProcessInfo(): Promise<Array<{ name: string; title: string }>> {
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-Process | Where-Object { $_.ProcessName -match '^(Code|Code - Insiders|Cursor|Antigravity|VSCodium)$' } | Select-Object ProcessName,MainWindowTitle | ConvertTo-Json -Compress",
      ],
      { windowsHide: true, timeout: 4000 }
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed) as
      | { ProcessName?: string; MainWindowTitle?: string }
      | Array<{ ProcessName?: string; MainWindowTitle?: string }>;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((p) => ({
      name: (p.ProcessName || '').toLowerCase(),
      title: p.MainWindowTitle || '',
    }));
  } catch {
    return [];
  }
}

async function getPosixRunningCommands(): Promise<string> {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'comm='], { timeout: 3000 });
    return stdout.toLowerCase();
  } catch {
    return '';
  }
}

function getStorageJsonPath(appDataDir: string): string {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, appDataDir, 'User', 'globalStorage', 'storage.json');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appDataDir, 'User', 'globalStorage', 'storage.json');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, appDataDir, 'User', 'globalStorage', 'storage.json');
}

async function readOpenedFoldersFromStorage(appDataDir: string): Promise<string[] | null> {
  const storagePath = getStorageJsonPath(appDataDir);
  try {
    const raw = await fs.readFile(storagePath, 'utf-8');
    const parsed = JSON.parse(raw) as {
      windowsState?: {
        lastActiveWindow?: { folder?: string; folderUri?: string; workspaceIdentifier?: { configURIPath?: string } };
        openedWindows?: Array<{ folder?: string; folderUri?: string; workspaceIdentifier?: { configURIPath?: string } }>;
      };
    };
    const uris: string[] = [];
    const collect = (w?: { folder?: string; folderUri?: string; workspaceIdentifier?: { configURIPath?: string } }): void => {
      if (!w) return;
      if (w.folder) uris.push(w.folder);
      if (w.folderUri) uris.push(w.folderUri);
      if (w.workspaceIdentifier?.configURIPath) uris.push(w.workspaceIdentifier.configURIPath);
    };
    for (const win of parsed.windowsState?.openedWindows || []) {
      collect(win);
    }
    if (uris.length === 0) {
      collect(parsed.windowsState?.lastActiveWindow);
    }
    return uris;
  } catch {
    return null;
  }
}

export async function detectEditorsStatus(repoRoot: string): Promise<EditorStatus[]> {
  const repoName = path.basename(path.resolve(repoRoot)).toLowerCase();
  const isWin = process.platform === 'win32';
  const winProcs = isWin ? await getWindowsProcessInfo() : [];
  const posixComms = isWin ? '' : await getPosixRunningCommands();

  const statuses: EditorStatus[] = [];

  for (const ed of EDITORS) {
    const cliAvailable = await isCommandOnPath(ed.cmd);
    let running = false;
    let titleMatches = false;

    if (isWin) {
      const procNamesLower = ed.processNames.map((n) => n.toLowerCase());
      const matching = winProcs.filter((p) => procNamesLower.includes(p.name));
      running = matching.length > 0;
      titleMatches = matching.some((p) => p.title.toLowerCase().includes(repoName));
    } else {
      running = ed.processNames.some((n) => posixComms.includes(n.toLowerCase()));
    }

    let projectOpen = false;
    if (running) {
      if (titleMatches) {
        projectOpen = true;
      } else {
        const opened = await readOpenedFoldersFromStorage(ed.appDataDir);
        if (opened !== null && opened.length > 0) {
          projectOpen = isWorkspaceMatch(repoRoot, opened);
        } else if (!isWin) {
          // On POSIX without populated storage.json, allow when editor is running
          projectOpen = true;
        }
      }
    }

    statuses.push({
      id: ed.id,
      name: ed.name,
      cliAvailable,
      running,
      projectOpen,
    });
  }

  return statuses;
}

const UNSAFE_SHELL_CHARS_RE = /[&|<>^%!\r\n\0"]/;

export async function openFileInRunningEditor(
  repoRoot: string,
  relFilePath: string,
  preferredEditor: EditorId = 'auto'
): Promise<OpenFileResult> {
  const resolvedRoot = path.resolve(repoRoot);
  const absFile = path.resolve(resolvedRoot, relFilePath);
  const relCheck = path.relative(resolvedRoot, absFile);

  if (!relFilePath || relCheck.startsWith('..') || path.isAbsolute(relCheck) || UNSAFE_SHELL_CHARS_RE.test(absFile)) {
    return { ok: false, statusCode: 400, message: 'Invalid file path outside workspace.' };
  }

  try {
    const st = await fs.stat(absFile);
    if (!st.isFile()) {
      return { ok: false, statusCode: 404, message: 'Target is not a file.' };
    }
  } catch {
    return { ok: false, statusCode: 404, message: `File not found: ${relFilePath}` };
  }

  const statuses = await detectEditorsStatus(resolvedRoot);
  const repoName = path.basename(resolvedRoot);

  let target: EditorStatus | undefined;
  if (preferredEditor !== 'auto') {
    target = statuses.find((s) => s.id === preferredEditor);
    if (!target || !target.cliAvailable) {
      return { ok: false, statusCode: 409, message: `${preferredEditor} CLI is not installed on PATH.` };
    }
    if (!target.running) {
      return {
        ok: false,
        statusCode: 409,
        message: `${target.name} is not running. Open "${repoName}" in ${target.name} first.`,
      };
    }
    if (!target.projectOpen) {
      return {
        ok: false,
        statusCode: 409,
        message: `Project "${repoName}" does not appear to be open in ${target.name}. Open this project first.`,
      };
    }
  } else {
    target = statuses.find((s) => s.cliAvailable && s.running && s.projectOpen);
    if (!target) {
      const runningAny = statuses.find((s) => s.cliAvailable && s.running);
      if (runningAny) {
        return {
          ok: false,
          statusCode: 409,
          message: `Open "${repoName}" in ${runningAny.name} first before opening files from WhyBase.`,
        };
      }
      return {
        ok: false,
        statusCode: 409,
        message: `No supported editor is running with "${repoName}" open (checked Antigravity, Cursor, VS Code, VSCodium).`,
      };
    }
  }

  const def = EDITORS.find((e) => e.id === target!.id)!;
  try {
    const resolvedCmd = await findCommandPath(def.cmd);
    if (process.platform === 'win32') {
      if (resolvedCmd && resolvedCmd.toLowerCase().endsWith('.exe')) {
        await execFileAsync(resolvedCmd, ['-r', absFile], { windowsHide: true });
      } else {
        await execFileAsync('cmd.exe', ['/d', '/c', resolvedCmd || def.cmd, '-r', absFile], { windowsHide: true });
      }
    } else {
      await execFileAsync(resolvedCmd || def.cmd, ['-r', absFile]);
    }
    return {
      ok: true,
      statusCode: 200,
      editorName: target.name,
      message: `Opened ${relFilePath} in ${target.name}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, statusCode: 500, message: `Failed to launch ${target.name}: ${msg}` };
  }
}
