import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import type { AstNodeInfo } from './types.js';
import { toPosixPath } from './git-analyzer.js';

const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-test',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.ai-context',
  'coverage',
  'venv',
  '.venv',
  '__pycache__',
  'target',
  'vendor',
]);

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.php',
  '.rs',
  '.java',
]);

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

interface TsPathRule {
  prefix: string;
  suffix: string;
  targets: string[];
}

interface TsConfigEntry {
  dir: string;
  baseUrl: string;
  paths: TsPathRule[];
}

interface WorkspaceResolutionIndex {
  tsConfigs: TsConfigEntry[];
  packageDirs: Map<string, string>;
  goModules: Array<{ dir: string; moduleName: string }>;
  psr4Maps: Array<{ dir: string; nsPrefix: string; targetDir: string }>;
  javaPathSuffixes: Map<string, string>;
}

function detectLanguage(ext: string): string {
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'javascript';
  if (ext === '.py') return 'python';
  if (ext === '.go') return 'go';
  if (ext === '.php') return 'php';
  if (ext === '.rs') return 'rust';
  if (ext === '.java') return 'java';
  return 'unknown';
}

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function addSymbolImport(map: Map<string, Set<string>>, spec: string, sym: string): void {
  let set = map.get(spec);
  if (!set) {
    set = new Set();
    map.set(spec, set);
  }
  set.add(sym);
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function parseTypeScriptOrJs(relPath: string, content: string, ext: string): AstNodeInfo {
  const scriptKind =
    ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ext === '.js' || ext === '.mjs' || ext === '.cjs'
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;

  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const imports = new Set<string>();
  const importedSymbolsMap = new Map<string, Set<string>>();
  const exportsList = new Set<string>();
  const routeHints = new Set<string>();

  if (/^.*\/(app|pages)\/api\/.*\.(ts|js|tsx|jsx)$/.test('/' + relPath)) {
    routeHints.add(`API route: ${relPath}`);
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      imports.add(spec);
      const clause = node.importClause;
      if (clause) {
        if (clause.name) addSymbolImport(importedSymbolsMap, spec, 'default');
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            addSymbolImport(importedSymbolsMap, spec, el.propertyName?.text || el.name.text);
          }
        } else if (bindings && ts.isNamespaceImport(bindings)) {
          addSymbolImport(importedSymbolsMap, spec, '*');
        }
      } else {
        addSymbolImport(importedSymbolsMap, spec, '*');
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      imports.add(spec);
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const origName = el.propertyName?.text || el.name.text;
          addSymbolImport(importedSymbolsMap, spec, origName);
          exportsList.add(el.name.text);
        }
      } else {
        addSymbolImport(importedSymbolsMap, spec, '*');
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (ts.isStringLiteral(arg)) {
          imports.add(arg.text);
          addSymbolImport(importedSymbolsMap, arg.text, '*');
        }
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require' && node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (ts.isStringLiteral(arg)) {
          imports.add(arg.text);
          addSymbolImport(importedSymbolsMap, arg.text, '*');
        }
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text.toLowerCase();
        if (['get', 'post', 'put', 'patch', 'delete'].includes(method) && node.arguments.length >= 1) {
          const first = node.arguments[0];
          if (ts.isStringLiteral(first) && first.text.startsWith('/')) {
            routeHints.add(`${method.toUpperCase()} ${first.text}`);
          }
        }
      }
    }

    if (hasExportModifier(node)) {
      if (ts.isFunctionDeclaration(node) && node.name) {
        exportsList.add(node.name.text);
      } else if (ts.isClassDeclaration(node) && node.name) {
        exportsList.add(node.name.text);
      } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
        exportsList.add(node.name.text);
      } else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) exportsList.add(decl.name.text);
        }
      }
    } else if (ts.isExportAssignment(node)) {
      exportsList.add('default');
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  const importedSymbols: Record<string, string[]> = {};
  for (const [spec, syms] of importedSymbolsMap.entries()) {
    importedSymbols[spec] = Array.from(syms).sort();
  }

  return {
    path: relPath,
    language: detectLanguage(ext),
    exports: Array.from(exportsList),
    imports: Array.from(imports),
    importedSymbols,
    resolvedDeps: [],
    routeHints: Array.from(routeHints),
  };
}

