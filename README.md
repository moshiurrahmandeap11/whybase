# WhyBase — Universal `.ai-context` MCP Knowledge Server

> **`@codebase` knows what is written. `WhyBase` knows why it exists and what breaks if you change it.**  
> An auto-updating local Knowledge Graph and Model Context Protocol (MCP) server that gives every AI coding tool (Cursor, VS Code Continue, Claude Code, Windsurf, Antigravity) shared memory of *why* your code exists, architectural decisions, fragile zones, and blast-radius impact — 100% locally.
>
> **Author:** Moshiur Rahman Deap  
> **Website:** [whybase.moshiur.pro](https://whybase.moshiur.pro) · [moshiur.pro](https://moshiur.pro)  
> **GitHub:** [github.com/moshiurrahmandeap11/whybase](https://github.com/moshiurrahmandeap11/whybase)  
> **License:** MIT

---

## 1. The Problem Being Solved

Existing AI coding tools (`@codebase` RAG, Copilot, Cursor, Continue) index **current file text**, which answers *"What is written right now?"*, but fails on four critical real-world problems:

1. **Missing "Why" Context:** AI agents often delete or refactor defensive workarounds (race-condition locks, legacy API guards, edge-case fixes) because the code itself doesn't explain the 6-month-old bug that caused it.
2. **Tool Silos:** Rules and context written for Cursor (`.cursorrules`) aren't shared with Claude Code (`CLAUDE.md`), Continue (`.continuerules`), or Windsurf (`AGENTS.md`).
3. **Blind Edits (No Blast Radius):** AI tools edit shared services or schemas without warning which API routes, UI screens, or background jobs depend on them.
4. **Team Context Loss:** When a new developer clones a repo, their AI assistant starts completely blind to past architectural trade-offs and bug hotspots.

---

## 2. Core Facilities & Features

1. **Zero-Config MCP Server (`stdio`):** Works natively inside Cursor, VS Code (Continue / Copilot), Claude Code, Windsurf, and Antigravity.
2. **Git + AST Knowledge Graph:** Builds a local dependency + ownership + change-history graph of modules, symbols, routes, and database schemas.
3. **Fragile Zone & Hotspot Radar:** Identifies files with high churn, frequent bug-fix commits, or past reverts so AI agents treat them carefully.
4. **Blast-Radius Analysis:** Before editing a file or function, AI can query every downstream caller, API endpoint, and test affected by the change.
5. **Architectural Decision Records (ADRs):** Developers (or AI agents mid-chat) can record permanent decisions and constraints directly into `.ai-context/decisions/`.
6. **Universal Rules Sync:** Maintain rules in one place (`.ai-context/rules.yaml`) and optionally export/sync to `.cursorrules`, `CLAUDE.md`, and `.continuerules`.
7. **Auto-Updating via Git Hooks / Watcher:** Post-commit hook or background watcher keeps the context graph fresh automatically as code evolves.
8. **100% Local & Private (Optional Ollama Summarization):** Works offline with static AST + Git analysis; if Ollama is installed (e.g., via Just One), optionally summarizes commit clusters and module purpose locally with zero API costs.
9. **Local Visual Graph UI (`whybase ui`):** Optional lightweight browser dashboard to inspect module dependencies, hotspot files, recorded decisions, and connected MCP clients.

---

## 3. Tech Stack

Designed for instant `npx whybase` execution (zero manual runtime setup) and fast local performance:

- **Language:** TypeScript (Node.js 20+)
- **MCP Protocol:** `@modelcontextprotocol/sdk` (Official TypeScript SDK, `stdio` transport)
- **AST & Dependency Parsing:** TypeScript Compiler API (`typescript`) for JS/TS + `web-tree-sitter` (WASM) for Python, Go, PHP, Rust, Java
- **Git Analysis:** `simple-git` or direct `git log` / `git blame` streaming parser (fast on large repos)
- **Local Storage:** SQLite (`better-sqlite3` or `node:sqlite`) for fast graph/history queries + human-readable JSON/Markdown files in `.ai-context/` for Git-tracked team sync
- **CLI UX:** `commander` + clean emoji-free terminal UI (`picocolors`)
- **Optional Local LLM:** Direct HTTP integration with local Ollama (`http://127.0.0.1:11434`)
- **Optional Web UI:** Lightweight static Vite + React (or vanilla canvas/SVG) served on localhost when running `whybase ui`

---

## 4. Planned Repository Architecture

```text
whybase/
├── package.json
├── tsconfig.json
├── README.md
├── LICENSE
├── src/
│   ├── cli/
│   │   ├── index.ts              # CLI entrypoint (init, sync, serve, ui, decide, doctor)
│   │   ├── init.ts               # Scans repo + auto-configures Cursor/VS Code/Claude MCP
│   │   └── rules-sync.ts         # Optional sync to .cursorrules, CLAUDE.md, .continuerules
│   ├── core/
│   │   ├── git-analyzer.ts       # Commit history, churn, bug-fix detection, co-change pairs
│   │   ├── ast-graph.ts          # Imports, exports, symbol callers, route/schema detection
│   │   ├── blast-radius.ts       # Upstream/downstream dependency & impact traversal
│   │   ├── decisions.ts          # Read/write/search ADRs & guardrails in .ai-context/
│   │   ├── ollama-enricher.ts    # Optional local LLM summaries for modules & commits
│   │   └── store.ts              # SQLite cache + Markdown/YAML persistence
│   ├── mcp/
│   │   ├── server.ts             # MCP server registration & stdio lifecycle
│   │   ├── tools.ts              # Exposed MCP tool handlers
│   │   └── resources.ts          # Exposed MCP resources (architecture, rules, hotspots)
│   └── ui/
│       └── server.ts             # Localhost web visualizer server
└── test/
    ├── git-analyzer.test.ts
    ├── blast-radius.test.ts
    └── mcp-tools.test.ts
```

---

## 5. `.ai-context/` Storage Layout (Inside Target Projects)

Split cleanly between **team-shared knowledge** (committed to Git) and **local machine cache** (ignored):

```text
your-app/
└── .ai-context/
    ├── config.yaml               # Project metadata, ignore globs, Ollama toggle (commit)
    ├── rules.yaml                # Global & path-scoped engineering guardrails (commit)
    ├── decisions/                # Markdown/YAML ADRs ("why we chose X over Y") (commit)
    │   └── 001-payment-lock.md
    ├── summaries.json            # Compact module summaries & fragile notes (commit)
    └── .cache/                   # Local SQLite index & incremental AST/git state (.gitignore)
```

---

## 6. MCP Tools & Resources Specification

### MCP Tools (Callable by Any AI Agent)

| Tool Name | Input | What It Returns |
| :--- | :--- | :--- |
| `get_architecture_map` | `{ depth?, focus? }` | High-level module map, entrypoints, API routes, and key subsystems. |
| `why_this_exists` | `{ path, symbol? }` | Git origin, bug-fix/revert history, related decisions, and co-changed files. |
| `get_blast_radius` | `{ path, symbol? }` | Direct & transitive dependents, affected routes/UI, and test files to verify. |
| `get_fragile_zones` | `{ limit? }` | Top high-churn / bug-prone files ranked by fix frequency and coupling. |
| `get_guardrails` | `{ path? }` | Project-wide and folder-specific coding rules and "do not break" warnings. |
| `record_decision` | `{ title, context, rule, paths[] }` | Saves a new architectural decision or edge-case warning into `.ai-context/decisions/`. |

### MCP Resources

- `whybase://overview` — Instant project summary for fresh agent sessions.
- `whybase://guardrails` — Full project coding rules & conventions.
- `whybase://hotspots` — Current fragile files & architectural warnings.

---

## 7. CLI Commands & Zero-Config IDE Setup

```bash
# 1. Initialize in any project (builds graph + auto-registers MCP in detected editors)
npx whybase init

# 2. Refresh knowledge graph manually (also runs via git post-commit hook)
npx whybase sync

# 3. Record a manual engineering decision from terminal
npx whybase decide "Never bypass auth middleware on /api/billing/*"

# 4. Run MCP server (invoked automatically by Cursor / Claude Code / Continue)
npx whybase serve

# 5. Open local visual knowledge graph & hotspot dashboard
npx whybase ui

# 6. Verify MCP config, git hook, and optional Ollama connection
npx whybase doctor
```

### Auto-Detected Editor Config Targets (`whybase init`)

- **Cursor:** `.cursor/mcp.json`
- **Claude Code:** `.mcp.json`
- **VS Code / Continue:** `~/.continue/config.yaml` (`mcpServers:` block) or `.vscode/mcp.json`
- **Windsurf / Antigravity:** Respective local MCP config JSON

---

## 8. Phased Implementation Roadmap

### Phase 1 — Core MVP (Foundation)
- [x] Scaffold TypeScript project with `@modelcontextprotocol/sdk`.
- [x] Implement `git-analyzer.ts` (commit frequency, fix/revert commit extraction, co-change coupling).
- [x] Implement `ast-graph.ts` for JS/TS import/export graph + `blast-radius.ts`.
- [x] Implement `.ai-context/` reader/writer (`rules.yaml`, `decisions/`, `.cache/`).
- [x] Expose the 6 core MCP tools over `stdio`.
- [x] Build `init` command that auto-writes `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, and Continue `mcpServers`.
- [x] Write unit & integration tests for Git analysis, Blast Radius, and MCP tool responses.

### Phase 2 — Intelligence & Automation
- [x] Expand multi-language AST/import parsing (Python relative imports, Go, PHP, Rust, Java).
- [x] Install non-blocking `post-commit` Git hook during `init` for automatic background `sync`.
- [x] Add optional local Ollama integration (`ollama-enricher.ts`) to summarize fragile hotspots.
- [x] Add `rules-sync` command to mirror `.ai-context/rules.yaml` into `.cursorrules`, `CLAUDE.md`, `.continuerules`, and `AGENTS.md`.
- [x] Expand `doctor` diagnostics command (hook, rule targets, and live Ollama probe).

### Phase 3 — Visual Dashboard & Ecosystem
- [x] Build `ui` local web dashboard (interactive file & blast-radius explorer, fragile zone heatmap, decision editor).
- [x] Prepare npm package metadata (`files`, `prepublishOnly`, bin entry) for global `npx whybase` usage.
- [x] Add `Just One` (`one.moshiur.pro`) local Ollama ecosystem compatibility (`--ollama` hotspot enrichment).
- [x] Add `pr-check` command and GitHub Action workflow (`.github/workflows/whybase-pr.yml`) for PR blast-radius reports.

---

## 9. Success Criteria for v1.0

1. Running `npx whybase init` in any medium/large repo completes in **under 5 seconds** (static mode).
2. Opening Cursor, Claude Code, or Continue immediately exposes all 6 MCP tools with zero manual JSON editing.
3. Asking an AI agent *"Why is this function written like this and what breaks if I change it?"* returns accurate Git history + downstream dependents + recorded team rules in one tool call.
