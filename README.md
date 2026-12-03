# WhyBase

**`@codebase` knows what is written. `WhyBase` knows why it exists and what breaks if you change it.**

WhyBase is a local-first Model Context Protocol (MCP) server, CLI, and visual knowledge-graph dashboard. It combines **Git commit history**, **multi-language AST dependency & symbol-caller analysis**, **fragile hotspot scoring**, and **Git-tracked architectural decisions** inside `.ai-context/` so every AI coding editor shares permanent engineering memory.

- **Website & Docs:** [whybase.moshiur.pro](https://whybase.moshiur.pro)
- **npm Package:** [npmjs.com/package/whybase](https://www.npmjs.com/package/whybase)
- **Repository:** [github.com/moshiurrahmandeap11/whybase](https://github.com/moshiurrahmandeap11/whybase)
- **Author:** [Moshiur Rahman Deap](https://moshiur.pro)
- **License:** MIT

---

## Why WhyBase?

Standard `@codebase` RAG indexing only embeds current file contents. That leaves AI coding tools blind to four failure modes:

1. **Deleted Defensive Code:** Agents strip retries, race-condition locks, or edge-case guards because the current syntax alone does not explain the bug that introduced them.
2. **Blind Downstream Edits:** Editing a shared helper or schema without knowing every direct caller, symbol consumer, HTTP route, and test file causes silent regressions.
3. **Editor Rule Silos:** Guardrails drift across `.cursorrules`, `CLAUDE.md`, `.continuerules`, and `AGENTS.md`.
4. **Multi-Repo Workspaces:** Microservice and polyrepo parent folders split Git history across child repositories.

WhyBase fixes all four **100% locally** over Node.js 20+ with zero cloud dependencies or API keys.

---

## Quickstart

Initialize WhyBase in any single repository or multi-repo parent workspace — it auto-detects the active IDE (`Cursor`, `VS Code`, `Windsurf`, `Claude Code`, `Antigravity`) and writes only that editor's config:

```bash
npx whybase init
```

Or install globally for instant CLI access across projects:

```bash
npm install -g whybase
whybase init --sync-rules
whybase ui
```

Need configs for specific editors or all supported IDEs at once? Pass `--ide cursor,claude` or `--all`.

Running `whybase init` automatically:
1. Scans Git commit history (including nested child Git repos) and indexes AST dependencies.
2. Creates `.ai-context/` with `whybase-ai.md` (`@whybase-ai`), `config.yaml`, `rules.yaml`, `decisions/`, `summaries.json`, and git-ignored `.cache/graph.json`.
3. Registers the `whybase` MCP `stdio` server for your active IDE (or all targets when `--all` is passed: `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.windsurf/mcp.json`, and `~/.continue/config.yaml`).
4. Installs a non-blocking `post-commit` Git hook to keep the knowledge graph synced automatically.

---

## Key Features

- **AI-Ready `@whybase-ai` Context Brief:** Auto-generates `.ai-context/whybase-ai.md` (and serves it via `whybase://overview` and the `whybase-ai` MCP prompt) so mentioning `@whybase-ai` in any new AI chat immediately explains the repo's stack, directory architecture, core hubs, routes, hotspots, recent commits, and guardrails.
- **Symbol-Level & File Blast Radius:** TypeScript Compiler API parsing with `tsconfig.json` `paths` / `baseUrl`, workspace package resolution, `@/` & `~/` fallbacks, and reverse symbol caller tracking (`computeBlastRadius`) for TS/JS.
- **Polyglot Dependency Resolution:** Regex-based file/module dependency resolution for Python (`from ... import` symbol matching + FastAPI routes), Go (`go.mod`), PHP (PSR-4 `composer.json`), Rust (`crate::`), and Java (file-level blast radius).
- **Tunable Fragile Hotspot Radar:** Commit-message keyword heuristic (`fix`, `revert`) with rename tracking (`git log -M`), recency decay, `coChangedWith` coupling, and configurable weights/keywords in `.ai-context/config.yaml`.
- **Hardened Local Security:** Localhost UI enforces `Host`/`Origin` allowlists and per-session `X-WhyBase-Token` CSRF tokens; `record_decision` marks AI-created decisions `ai-unreviewed` until approved by a human; `init` supports `--dry-run`, `--no-global`, and creates `.whybase.bak` backups before updating `~/.continue/config.yaml`.
- **Privacy Note:** `.ai-context/summaries.json` stores top fragile file paths and optional Ollama notes; add it to `.gitignore` on private repositories if you do not want hotspot paths or AI summaries committed.
- **Incremental `mtimeMs` Sync & Live Watcher:** Skips re-parsing unchanged files via cached timestamps and keeps `.ai-context/` updated in real time with `whybase watch` or `whybase ui`.
- **Interactive Web Dashboard (`whybase ui`):**
  - **Explorer & Blast Radius:** Interactive SVG dependency flow diagram (`Imports -> Target -> Direct Callers -> Transitive`) with expandable columns, symbol-level caller filters, co-changed peers, and recent commits.
  - **Dependency Graph:** Force-directed interactive graph covering indexed modules, module filters, 2-hop focus mode, zoom/pan, node dragging, and live search.
  - **Fragile Zones & Guardrails CRUD:** Risk distribution bar chart, full Decision/Rule create-edit-delete-search UI, and live Server-Sent Events (`/api/events`) auto-refresh.
  - **Click-to-Open in Running IDE:** Opens impacted or caller files directly inside your active project window (`Antigravity`, `Cursor`, `VS Code`, `VS Code Insiders`, `VSCodium`) using `--reuse-window`, verifying the matching workspace is open first.
- **Optional Local Ollama Summaries:** Pass `--ollama` during `init` or `sync` to generate plain-English risk summaries for fragile hotspots via local Ollama (`http://127.0.0.1:11434`).
- **CI PR Check & Quality Gate:** Comment blast-radius reports on pull requests and enforce thresholds with `--fail-on-score` and `--max-impact`.

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `whybase init` | Initialize `.ai-context/`, auto-detect active IDE MCP config (`--ide`, `--all`, `--local`, `--ollama`, `--no-hook`, `--dry-run`, `--sync-rules`). |
| `whybase ui` | Start local web dashboard on port `4173` with live file-watcher updates (`--port`, `--no-open`, `--no-watch`). |
| `whybase watch` | Watch workspace files and incrementally sync `.ai-context/.cache/graph.json` on save. |
| `whybase sync` | Incrementally re-scan Git history and AST dependencies (`--ollama`). |
| `whybase inspect <file>` | Print Git stats, fragile score, direct callers, symbol callers (`--symbol`), and matching guardrails in terminal. |
| `whybase decide "<title>"` | Record an ADR markdown file (`--rule`, `--context`, `--paths`). |
| `whybase rules-sync` | Mirror `.ai-context/rules.yaml` and ADRs into `.cursorrules`, `CLAUDE.md`, `.continuerules`, and `AGENTS.md`. |
| `whybase hook <install\|remove>` | Install or cleanly remove the non-blocking Git `post-commit` sync hook (`--local`). |
| `whybase pr-check` | Analyze changed files against `--base` (`--markdown`, `--fail-on-score <n>`, `--max-impact <n>`). |
| `whybase serve` | Start the MCP server over `stdio` (used automatically by AI editors). |
| `whybase doctor` | Verify `.ai-context/`, graph cache, IDE MCP configs, rule files, Git hook, and local Ollama connectivity. |

---

## MCP Tools & Resources

`whybase serve` exposes **6 tools** and **3 resources** over `@modelcontextprotocol/sdk` (`stdio`):

### Tools

| Tool Name | Input Parameters | Purpose |
| :--- | :--- | :--- |
| `get_architecture_map` | `{ focus?, limit? }` | Returns module directories, exports, dependencies, dependent counts, and detected routes. |
| `why_this_exists` | `{ path, symbol? }` | Returns Git commits, bug-fix history, symbol commits, symbol callers, AI hotspot summary, top co-changed files, and ADRs. |
| `get_blast_radius` | `{ path, symbol?, maxDepth? }` | Traverses direct, symbol-level, and transitive dependents plus affected routes and related tests. |
| `get_fragile_zones` | `{ limit? }` | Ranks high-risk files by time-weighted bug fixes, reverts, churn, AI summaries, and co-changed peers. |
| `get_guardrails` | `{ path?, query? }` | Returns project-wide, glob-scoped, or keyword-matched rules and decisions. |
| `record_decision` | `{ title, context, rule, paths? }` | Saves a new numbered ADR into `.ai-context/decisions/`. |

### Resources & Prompts

- `whybase://overview` — Full Markdown context brief (`@whybase-ai`) of stack, modules, hubs, fragile zones, and guardrails.
- `whybase://guardrails` — Full engineering rules from `.ai-context/rules.yaml` and recorded ADRs.
- `whybase://hotspots` — JSON snapshot of the top 15 fragile hotspot files.
- Prompt `whybase-ai` — Loads the full live repository context brief in MCP clients that support prompts.

---

## `.ai-context/` Workspace Layout

```text
your-project/
└── .ai-context/
    ├── whybase-ai.md      # Auto-generated AI context brief (@whybase-ai)
    ├── config.yaml        # Ignore patterns, maxGitCommits, Ollama settings (commit)
    ├── rules.yaml         # Global and glob-scoped rules (commit)
    ├── decisions/         # Numbered Markdown ADRs with YAML frontmatter (commit)
    ├── summaries.json     # Compact snapshot & optional AI hotspot notes (commit)
    └── .cache/            # Local graph.json cache (automatically added to .gitignore)
```

---

## GitHub Actions CI Integration

A ready-to-use workflow is included at [`.github/workflows/whybase-pr.yml`](.github/workflows/whybase-pr.yml). You can also run:

```bash
npx whybase pr-check --base origin/main --markdown --fail-on-score 12 --max-impact 25
```

---

## Development

```bash
git clone https://github.com/moshiurrahmandeap11/whybase.git
cd whybase
npm install
npm run build
npm test
```

### Project Structure

```text
whybase/
├── src/
│   ├── cli/        # index.ts, init.ts, pr-check.ts, rules-sync.ts
│   ├── core/       # ast-graph.ts, blast-radius.ts, context-brief.ts, decisions.ts, git-analyzer.ts, git-hook.ts, ollama-enricher.ts, store.ts, types.ts
│   ├── mcp/        # server.ts, tools.ts, resources.ts
│   └── ui/         # server.ts, ide-opener.ts
├── test/           # Unit & end-to-end integration tests
├── website/        # Static site & SEO assets for whybase.moshiur.pro
└── .github/        # PR check GitHub Action workflow
```