function parseGenericImports(relPath: string, content: string, ext: string): AstNodeInfo {
  const imports = new Set<string>();
  const importedSymbolsMap = new Map<string, Set<string>>();
  const exportsList = new Set<string>();
  const routeHints = new Set<string>();

  if (ext === '.py') {
    for (const m of content.matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+([^\r\n#]+)/gm)) {
      const mod = m[1];
      if (mod) {
        imports.add(mod);
        for (const sym of m[2].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          addSymbolImport(importedSymbolsMap, mod, sym);
        }
      }
    }
    for (const m of content.matchAll(/^\s*import\s+([\w.]+)/gm)) {
      if (m[1]) imports.add(m[1]);
    }
    for (const m of content.matchAll(/^(?:async\s+def|def|class)\s+([a-zA-Z_]\w*)/gm)) {
      if (!m[1].startsWith('_')) exportsList.add(m[1]);
    }
    for (const m of content.matchAll(/@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/gi)) {
      routeHints.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
  } else if (ext === '.go') {
    for (const m of content.matchAll(/^\s*"([^"]+)"/gm)) {
      imports.add(m[1]);
    }
    for (const m of content.matchAll(/^func\s+(?:\([^)]+\)\s*)?([A-Z]\w*)/gm)) {
      exportsList.add(m[1]);
    }
  } else if (ext === '.php') {
    for (const m of content.matchAll(/^\s*use\s+([^;]+);/gm)) {
      const raw = m[1].trim().split(/\s+as\s+/i)[0].trim();
      imports.add(raw);
    }
    for (const m of content.matchAll(/^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait)\s+([a-zA-Z_]\w*)/gm)) {
      exportsList.add(m[1]);
    }
    for (const m of content.matchAll(/Route::(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/gi)) {
      routeHints.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
  } else if (ext === '.rs') {
    for (const m of content.matchAll(/^\s*(?:use|mod)\s+([^;{]+)/gm)) {
      const spec = m[1].trim();
      imports.add(spec);
    }
    for (const m of content.matchAll(/^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type)\s+([a-zA-Z_]\w*)/gm)) {
      exportsList.add(m[1]);
    }
  } else if (ext === '.java') {
    for (const m of content.matchAll(/^\s*import\s+(?:static\s+)?([^;]+);/gm)) {
      imports.add(m[1].trim());
    }
    for (const m of content.matchAll(/^\s*public\s+(?:class|interface|enum|record)\s+([a-zA-Z_]\w*)/gm)) {
      exportsList.add(m[1]);
    }
  }

  const importedSymbols: Record<string, string[]> = {};
  for (const [spec, syms] of importedSymbolsMap.entries()) {
    importedSymbols[spec] = Array.from(syms).sort();
  }

  return {
    path: relPath,
    language: detectLanguage(ext),
    exports: Array.from(exportsList),
    imports: Array.from(imports),
    importedSymbols,
    resolvedDeps: [],
    routeHints: Array.from(routeHints),
  };
}

interface WalkedWorkspace {
  codeFiles: string[];
  configFiles: string[];
}

async function collectWorkspaceFiles(
  repoRoot: string,
  extraIgnore: Set<string>
): Promise<WalkedWorkspace> {
  const codeFiles: string[] = [];
  const configFiles: string[] = [];
  const manifestNames = new Set(['tsconfig.json', 'package.json', 'go.mod', 'composer.json']);

  async function walk(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.github') continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = toPosixPath(path.relative(repoRoot, fullPath));

      if (entry.isDirectory()) {
        if (DEFAULT_IGNORE_DIRS.has(entry.name) || extraIgnore.has(entry.name) || extraIgnore.has(relPath)) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          codeFiles.push(relPath);
        } else if (manifestNames.has(entry.name)) {
          configFiles.push(relPath);
        }
      }
    }
  }

  await walk(repoRoot);
  return { codeFiles: codeFiles.sort(), configFiles: configFiles.sort() };
}

async function buildResolutionIndex(
  repoRoot: string,
  configFiles: string[],
  codeFiles: string[]
): Promise<WorkspaceResolutionIndex> {
  const tsConfigs: TsConfigEntry[] = [];
  const packageDirs = new Map<string, string>();
  const goModules: Array<{ dir: string; moduleName: string }> = [];
  const psr4Maps: Array<{ dir: string; nsPrefix: string; targetDir: string }> = [];
  const javaPathSuffixes = new Map<string, string>();

  for (const file of codeFiles) {
    if (file.endsWith('.java')) {
      javaPathSuffixes.set(file, file);
    }
  }

  for (const cfgRel of configFiles) {
    const absCfg = path.join(repoRoot, cfgRel);
    const dir = path.posix.dirname(cfgRel);
    const cleanDir = dir === '.' ? '' : dir;
    let raw = '';
    try {
      raw = await fs.readFile(absCfg, 'utf-8');
    } catch {
      continue;
    }

    const base = path.posix.basename(cfgRel);
    if (base === 'tsconfig.json') {
      try {
        const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as {
          compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
        };
        const co = parsed.compilerOptions;
        if (co && (co.paths || co.baseUrl)) {
          const baseUrl = co.baseUrl
            ? path.posix.normalize(cleanDir ? path.posix.join(cleanDir, co.baseUrl) : co.baseUrl)
            : cleanDir;
          const rules: TsPathRule[] = [];
          for (const [pat, targets] of Object.entries(co.paths || {})) {
            if (!Array.isArray(targets) || targets.length === 0) continue;
            const starIdx = pat.indexOf('*');
            rules.push({
              prefix: starIdx >= 0 ? pat.slice(0, starIdx) : pat,
              suffix: starIdx >= 0 ? pat.slice(starIdx + 1) : '',
              targets,
            });
          }
          tsConfigs.push({ dir: cleanDir, baseUrl: baseUrl === '.' ? '' : baseUrl, paths: rules });
        }
      } catch {
        // Ignore invalid tsconfig JSON
      }
    } else if (base === 'package.json') {
      try {
        const parsed = JSON.parse(raw) as { name?: string };
        if (parsed.name && typeof parsed.name === 'string') {
          packageDirs.set(parsed.name, cleanDir);
        }
      } catch {
        // Ignore invalid package.json
      }
    } else if (base === 'go.mod') {
      const m = raw.match(/^\s*module\s+(\S+)/m);
      if (m?.[1]) {
        goModules.push({ dir: cleanDir, moduleName: m[1].trim() });
      }
    } else if (base === 'composer.json') {
      try {
        const parsed = JSON.parse(raw) as { autoload?: { 'psr-4'?: Record<string, string | string[]> } };
        const psr4 = parsed.autoload?.['psr-4'] || {};
        for (const [ns, val] of Object.entries(psr4)) {
          const firstTarget = Array.isArray(val) ? val[0] : val;
          if (!firstTarget) continue;
          const targetDir = toPosixPath(cleanDir ? path.posix.join(cleanDir, firstTarget) : firstTarget).replace(/\/+$/, '');
          psr4Maps.push({ dir: cleanDir, nsPrefix: ns, targetDir });
        }
      } catch {
        // Ignore invalid composer.json
      }
    }
  }

  tsConfigs.sort((a, b) => b.dir.length - a.dir.length);
  goModules.sort((a, b) => b.dir.length - a.dir.length);
  psr4Maps.sort((a, b) => b.nsPrefix.length - a.nsPrefix.length);

  return { tsConfigs, packageDirs, goModules, psr4Maps, javaPathSuffixes };
}

function probeCandidates(basePath: string, allFilesSet: Set<string>): string | null {
  const norm = path.posix.normalize(basePath).replace(/^\.\//, '');
  const candidates = [norm];
  if (norm.endsWith('.js') || norm.endsWith('.jsx') || norm.endsWith('.mjs') || norm.endsWith('.cjs')) {
    const stem = norm.replace(/\.(jsx?|mjs|cjs)$/, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.js`, `${stem}.jsx`);
  } else {
    candidates.push(
      `${norm}.ts`,
      `${norm}.tsx`,
      `${norm}.mts`,
      `${norm}.js`,
      `${norm}.jsx`,
      `${norm}.mjs`,
      `${norm}.py`,
      `${norm}.php`,
      `${norm}.rs`,
      `${norm}/index.ts`,
      `${norm}/index.tsx`,
      `${norm}/index.js`,
      `${norm}/__init__.py`,
      `${norm}/mod.rs`
    );
  }
  for (const candidate of candidates) {
    if (allFilesSet.has(candidate)) return candidate;
  }
  return null;
}

function resolveImportSpecifier(
  fromRelPath: string,
  specifier: string,
  allFilesSet: Set<string>,
  allFilesList: string[],
  wsIndex: WorkspaceResolutionIndex
): string[] {
  const ext = path.extname(fromRelPath).toLowerCase();

  // 1. Python relative or intra-repo module import
  if (ext === '.py') {
    if (specifier.startsWith('.') && !specifier.startsWith('./') && !specifier.startsWith('../')) {
      const leadingDots = specifier.match(/^\.+/)?.[0].length ?? 1;
      const modPart = specifier.slice(leadingDots).replace(/\./g, '/');
      let baseDir = path.posix.dirname(fromRelPath);
      for (let i = 1; i < leadingDots; i++) {
        baseDir = path.posix.dirname(baseDir);
      }
      const pyBase = modPart ? path.posix.normalize(path.posix.join(baseDir, modPart)) : baseDir;
      for (const candidate of [`${pyBase}.py`, `${pyBase}/__init__.py`]) {
        if (allFilesSet.has(candidate)) return [candidate];
      }
      return [];
    }
    const modPath = specifier.replace(/\./g, '/');
    const direct = probeCandidates(modPath, allFilesSet);
    if (direct) return [direct];
  }

  // 2. Go module import -> resolve to matching intra-repo .go files in package dir
  if (ext === '.go') {
    for (const mod of wsIndex.goModules) {
      if (specifier === mod.moduleName || specifier.startsWith(`${mod.moduleName}/`)) {
        const sub = specifier.slice(mod.moduleName.length).replace(/^\/+/, '');
        const pkgDir = mod.dir ? (sub ? `${mod.dir}/${sub}` : mod.dir) : sub;
        const matches = allFilesList.filter(
          (f) => f.endsWith('.go') && !f.endsWith('_test.go') && path.posix.dirname(f) === (pkgDir || '.')
        );
        if (matches.length > 0) return matches;
      }
    }
    return [];
  }

  // 3. Rust crate:: / super:: / mod
  if (ext === '.rs') {
    const clean = specifier.split('::')[0] === 'crate'
      ? specifier.replace(/^crate::/, '').split('::').slice(0, 2).join('/')
      : specifier.replace(/::/g, '/');
    const fromDir = path.posix.dirname(fromRelPath);
    const candidates = [
      probeCandidates(path.posix.join(fromDir, clean), allFilesSet),
      probeCandidates(`src/${clean}`, allFilesSet),
      probeCandidates(clean, allFilesSet),
    ].filter((x): x is string => Boolean(x));
    return candidates.length > 0 ? [candidates[0]] : [];
  }

  // 4. PHP PSR-4 namespace resolution
  if (ext === '.php') {
    for (const rule of wsIndex.psr4Maps) {
      if (specifier.startsWith(rule.nsPrefix)) {
        const rest = specifier.slice(rule.nsPrefix.length).replace(/\\/g, '/');
        const hit = probeCandidates(rule.targetDir ? `${rule.targetDir}/${rest}` : rest, allFilesSet);
        if (hit) return [hit];
      }
    }
    const slashSpec = specifier.replace(/\\/g, '/');
    const lcSlash = slashSpec.charAt(0).toLowerCase() + slashSpec.slice(1);
    const hit = probeCandidates(slashSpec, allFilesSet) || probeCandidates(lcSlash, allFilesSet);
    return hit ? [hit] : [];
  }

  // 5. Java import com.example.Foo -> match file suffix
  if (ext === '.java') {
    const relJava = `${specifier.replace(/\./g, '/')}.java`;
    for (const file of wsIndex.javaPathSuffixes.keys()) {
      if (file === relJava || file.endsWith(`/${relJava}`)) {
        return [file];
      }
    }
    return [];
  }

  // 6. TypeScript/JavaScript tsconfig.json paths & baseUrl (nearest config first)
  for (const cfg of wsIndex.tsConfigs) {
    if (cfg.dir && !fromRelPath.startsWith(`${cfg.dir}/`)) continue;
    for (const rule of cfg.paths) {
      if (
        specifier.startsWith(rule.prefix) &&
        specifier.endsWith(rule.suffix) &&
        specifier.length >= rule.prefix.length + rule.suffix.length
      ) {
        const wildcard = specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length);
        for (const rawTarget of rule.targets) {
          const substituted = rawTarget.replace('*', wildcard);
          const baseJoined = cfg.baseUrl ? path.posix.join(cfg.baseUrl, substituted) : substituted;
          const hit = probeCandidates(baseJoined, allFilesSet);
          if (hit) return [hit];
        }
      }
    }
    if (cfg.baseUrl && !specifier.startsWith('.')) {
      const hit = probeCandidates(path.posix.join(cfg.baseUrl, specifier), allFilesSet);
      if (hit) return [hit];
    }
  }

  // 7. Monorepo workspace package imports (@org/pkg or @org/pkg/subpath)
  if (!specifier.startsWith('.')) {
    for (const [pkgName, pkgDir] of wsIndex.packageDirs.entries()) {
      if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
        const sub = specifier === pkgName ? '' : specifier.slice(pkgName.length + 1);
        const candidates = sub
          ? [
              probeCandidates(pkgDir ? `${pkgDir}/src/${sub}` : `src/${sub}`, allFilesSet),
              probeCandidates(pkgDir ? `${pkgDir}/${sub}` : sub, allFilesSet),
            ]
          : [
              probeCandidates(pkgDir ? `${pkgDir}/src/index` : 'src/index', allFilesSet),
              probeCandidates(pkgDir ? `${pkgDir}/index` : 'index', allFilesSet),
            ];
        const hit = candidates.find((c): c is string => Boolean(c));
        if (hit) return [hit];
      }
    }
  }

  // 8. Conventional @/ or ~/ root alias fallback
  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const aliasRest = specifier.slice(2);
    const parts = path.posix.dirname(fromRelPath).split('/').filter((p) => p && p !== '.');
    for (let len = parts.length; len >= 0; len--) {
      const prefix = parts.slice(0, len).join('/');
      const srcBase = prefix ? `${prefix}/src/${aliasRest}` : `src/${aliasRest}`;
      const hitSrc = probeCandidates(srcBase, allFilesSet);
      if (hitSrc) return [hitSrc];

      const rootBase = prefix ? `${prefix}/${aliasRest}` : aliasRest;
      const hitRoot = probeCandidates(rootBase, allFilesSet);
      if (hitRoot) return [hitRoot];
    }
    return [];
  }

  // 9. Standard relative JS/TS import
  if (!specifier.startsWith('.')) return [];
  const fromDir = path.posix.dirname(fromRelPath);
  const hit = probeCandidates(path.posix.join(fromDir, specifier), allFilesSet);
  return hit ? [hit] : [];
}

export interface AstGraphOutput {
  nodes: Record<string, AstNodeInfo>;
  dependents: Record<string, string[]>;
  symbolDependents: Record<string, Record<string, string[]>>;
  cacheHits: number;
}

/**
 * Parses source files in the repository (reusing unchanged cached AST entries via mtimeMs)
 * to extract exports, imports, symbol-level callers, resolved intra-repo dependencies,
 * and reverse-dependent edges across TypeScript/JS, Python, Go, PHP, Rust, and Java.
 */
export async function buildAstGraph(
  repoRoot: string,
  extraIgnore: string[] = [],
  previousFiles?: Record<string, { ast?: AstNodeInfo }>
): Promise<AstGraphOutput> {
  const ignoreSet = new Set(extraIgnore);
  const { codeFiles, configFiles } = await collectWorkspaceFiles(repoRoot, ignoreSet);
  const allFilesSet = new Set(codeFiles);
  const wsIndex = await buildResolutionIndex(repoRoot, configFiles, codeFiles);

  const nodes: Record<string, AstNodeInfo> = {};
  const dependentsMap: Record<string, Set<string>> = {};
  const symbolDepsAcc: Record<string, Record<string, Set<string>>> = {};
  let cacheHits = 0;

  for (const relPath of codeFiles) {
    const absPath = path.join(repoRoot, relPath);
    let mtimeMs: number | undefined;
    try {
      const st = await fs.stat(absPath);
      mtimeMs = st.mtimeMs;
    } catch {
      continue;
    }

    const cachedAst = previousFiles?.[relPath]?.ast;
    let info: AstNodeInfo;

    if (cachedAst && cachedAst.mtimeMs !== undefined && cachedAst.mtimeMs === mtimeMs) {
      info = {
        ...cachedAst,
        resolvedDeps: [],
        resolvedSymbolDeps: {},
      };
      cacheHits++;
    } else {
      let content = '';
      try {
        content = await fs.readFile(absPath, 'utf-8');
      } catch {
        continue;
      }
      const ext = path.extname(relPath).toLowerCase();
      info = TS_EXTENSIONS.has(ext)
        ? parseTypeScriptOrJs(relPath, content, ext)
        : parseGenericImports(relPath, content, ext);
      info.mtimeMs = mtimeMs;
    }

    const resolvedDeps = new Set<string>();
    const resolvedSymbolsMap = new Map<string, Set<string>>();

    for (const spec of info.imports) {
      const targets = resolveImportSpecifier(relPath, spec, allFilesSet, codeFiles, wsIndex);
      const specSymbols = info.importedSymbols?.[spec] || [];
      for (const target of targets) {
        if (target && target !== relPath) {
          resolvedDeps.add(target);
          if (!dependentsMap[target]) dependentsMap[target] = new Set();
          dependentsMap[target].add(relPath);

          if (specSymbols.length > 0) {
            let fileSymSet = resolvedSymbolsMap.get(target);
            if (!fileSymSet) {
              fileSymSet = new Set();
              resolvedSymbolsMap.set(target, fileSymSet);
            }
            if (!symbolDepsAcc[target]) symbolDepsAcc[target] = {};
            for (const sym of specSymbols) {
              fileSymSet.add(sym);
              if (!symbolDepsAcc[target][sym]) symbolDepsAcc[target][sym] = new Set();
              symbolDepsAcc[target][sym].add(relPath);
            }
          }
        }
      }
    }

    const resolvedSymbolDeps: Record<string, string[]> = {};
    for (const [target, syms] of resolvedSymbolsMap.entries()) {
      resolvedSymbolDeps[target] = Array.from(syms).sort();
    }

    info.resolvedDeps = Array.from(resolvedDeps).sort();
    if (Object.keys(resolvedSymbolDeps).length > 0) {
      info.resolvedSymbolDeps = resolvedSymbolDeps;
    }
    nodes[relPath] = info;
  }

  const dependents: Record<string, string[]> = {};
  for (const [target, callers] of Object.entries(dependentsMap)) {
    dependents[target] = Array.from(callers).sort();
  }

  const symbolDependents: Record<string, Record<string, string[]>> = {};
  for (const [target, symMap] of Object.entries(symbolDepsAcc)) {
    symbolDependents[target] = {};
    for (const [sym, callers] of Object.entries(symMap)) {
      symbolDependents[target][sym] = Array.from(callers).sort();
    }
  }

  return { nodes, dependents, symbolDependents, cacheHits };
}
