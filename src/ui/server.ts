import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { computeBlastRadius } from '../core/blast-radius.js';
import { refreshContextBriefIfCached } from '../core/context-brief.js';
import {
  addRule,
  deleteDecision,
  deleteRule,
  getGuardrailsForPath,
  recordDecision,
  updateDecision,
} from '../core/decisions.js';
import { toPosixPath } from '../core/git-analyzer.js';
import { getOrSyncGraph, syncWhyBase, watchWhyBase } from '../core/store.js';
import { detectEditorsStatus, openFileInRunningEditor, type EditorId } from './ide-opener.js';

export interface UiServerHandle {
  url: string;
  port: number;
  csrfToken: string;
  close: () => Promise<void>;
}

function renderDashboardHtml(csrfToken: string): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="whybase-token" content="${csrfToken}" />
  <title>WhyBase — Codebase Architecture &amp; Dependency Explorer</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090a0d;
      --bg-panel: #101216;
      --bg-elevated: #14171d;
      --bg-hover: #1a1e26;
      --border: #1e222b;
      --border-strong: #2b303c;
      --text: #eceef2;
      --text-secondary: #9aa2b1;
      --text-muted: #656d7c;
      --primary: #3b82f6;
      --primary-soft: rgba(59, 130, 246, 0.12);
      --primary-border: rgba(59, 130, 246, 0.38);
      --ok: #10b981;
      --ok-soft: rgba(16, 185, 129, 0.1);
      --ok-border: rgba(16, 185, 129, 0.34);
      --warn-text: #f59e0b;
      --warn-soft: rgba(217, 119, 6, 0.1);
      --warn-border: rgba(245, 158, 11, 0.32);
      --violet-text: #a78bfa;
      --danger: #ef4444;
      --ease-fluid: cubic-bezier(0.22, 1, 0.36, 1);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    code, pre, .mono {
      font-family: "JetBrains Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
    }
    .container { max-width: 1400px; margin: 0 auto; padding: 0 22px; }

    header {
      border-bottom: 1px solid var(--border);
      background: rgba(9, 10, 13, 0.92);
      position: sticky; top: 0; z-index: 30;
      backdrop-filter: blur(10px);
    }
    .nav {
      min-height: 54px; display: flex; align-items: center;
      justify-content: space-between; gap: 14px; flex-wrap: wrap; padding: 6px 0;
    }
    .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .logo-mark {
      width: 26px; height: 26px; border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      display: grid; place-items: center;
    }
    .brand-title { font-size: 15px; font-weight: 600; letter-spacing: -0.02em; color: #f8fafc; }
    .badge {
      font-size: 11.5px; color: var(--text-secondary); background: var(--bg-elevated);
      border: 1px solid var(--border); padding: 2px 8px; border-radius: 5px;
    }
    .status-chip {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 11.5px; color: var(--text-secondary);
      padding: 2px 8px; border-radius: 5px;
      border: 1px solid var(--border); background: var(--bg-panel);
    }
    .status-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
    .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

    .btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: var(--bg-elevated); color: var(--text); border: 1px solid var(--border-strong);
      padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500;
      transition: background 180ms var(--ease-fluid), border-color 180ms var(--ease-fluid), transform 140ms var(--ease-fluid);
    }
    .btn:hover { background: var(--bg-hover); border-color: #3f4656; }
    .btn:active { transform: scale(0.98); }
    .btn-sm { padding: 4px 10px; font-size: 11.5px; border-radius: 5px; }
    .btn-primary {
      background: #f1f5f9; color: #090a0d; border-color: #f1f5f9; font-weight: 600;
    }
    .btn-primary:hover { background: #ffffff; border-color: #ffffff; }
    .btn-action {
      background: var(--primary-soft); color: #93c5fd; border-color: var(--primary-border);
    }
    .btn-action:hover { background: rgba(59, 130, 246, 0.2); border-color: #60a5fa; }
    .btn-danger {
      background: rgba(239, 68, 68, 0.1); color: #fca5a5; border-color: rgba(239, 68, 68, 0.35);
    }
    .btn-danger:hover { background: rgba(239, 68, 68, 0.2); border-color: #ef4444; }

    .input, .select {
      width: 100%; background: var(--bg); border: 1px solid var(--border-strong);
      color: var(--text); border-radius: 6px; padding: 7px 10px; font-size: 12px; outline: none;
      transition: border-color 180ms var(--ease-fluid), box-shadow 180ms var(--ease-fluid);
    }
    .input:focus, .select:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.16);
    }

    main { padding: 18px 0 48px; display: grid; gap: 16px; }

    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    @media (max-width: 960px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) { .stats { grid-template-columns: 1fr; } }

    .card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
    }
    .stat-card {
      padding: 14px 16px;
      transition: border-color 200ms var(--ease-fluid), background 200ms var(--ease-fluid), transform 200ms var(--ease-fluid);
    }
    .stat-card.clickable { cursor: pointer; }
    .stat-card.clickable:hover { border-color: var(--border-strong); background: var(--bg-elevated); transform: translateY(-1px); }
    .stat-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
    .stat-label { color: var(--text-secondary); font-size: 11.5px; font-weight: 500; }
    .stat-val {
      font-size: 24px; font-weight: 600; color: #f8fafc;
      font-variant-numeric: tabular-nums; letter-spacing: -0.02em; line-height: 1.2;
    }
    .stat-sub { color: var(--text-muted); font-size: 11.5px; margin-top: 3px; }

    .workspace-card { padding: 0; overflow: hidden; }
    .tabs-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 10px 16px; border-bottom: 1px solid var(--border);
      background: var(--bg-panel); flex-wrap: wrap;
    }
    .tabs {
      position: relative; display: inline-flex; gap: 2px;
      background: var(--bg); border: 1px solid var(--border);
      border-radius: 7px; padding: 3px; flex-wrap: wrap;
    }
    .tab-slider {
      position: absolute; top: 3px; left: 0; height: calc(100% - 6px);
      background: var(--bg-hover); border: 1px solid var(--border-strong);
      border-radius: 5px; pointer-events: none; z-index: 0;
      transition: transform 280ms var(--ease-fluid), width 280ms var(--ease-fluid), opacity 180ms ease;
    }
    .tab {
      position: relative; z-index: 1;
      display: inline-flex; align-items: center; gap: 7px;
      background: transparent; border: 1px solid transparent; color: var(--text-secondary);
      padding: 5px 11px; border-radius: 5px; cursor: pointer; font-size: 12px; font-weight: 500;
      transition: color 200ms var(--ease-fluid);
    }
    .tab:hover { color: var(--text); }
    .tab.active { color: #ffffff; }
    .tab-count {
      font-size: 10.5px; padding: 0 5px; border-radius: 4px;
      background: rgba(255, 255, 255, 0.05); color: var(--text-muted);
      transition: background 200ms var(--ease-fluid), color 200ms var(--ease-fluid);
    }
    .tab.active .tab-count { background: var(--primary-soft); color: #93c5fd; }
    .panel-body { padding: 16px; }

    @keyframes fluidPanelIn {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .panel-animate { animation: fluidPanelIn 240ms var(--ease-fluid) both; }

    .grid-2 { display: grid; grid-template-columns: 330px 1fr; gap: 14px; align-items: start; }
    @media (max-width: 980px) { .grid-2 { grid-template-columns: 1fr; } }

    .sidebar-box {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: 7px; padding: 10px;
    }
    .file-list {
      max-height: 640px; overflow-y: auto; display: flex;
      flex-direction: column; gap: 2px; padding-right: 4px;
    }
    .file-item {
      text-align: left; width: 100%; background: transparent; border: 1px solid transparent;
      color: var(--text-secondary); padding: 7px 9px; border-radius: 5px; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
      transition: background 160ms var(--ease-fluid), border-color 160ms var(--ease-fluid), color 160ms var(--ease-fluid);
    }
    .file-item:hover { background: var(--bg-panel); color: var(--text); }
    .file-item.active {
      background: var(--bg-elevated);
      border-color: var(--primary-border); color: #ffffff;
    }
    .file-path-col { min-width: 0; display: flex; flex-direction: column; }
    .file-name { font-size: 12px; color: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .file-dir { font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .subcard {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: 7px; padding: 14px;
    }
    .detail-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    @media (max-width: 820px) { .detail-grid { grid-template-columns: 1fr; } }

    .pill {
      display: inline-flex; align-items: center; gap: 4px;
      font-size: 11px; padding: 2px 7px; border-radius: 4px;
      border: 1px solid var(--border-strong); color: var(--text-secondary); white-space: nowrap;
      background: var(--bg-panel);
    }
    .pill-warn { color: var(--warn-text); border-color: var(--warn-border); background: var(--warn-soft); }
    .pill-ok { color: #6ee7b7; border-color: var(--ok-border); background: var(--ok-soft); }
    .pill-blue { color: #93c5fd; border-color: var(--primary-border); background: var(--primary-soft); }
    .pill-violet { color: var(--violet-text); border-color: rgba(139, 92, 246, 0.34); background: rgba(139, 92, 246, 0.08); }
    .pill-btn {
      cursor: pointer;
      transition: background 160ms var(--ease-fluid), border-color 160ms var(--ease-fluid), transform 140ms var(--ease-fluid);
    }
    .pill-btn:hover { background: var(--bg-hover); border-color: #60a5fa; transform: translateY(-1px); }

    .graph-box {
      background: #0b0c10;
      border: 1px solid var(--border);
      border-radius: 7px;
      position: relative;
      overflow: hidden;
    }
    .blast-graph-wrap { margin-bottom: 14px; }
    .blast-graph-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 12px; border-bottom: 1px solid var(--border);
      background: var(--bg-panel); flex-wrap: wrap; gap: 8px;
    }
    .legend { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--text-secondary); }
    .legend-item { display: inline-flex; align-items: center; gap: 5px; }
    .dot { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }

    .full-graph-toolbar {
      display: flex; align-items: center; justify-content: space-between;
      gap: 10px; margin-bottom: 10px; flex-wrap: wrap;
    }
    .full-graph-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .full-graph-canvas { height: 600px; width: 100%; cursor: grab; user-select: none; display: block; }
    .full-graph-canvas:active { cursor: grabbing; }
    .graph-viewport-smooth { transition: transform 280ms var(--ease-fluid); }

    .graph-inspector {
      position: absolute; right: 12px; bottom: 12px; width: 310px; max-width: calc(100% - 24px);
      background: rgba(16, 18, 22, 0.96); border: 1px solid var(--border-strong);
      border-radius: 7px; padding: 12px; backdrop-filter: blur(8px);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
      z-index: 5;
      animation: fluidPanelIn 200ms var(--ease-fluid) both;
    }
    .zoom-controls {
      position: absolute; left: 12px; bottom: 12px; z-index: 5;
      display: flex; gap: 2px; background: var(--bg-panel);
      border: 1px solid var(--border-strong); border-radius: 6px; padding: 3px;
    }
    .zoom-btn {
      background: transparent; border: none; color: var(--text-secondary); cursor: pointer;
      padding: 4px 8px; border-radius: 4px; font-size: 11.5px; font-weight: 500;
      transition: background 150ms ease, color 150ms ease;
    }
    .zoom-btn:hover { background: var(--bg-hover); color: #ffffff; }

    .svg-node { cursor: pointer; transition: opacity 220ms var(--ease-fluid); }
    .svg-node rect, .svg-node circle { transition: stroke 180ms var(--ease-fluid), fill 180ms var(--ease-fluid), stroke-width 180ms var(--ease-fluid); }
    .svg-node:hover rect, .svg-node:hover circle { stroke-width: 1.8; }
    .svg-edge { transition: stroke-opacity 220ms var(--ease-fluid), stroke-width 200ms var(--ease-fluid), stroke 200ms var(--ease-fluid); }

    .hotspot-chart-card {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: 7px; padding: 12px 14px; margin-bottom: 12px;
    }
    .bar-row {
      display: grid; grid-template-columns: 240px 1fr 72px; align-items: center;
      gap: 12px; padding: 5px 4px; border-radius: 4px; cursor: pointer;
      transition: background 150ms ease;
    }
    .bar-row:hover { background: var(--bg-panel); }
    @media (max-width: 700px) { .bar-row { grid-template-columns: 1fr; gap: 4px; } }
    .bar-track {
      height: 7px; border-radius: 3px; background: var(--bg-elevated);
      overflow: hidden; border: 1px solid var(--border);
    }
    .bar-fill { height: 100%; border-radius: 2px; background: var(--warn-text); transition: width 460ms var(--ease-fluid); }

    .row-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .decisions-grid { display: grid; grid-template-columns: 380px 1fr; gap: 14px; align-items: start; }
    @media (max-width: 960px) { .decisions-grid { grid-template-columns: 1fr; } }

    .section-title {
      font-size: 11px; font-weight: 600; color: var(--text-muted);
      text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;
    }
    .muted { color: var(--text-secondary); }
    .dim { color: var(--text-muted); }
    .hidden { display: none !important; }

    * { scrollbar-width: thin; scrollbar-color: #2b303c #090a0d; }
    *::-webkit-scrollbar { width: 6px; height: 6px; }
    *::-webkit-scrollbar-track { background: #090a0d; }
    *::-webkit-scrollbar-thumb { background: #2b303c; border-radius: 999px; }
    *::-webkit-scrollbar-thumb:hover { background: #3e4556; }

    .toast {
      position: fixed; bottom: 18px; right: 18px; z-index: 60;
      background: var(--bg-elevated); border: 1px solid var(--border-strong); color: var(--text);
      padding: 9px 14px; border-radius: 7px; font-size: 12px; max-width: 440px;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      opacity: 0; transform: translateY(10px) scale(0.98); pointer-events: none;
      transition: opacity 220ms var(--ease-fluid), transform 220ms var(--ease-fluid);
    }
    .toast.show { opacity: 1; transform: translateY(0) scale(1); }
    .toast.err { border-color: rgba(239, 68, 68, 0.55); color: #fecaca; }
    .toast.ok { border-color: var(--ok-border); color: #d1fae5; }
  </style>
</head>
<body>
  <header>
    <div class="container nav">
      <div class="brand">
        <div class="logo-mark" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <line x1="6" y1="6" x2="18" y2="12" stroke="#60a5fa" stroke-width="2" stroke-linecap="round"/>
            <line x1="6" y1="18" x2="18" y2="12" stroke="#10b981" stroke-width="2" stroke-linecap="round"/>
            <circle cx="6" cy="6" r="2.8" fill="#60a5fa"/>
            <circle cx="6" cy="18" r="2.8" fill="#10b981"/>
            <circle cx="18" cy="12" r="3" fill="#f1f5f9"/>
          </svg>
        </div>
        <span class="brand-title">WhyBase</span>
        <span class="badge mono" id="repo-name">local</span>
        <span class="status-chip"><span class="status-dot" id="live-dot"></span><span id="live-label">MCP Ready</span></span>
      </div>
      <div class="toolbar">
        <select id="ide-select" class="select mono" style="width:auto; padding:5px 10px; font-size:11.5px;" title="Target IDE for opening files">
          <option value="auto">IDE: Auto (Running)</option>
        </select>
        <span class="badge mono" id="sync-status">Ready</span>
        <button class="btn" id="sync-btn" onclick="triggerSync()">
          <svg id="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"></polyline>
            <polyline points="1 20 1 14 7 14"></polyline>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
          </svg>
          <span>Sync</span>
        </button>
      </div>
    </div>
  </header>

  <main class="container">
    <section class="stats">
      <div class="card stat-card clickable" onclick="switchTab('explorer', document.getElementById('tab-btn-explorer'))">
        <div class="stat-head">
          <span class="stat-label">Indexed Files</span>
          <span class="badge mono" id="st-edges-badge">0 links</span>
        </div>
        <div class="stat-val" id="st-files">-</div>
        <div class="stat-sub" id="st-edges">AST-parsed source modules</div>
      </div>

      <div class="card stat-card clickable" onclick="switchTab('graph', document.getElementById('tab-btn-graph'))">
        <div class="stat-head">
          <span class="stat-label">Commits Scanned</span>
          <span class="badge mono" id="st-repos-badge">1 repo</span>
        </div>
        <div class="stat-val" id="st-commits">-</div>
        <div class="stat-sub" id="st-repos">Git commit history</div>
      </div>

      <div class="card stat-card clickable" onclick="switchTab('hotspots', document.getElementById('tab-btn-hotspots'))">
        <div class="stat-head">
          <span class="stat-label">Fragile Hotspots</span>
          <span class="pill pill-warn mono">risk</span>
        </div>
        <div class="stat-val" id="st-hotspots">-</div>
        <div class="stat-sub">Files with frequent fixes &amp; reverts</div>
      </div>

      <div class="card stat-card clickable" onclick="switchTab('decisions', document.getElementById('tab-btn-decisions'))">
        <div class="stat-head">
          <span class="stat-label">Decisions &amp; Rules</span>
          <span class="pill pill-ok mono">active</span>
        </div>
        <div class="stat-val" id="st-decisions">-</div>
        <div class="stat-sub">Project guardrails &amp; constraints</div>
      </div>
    </section>

    <section class="card workspace-card">
      <div class="tabs-bar">
        <div class="tabs" id="tabs-container">
          <div class="tab-slider" id="tab-slider"></div>
          <button class="tab active" id="tab-btn-explorer" onclick="switchTab('explorer', this)">
            <span>Explorer &amp; Blast Radius</span>
            <span class="tab-count mono" id="tc-files">0</span>
          </button>
          <button class="tab" id="tab-btn-graph" onclick="switchTab('graph', this)">
            <span>Dependency Graph</span>
            <span class="tab-count mono" id="tc-edges">0</span>
          </button>
          <button class="tab" id="tab-btn-hotspots" onclick="switchTab('hotspots', this)">
            <span>Fragile Zones</span>
            <span class="tab-count mono" id="tc-hotspots">0</span>
          </button>
          <button class="tab" id="tab-btn-decisions" onclick="switchTab('decisions', this)">
            <span>Decisions &amp; Rules</span>
            <span class="tab-count mono" id="tc-decisions">0</span>
          </button>
        </div>
        <div class="dim mono" style="font-size:11.5px;" id="active-tab-hint">Select a file to inspect blast radius &amp; open callers in IDE</div>
      </div>

      <div class="panel-body">
        <!-- Tab 1: Explorer & Blast Radius -->
        <div id="tab-explorer" class="grid-2 panel-animate">
          <div class="sidebar-box">
            <input id="file-filter" class="input mono" placeholder="Filter files (e.g. auth, route, store)..." oninput="renderFileList()" style="margin-bottom:8px;" />
            <div id="file-list" class="file-list"></div>
          </div>
          <div id="file-detail" class="subcard" style="min-height: 460px;">
            <div class="muted">Select a file on the left to inspect its dependency flow, symbols, co-changes, and guardrails.</div>
          </div>
        </div>

        <!-- Tab 2: Full Interactive Dependency Graph -->
        <div id="tab-graph" class="hidden">
          <div class="full-graph-toolbar">
            <div class="full-graph-controls">
              <select id="graph-mode" class="select mono" style="width:auto;" onchange="renderFullGraph(true)">
                <option value="hubs">View: Architecture &amp; Modules</option>
                <option value="focus">View: Selected File 2-Hop Focus</option>
              </select>
              <select id="graph-module" class="select mono" style="width:auto;" onchange="renderFullGraph(true)">
                <option value="">All Modules</option>
              </select>
              <select id="graph-limit" class="select mono" style="width:auto;" onchange="renderFullGraph(true)">
                <option value="all">Scope: All Files (up to 250)</option>
                <option value="40">Top 40 Nodes</option>
                <option value="80">Top 80 Nodes</option>
                <option value="150">Top 150 Nodes</option>
              </select>
              <input id="graph-search" class="input mono" style="width:200px;" placeholder="Highlight path..." oninput="highlightGraphSearch()" />
              <span class="badge mono" id="graph-coverage-badge">-</span>
            </div>
            <div class="legend">
              <span class="legend-item"><span class="dot" style="background:#10b981;"></span> Caller Hub</span>
              <span class="legend-item"><span class="dot" style="background:#f59e0b;"></span> Fragile Risk</span>
              <span class="legend-item"><span class="dot" style="background:#3b82f6;"></span> Module</span>
              <span class="legend-item"><span class="dot" style="background:#f8fafc;"></span> Selected</span>
            </div>
          </div>

          <div class="graph-box" style="height:600px;">
            <svg id="knowledge-graph-svg" class="full-graph-canvas" viewBox="0 0 1200 600" preserveAspectRatio="xMidYMid meet"></svg>
            <div class="zoom-controls">
              <button class="zoom-btn mono" onclick="zoomGraph(1.22)" title="Zoom in">+</button>
              <button class="zoom-btn mono" onclick="fitGraphViewport(true)" id="zoom-label" title="Fit graph to view">100%</button>
              <button class="zoom-btn mono" onclick="zoomGraph(0.82)" title="Zoom out">-</button>
              <button class="zoom-btn" onclick="renderFullGraph(true)" title="Recompute layout">Relayout</button>
            </div>
            <div id="graph-inspector" class="graph-inspector hidden"></div>
          </div>
        </div>

        <!-- Tab 3: Fragile Zones -->
        <div id="tab-hotspots" class="hidden">
          <div id="hotspot-chart" class="hotspot-chart-card hidden"></div>
          <div class="muted" style="font-size:12px; margin-bottom:10px;">Files ranked by time-weighted bug-fix and revert history. Inspect blast radius or open in your running IDE.</div>
          <div id="hotspot-list" class="row-list"></div>
        </div>

        <!-- Tab 4: Decisions & Rules -->
        <div id="tab-decisions" class="hidden">
          <div class="decisions-grid">
            <div style="display:grid; gap:14px;">
              <form onsubmit="submitDecision(event)" class="subcard" style="display:grid; gap:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <h3 id="dec-form-title" style="font-size:14px; font-weight:600;">Record Architectural Decision</h3>
                  <button type="button" id="dec-cancel-btn" class="btn btn-sm hidden" onclick="cancelEditDecision()">Cancel</button>
                </div>
                <input type="hidden" id="dec-edit-id" value="" />
                <input id="dec-title" class="input" placeholder="Title (e.g. Payment webhook idempotency lock)" required />
                <input id="dec-rule" class="input" placeholder="Rule (e.g. Never remove LOCK_MS without distributed lock)" required />
                <input id="dec-paths" class="input mono" placeholder="Scoped paths/globs comma-separated (optional, e.g. src/billing/**)" />
                <textarea id="dec-context" class="input" rows="3" placeholder="Why this decision exists..." required></textarea>
                <div><button type="submit" id="dec-submit-btn" class="btn btn-primary">Save Decision</button></div>
              </form>

              <form onsubmit="submitRule(event)" class="subcard" style="display:grid; gap:9px;">
                <h3 style="font-size:13.5px; font-weight:600;">Add Guardrail Rule (.ai-context/rules.yaml)</h3>
                <div style="display:grid; grid-template-columns:110px 1fr; gap:8px;">
                  <select id="rule-sev" class="select mono">
                    <option value="must">must</option>
                    <option value="warn">warn</option>
                  </select>
                  <input id="rule-paths" class="input mono" placeholder="Paths (e.g. src/auth/**)" />
                </div>
                <input id="rule-text" class="input" placeholder="Rule description..." required />
                <div><button type="submit" class="btn btn-action">Add Rule</button></div>
              </form>
            </div>

            <div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:8px; flex-wrap:wrap;">
                <h3 style="font-size:14px; font-weight:600;">Active Rules &amp; Decisions</h3>
                <input id="dec-search" class="input mono" style="width:240px;" placeholder="Search decisions or rules..." oninput="renderDecisions()" />
              </div>
              <div id="decisions-list" class="row-list"></div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </main>

  <div id="toast" class="toast"></div>

  <script>
    const WHYBASE_TOKEN = document.querySelector('meta[name="whybase-token"]')?.getAttribute('content') || '';

    async function apiMutate(url, method, body) {
      const headers = { 'X-WhyBase-Token': WHYBASE_TOKEN };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      return fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    }

    let overview = null;
    let graphData = null;
    let activeFile = null;
    let activeSymbol = null;
    let lastBlastData = null;
    let expandedBlastCols = { deps: false, direct: false, trans: false };
    let toastTimer = null;

    let graphLayoutNodes = [];
    let graphLayoutNodeMap = new Map();
    let graphLayoutEdges = [];
    let graphSelectedId = null;
    let graphZoom = 1;
    let graphPanX = 0;
    let graphPanY = 0;
    let dragMode = null;
    let dragNode = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragOriginX = 0;
    let dragOriginY = 0;

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function shortBase(p) {
      const parts = String(p || '').split('/');
      return parts[parts.length - 1] || p;
    }

    function shortDir(p) {
      const parts = String(p || '').split('/');
      if (parts.length <= 1) return 'root';
      parts.pop();
      return parts.join('/');
    }

    function showToast(msg, kind) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.className = 'toast show ' + (kind === 'err' ? 'err' : 'ok');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { el.classList.remove('show'); }, 3500);
    }

    function positionTabSlider(btn) {
      const slider = document.getElementById('tab-slider');
      const target = btn || document.querySelector('.tab.active');
      if (!slider || !target) return;
      slider.style.width = target.offsetWidth + 'px';
      slider.style.transform = 'translateX(' + target.offsetLeft + 'px)';
    }

    async function loadEditors() {
      try {
        const resp = await fetch('/api/editors');
        const data = await resp.json();
        const sel = document.getElementById('ide-select');
        const prev = sel.value || 'auto';
        const opts = ['<option value="auto">IDE: Auto (Active Project)</option>'];
        for (const ed of (data.editors || [])) {
          const state = ed.projectOpen ? 'project open' : (ed.running ? 'running' : (ed.cliAvailable ? 'installed' : 'not found'));
          opts.push('<option value="' + esc(ed.id) + '">' + esc(ed.name) + ' (' + state + ')</option>');
        }
        sel.innerHTML = opts.join('');
        sel.value = prev;
      } catch (_) {}
    }

    async function openInIde(filePath) {
      if (!filePath) return;
      const editor = document.getElementById('ide-select')?.value || 'auto';
      try {
        const resp = await apiMutate('/api/open', 'POST', { path: filePath, editor });
        const data = await resp.json();
        if (resp.ok && data.ok) {
          showToast(data.message, 'ok');
        } else {
          showToast(data.message || 'Could not open file in IDE', 'err');
        }
      } catch (err) {
        showToast('Failed to reach WhyBase local server', 'err');
      }
      loadEditors();
    }

    function switchTab(name, btn) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      const activeBtn = btn || document.getElementById('tab-btn-' + name);
      if (activeBtn) {
        activeBtn.classList.add('active');
        positionTabSlider(activeBtn);
      }
      const hints = {
        explorer: 'Select a file to inspect symbol callers, co-changes, and open in IDE',
        graph: 'Drag nodes or canvas, scroll to zoom, click any node to inspect links',
        hotspots: 'Bug-prone files ranked by time-weighted fix & revert history',
        decisions: 'Create, edit, search, and enforce guardrails across editors'
      };
      document.getElementById('active-tab-hint').textContent = hints[name] || '';
      ['explorer', 'graph', 'hotspots', 'decisions'].forEach(id => {
        const el = document.getElementById('tab-' + id);
        if (id === name) {
          el.classList.remove('hidden');
          el.classList.remove('panel-animate');
          void el.offsetWidth;
          el.classList.add('panel-animate');
        } else {
          el.classList.add('hidden');
        }
      });
      if (name === 'graph') ensureGraphLoaded();
      if (name === 'hotspots') animateHotspotBars();
    }

    async function loadOverview() {
      const resp = await fetch('/api/overview');
      overview = await resp.json();
      document.getElementById('repo-name').textContent = overview.repoName;
      document.getElementById('st-files').textContent = overview.totalFilesIndexed;
      document.getElementById('st-edges-badge').textContent = (overview.totalEdges ?? 0) + ' links';
      document.getElementById('st-commits').textContent = overview.totalCommitsScanned;
      const rc = overview.reposScanned || 1;
      document.getElementById('st-repos-badge').textContent = rc + ' repo' + (rc === 1 ? '' : 's');
      document.getElementById('st-hotspots').textContent = overview.hotspots.length;
      document.getElementById('st-decisions').textContent = (overview.decisions.length + overview.rules.length);

      document.getElementById('tc-files').textContent = overview.totalFilesIndexed;
      document.getElementById('tc-edges').textContent = overview.totalEdges ?? 0;
      document.getElementById('tc-hotspots').textContent = overview.hotspots.length;
      document.getElementById('tc-decisions').textContent = (overview.decisions.length + overview.rules.length);

      positionTabSlider();
      renderFileList();
      renderHotspots();
      renderDecisions();
      if (!activeFile && overview.files.length > 0) {
        selectFile(overview.files[0].path);
      } else if (activeFile) {
        selectFile(activeFile, activeSymbol);
      }
    }

    async function ensureGraphLoaded(forceReload) {
      if (!graphData || forceReload) {
        const resp = await fetch('/api/graph');
        graphData = await resp.json();
        populateModuleFilter();
        renderFullGraph(true);
      } else if (graphLayoutNodes.length === 0) {
        renderFullGraph(true);
      }
    }

    function populateModuleFilter() {
      const sel = document.getElementById('graph-module');
      const prev = sel.value || '';
      const dirs = new Set();
      for (const n of (graphData?.nodes || [])) {
        const seg = n.id.split('/')[0];
        if (seg && seg !== n.id) dirs.add(seg);
      }
      const opts = ['<option value="">All Modules</option>'];
      Array.from(dirs).sort().forEach(d => {
        opts.push('<option value="' + esc(d) + '">' + esc(d) + '/</option>');
      });
      sel.innerHTML = opts.join('');
      sel.value = prev;
    }

    function renderFileList() {
      const q = (document.getElementById('file-filter').value || '').toLowerCase();
      const listEl = document.getElementById('file-list');
      const items = (overview?.files || []).filter(f => f.path.toLowerCase().includes(q));
      if (items.length === 0) {
        listEl.innerHTML = '<div class="dim" style="padding:12px; font-size:12px;">No matching files found.</div>';
        return;
      }
      listEl.innerHTML = items.slice(0, 400).map(f => {
        const isActive = f.path === activeFile ? 'active' : '';
        const badges = [];
        if (f.dependentCount > 0) badges.push('<span class="pill pill-ok mono">' + f.dependentCount + '</span>');
        if (f.fragileScore > 0) badges.push('<span class="pill pill-warn mono">R' + f.fragileScore + '</span>');
        return '<button class="file-item ' + isActive + '" data-select-file="' + esc(f.path) + '">' +
          '<div class="file-path-col">' +
            '<span class="file-name mono">' + esc(shortBase(f.path)) + '</span>' +
            '<span class="file-dir mono">' + esc(shortDir(f.path)) + '</span>' +
          '</div>' +
          '<span style="display:flex; gap:4px; flex-shrink:0;">' + badges.join('') + '</span>' +
        '</button>';
      }).join('');
    }

    function buildBlastRadiusSvg(targetPath, deps, directCallers, transitiveOnly) {
      const defaultMax = 6;
      const colDeps = expandedBlastCols.deps ? deps : deps.slice(0, defaultMax);
      const colDirect = expandedBlastCols.direct ? directCallers : directCallers.slice(0, defaultMax);
      const colTrans = expandedBlastCols.trans ? transitiveOnly : transitiveOnly.slice(0, defaultMax);

      const depsMore = deps.length > defaultMax ? deps.length - defaultMax : 0;
      const directMore = directCallers.length > defaultMax ? directCallers.length - defaultMax : 0;
      const transMore = transitiveOnly.length > defaultMax ? transitiveOnly.length - defaultMax : 0;

      const depsHasCtrl = depsMore > 0;
      const directHasCtrl = directMore > 0;
      const transHasCtrl = transMore > 0;

      const rowsMax = Math.max(
        1,
        colDeps.length + (depsHasCtrl ? 1 : 0),
        colDirect.length + (directHasCtrl ? 1 : 0),
        colTrans.length + (transHasCtrl ? 1 : 0)
      );
      const rowH = 44;
      const padY = 28;
      const height = Math.max(176, rowsMax * rowH + padY * 2);
      const width = 840;

      const xDeps = 18;
      const xCenter = colTrans.length > 0 ? 240 : 320;
      const xDirect = colTrans.length > 0 ? 462 : 600;
      const xTrans = 664;
      const boxW = 160;
      const boxH = 34;

      const centerY = height / 2 - boxH / 2;

      function colPositions(count, hasCtrl) {
        const total = count + (hasCtrl ? 1 : 0);
        if (total === 0) return [];
        const span = total * rowH;
        const startY = (height - span) / 2 + (rowH - boxH) / 2;
        const ys = [];
        for (let i = 0; i < total; i++) ys.push(startY + i * rowH);
        return ys;
      }

      const depYs = colPositions(colDeps.length, depsHasCtrl);
      const dirYs = colPositions(colDirect.length, directHasCtrl);
      const trnYs = colPositions(colTrans.length, transHasCtrl);

      const paths = [];
      const nodes = [];

      function curve(x1, y1, x2, y2, color, opacity) {
        const mx = (x1 + x2) / 2;
        return '<path class="svg-edge" d="M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2 + '" fill="none" stroke="' + color + '" stroke-width="1.4" stroke-opacity="' + opacity + '" />';
      }

      function nodeRect(x, y, pathStr, stroke, fill, textColor, clickable) {
        const title = esc(pathStr);
        const name = esc(shortBase(pathStr));
        const sub = esc(shortDir(pathStr));
        const cls = clickable ? 'svg-node' : '';
        const attr = clickable ? ' data-select-file="' + title + '"' : '';
        return '<g class="' + cls + '"' + attr + '>' +
          '<title>' + title + '</title>' +
          '<rect x="' + x + '" y="' + y + '" width="' + boxW + '" height="' + boxH + '" rx="5" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.15"/>' +
          '<text x="' + (x + 10) + '" y="' + (y + 15) + '" fill="' + textColor + '" font-size="11" font-family="JetBrains Mono, monospace">' + (name.length > 20 ? name.slice(0, 19) + '..' : name) + '</text>' +
          '<text x="' + (x + 10) + '" y="' + (y + 27) + '" fill="#656d7c" font-size="9.5" font-family="JetBrains Mono, monospace">' + (sub.length > 22 ? '..' + sub.slice(-20) : sub) + '</text>' +
        '</g>';
      }

      function toggleRect(x, y, colKey, hiddenCount, isExpanded, color) {
        const label = isExpanded ? 'Show fewer' : ('+' + hiddenCount + ' more files');
        const tip = isExpanded ? 'Collapse extra files' : 'Click to expand all ' + (hiddenCount + defaultMax) + ' files';
        return '<g class="svg-node" data-toggle-blast-col="' + colKey + '">' +
          '<title>' + tip + '</title>' +
          '<rect x="' + x + '" y="' + y + '" width="' + boxW + '" height="' + boxH + '" rx="5" fill="#14171d" stroke="' + color + '" stroke-opacity="0.45" stroke-dasharray="3 3" stroke-width="1.1"/>' +
          '<text x="' + (x + boxW / 2) + '" y="' + (y + 21) + '" text-anchor="middle" fill="' + color + '" font-size="11" font-weight="500" font-family="JetBrains Mono, monospace">' + label + '</text>' +
        '</g>';
      }

      nodes.push('<text x="' + (xDeps + boxW / 2) + '" y="16" text-anchor="middle" fill="#656d7c" font-size="10" font-weight="600" font-family="Inter, sans-serif">IMPORTS (' + deps.length + ')</text>');
      nodes.push('<text x="' + (xCenter + boxW / 2) + '" y="16" text-anchor="middle" fill="#6ee7b7" font-size="10" font-weight="600" font-family="Inter, sans-serif">' + (activeSymbol ? ('SYMBOL: ' + esc(activeSymbol)) : 'TARGET FILE') + '</text>');
      nodes.push('<text x="' + (xDirect + boxW / 2) + '" y="16" text-anchor="middle" fill="#656d7c" font-size="10" font-weight="600" font-family="Inter, sans-serif">DIRECT CALLERS (' + directCallers.length + ')</text>');
      if (colTrans.length > 0) {
        nodes.push('<text x="' + (xTrans + boxW / 2) + '" y="16" text-anchor="middle" fill="#656d7c" font-size="10" font-weight="600" font-family="Inter, sans-serif">TRANSITIVE (' + transitiveOnly.length + ')</text>');
      }

      colDeps.forEach((p, idx) => {
        const y = depYs[idx];
        paths.push(curve(xDeps + boxW, y + boxH / 2, xCenter, centerY + boxH / 2, '#3b82f6', '0.5'));
        nodes.push(nodeRect(xDeps, y, p, 'rgba(59, 130, 246, 0.45)', '#111622', '#bfdbfe', true));
      });
      if (depsHasCtrl) {
        const y = depYs[colDeps.length];
        paths.push(curve(xDeps + boxW, y + boxH / 2, xCenter, centerY + boxH / 2, '#3b82f6', '0.25'));
        nodes.push(toggleRect(xDeps, y, 'deps', depsMore, expandedBlastCols.deps, '#93c5fd'));
      }

      colDirect.forEach((p, idx) => {
        const y = dirYs[idx];
        paths.push(curve(xCenter + boxW, centerY + boxH / 2, xDirect, y + boxH / 2, '#10b981', '0.52'));
        nodes.push(nodeRect(xDirect, y, p, 'rgba(16, 185, 129, 0.45)', '#0f1916', '#a7f3d0', true));
      });
      if (directHasCtrl) {
        const y = dirYs[colDirect.length];
        paths.push(curve(xCenter + boxW, centerY + boxH / 2, xDirect, y + boxH / 2, '#10b981', '0.25'));
        nodes.push(toggleRect(xDirect, y, 'direct', directMore, expandedBlastCols.direct, '#6ee7b7'));
      }

      if (colTrans.length > 0) {
        const anchorY = dirYs.length > 0 ? (dirYs[0] + dirYs[Math.min(colDirect.length - 1, dirYs.length - 1)]) / 2 + boxH / 2 : centerY + boxH / 2;
        const srcX = colDirect.length > 0 ? xDirect + boxW : xCenter + boxW;
        colTrans.forEach((item, idx) => {
          const y = trnYs[idx];
          paths.push(curve(srcX, anchorY, xTrans, y + boxH / 2, '#8b5cf6', '0.42'));
          nodes.push(nodeRect(xTrans, y, item.path, 'rgba(139, 92, 246, 0.42)', '#151321', '#ddd6fe', true));
        });
        if (transHasCtrl) {
          const y = trnYs[colTrans.length];
          paths.push(curve(srcX, anchorY, xTrans, y + boxH / 2, '#8b5cf6', '0.22'));
          nodes.push(toggleRect(xTrans, y, 'trans', transMore, expandedBlastCols.trans, '#c4b5fd'));
        }
      }

      nodes.push(nodeRect(xCenter, centerY, targetPath, '#10b981', '#11221c', '#ffffff', false));

      return '<svg viewBox="0 0 ' + width + ' ' + height + '" style="width:100%; height:auto; display:block;">' +
        paths.join('') + nodes.join('') + '</svg>';
    }

    function renderBlastGraphContainer() {
      const container = document.getElementById('blast-graph-body');
      if (!container || !lastBlastData) return;
      const directCallers = lastBlastData.blast.directDependents || [];
      const deps = lastBlastData.ast?.resolvedDeps || [];
      const transitiveOnly = (lastBlastData.blast.transitiveDependents || []).filter(t => t.hops > 1);
      container.innerHTML = buildBlastRadiusSvg(lastBlastData.path, deps, directCallers, transitiveOnly);
    }

    async function selectFile(filePath, symbolFilter) {
      if (filePath !== activeFile) {
        expandedBlastCols = { deps: false, direct: false, trans: false };
      }
      activeFile = filePath;
      activeSymbol = symbolFilter || null;
      renderFileList();
      const qs = 'path=' + encodeURIComponent(filePath) + (activeSymbol ? '&symbol=' + encodeURIComponent(activeSymbol) : '');
      const resp = await fetch('/api/blast-radius?' + qs);
      const data = await resp.json();
      lastBlastData = data;
      const detail = document.getElementById('file-detail');

      const directCallers = data.blast.directDependents || [];
      const deps = data.ast?.resolvedDeps || [];
      const transitiveOnly = (data.blast.transitiveDependents || []).filter(t => t.hops > 1);
      const relatedTests = data.blast.relatedTests || [];
      const symbolCallers = data.blast.symbolCallers || [];
      const coChanged = data.coChangedWith || [];

      const callersHtml = directCallers.map(d =>
        '<button class="pill pill-ok pill-btn mono" title="Open in running IDE" data-open-ide="' + esc(d) + '">' + esc(d) + '</button>'
      ).join(' ') || '<span class="dim" style="font-size:12px;">No direct callers</span>';

      const depsHtml = deps.map(d =>
        '<button class="pill pill-blue pill-btn mono" title="Open in running IDE" data-open-ide="' + esc(d) + '">' + esc(d) + '</button>'
      ).join(' ') || '<span class="dim" style="font-size:12px;">None</span>';

      const symbolHtml = symbolCallers.map(sc => {
        const isSel = activeSymbol === sc.symbol;
        return '<button class="pill ' + (isSel ? 'pill-blue' : '') + ' pill-btn mono" data-filter-symbol="' + esc(isSel ? '' : sc.symbol) + '" title="Filter callers for symbol ' + esc(sc.symbol) + '">' +
          esc(sc.symbol) + ' (' + sc.callers.length + ')</button>';
      }).join(' ');

      const coChangeHtml = coChanged.map(c =>
        '<button class="pill pill-warn pill-btn mono" data-select-file="' + esc(c.path) + '" title="Inspect co-changed file">' + esc(c.path) + ' (' + c.count + 'x)</button>'
      ).join(' ');

      const transHtml = transitiveOnly.map(t =>
        '<button class="pill pill-violet pill-btn mono" title="Open in running IDE (' + t.hops + ' hops)" data-open-ide="' + esc(t.path) + '">' + esc(t.path) + ' (' + t.hops + 'h)</button>'
      ).join(' ');

      const testsHtml = relatedTests.map(t =>
        '<button class="pill pill-btn mono" title="Open test in IDE" data-open-ide="' + esc(t) + '">' + esc(t) + '</button>'
      ).join(' ');

      const routesHtml = (data.blast.affectedRoutes || []).map(r =>
        '<span class="pill pill-blue mono">' + esc(r) + '</span>'
      ).join(' ');

      const commits = (data.git?.recentCommits || []).slice(0, 6).map(c => {
        const tag = c.isRevert ? '<span class="pill pill-warn mono">revert</span>' : (c.isBugFix ? '<span class="pill pill-warn mono">fix</span>' : '');
        return '<div style="font-size:12px; display:flex; align-items:center; gap:8px; padding:4px 0; border-bottom:1px solid var(--border);">' +
          '<span class="mono dim">' + esc(c.hash) + '</span>' + tag +
          '<span style="color:#d1d5db;">' + esc(c.subject) + '</span></div>';
      }).join('') || '<div class="dim" style="font-size:12px;">No git commits recorded</div>';

      const guardItems = (data.guardrails?.decisions || []).map(d =>
        '<div style="font-size:12px; color:#fcd34d; padding:6px 10px; border-radius:5px; background:var(--warn-soft); border:1px solid var(--warn-border);">' +
          '<strong>' + esc(d.title) + ':</strong> ' + esc(d.rule) +
        '</div>'
      ).join('');

      const aiNoteHtml = data.aiSummary
        ? '<div style="margin-bottom:12px; padding:9px 12px; border-radius:6px; background:var(--primary-soft); border:1px solid var(--primary-border); font-size:12px; color:#dbeafe;">' +
            '<span class="mono" style="font-size:10.5px; color:#93c5fd; margin-right:6px;">[AI SUMMARY]</span>' + esc(data.aiSummary) +
          '</div>'
        : '';

      const fragileScore = data.git?.fragileScore || 0;
      const fragileBadge = fragileScore > 0
        ? '<span class="pill pill-warn mono">Risk ' + fragileScore + '</span>'
        : '<span class="pill mono">Stable</span>';

      detail.innerHTML =
        '<div class="panel-animate">' +
          '<div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:12px; gap:10px; flex-wrap:wrap;">' +
            '<div style="min-width:0; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
              '<h3 class="mono" style="font-size:14px; color:#ffffff; word-break:break-all;">' + esc(filePath) + '</h3>' +
              (data.ast?.language ? '<span class="pill mono">' + esc(data.ast.language) + '</span>' : '') +
              fragileBadge +
            '</div>' +
            '<div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">' +
              '<span class="pill pill-ok mono">Impacted: ' + data.blast.totalImpacted + '</span>' +
              '<button class="btn btn-sm" data-focus-graph="' + esc(filePath) + '">View in Graph</button>' +
              '<button class="btn btn-sm btn-action" data-open-ide="' + esc(filePath) + '">Open in IDE</button>' +
            '</div>' +
          '</div>' +

          aiNoteHtml +

          '<div class="graph-box blast-graph-wrap">' +
            '<div class="blast-graph-header">' +
              '<span class="mono" style="font-size:11.5px; color:var(--text);">Blast Radius Flow' + (activeSymbol ? (' (' + esc(activeSymbol) + ')') : '') + '</span>' +
              '<span class="dim" style="font-size:11px;">Click a node to inspect or expand; click file pills below to open in IDE</span>' +
            '</div>' +
            '<div id="blast-graph-body" style="padding:8px 10px;"></div>' +
          '</div>' +

          '<div class="detail-grid">' +
            '<div style="display:grid; gap:12px;">' +
              '<div><div class="section-title">Direct Callers (Click to Open in IDE)</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + callersHtml + '</div></div>' +
              (symbolHtml ? '<div><div class="section-title">Symbol Callers (Click to Filter Diagram)</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + symbolHtml + '</div></div>' : '') +
              '<div><div class="section-title">Dependencies (Click to Open in IDE)</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + depsHtml + '</div></div>' +
              (coChangeHtml ? '<div><div class="section-title">Frequently Co-Changed With (Git Coupling)</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + coChangeHtml + '</div></div>' : '') +
              (transHtml ? '<div><div class="section-title">Transitive Impact</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + transHtml + '</div></div>' : '') +
              (testsHtml ? '<div><div class="section-title">Related Tests</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + testsHtml + '</div></div>' : '') +
            '</div>' +
            '<div style="display:grid; gap:12px;">' +
              (routesHtml ? '<div><div class="section-title">Affected Routes</div><div style="display:flex; flex-wrap:wrap; gap:5px;">' + routesHtml + '</div></div>' : '') +
              '<div><div class="section-title">Exports</div><div class="mono" style="font-size:12px; color:#93c5fd; word-break:break-word;">' + esc((data.ast?.exports || []).join(', ') || 'None') + '</div></div>' +
              (guardItems ? '<div><div class="section-title">Applicable Decisions</div><div class="row-list" style="margin-top:4px;">' + guardItems + '</div></div>' : '') +
              '<div><div class="section-title">Recent Commits</div><div class="row-list" style="margin-top:4px;">' + commits + '</div></div>' +
            '</div>' +
          '</div>' +
        '</div>';

      renderBlastGraphContainer();
    }

    function focusFileInGraph(filePath) {
      activeFile = filePath;
      graphSelectedId = filePath;
      document.getElementById('graph-mode').value = 'focus';
      switchTab('graph', document.getElementById('tab-btn-graph'));
      ensureGraphLoaded().then(() => renderFullGraph(true));
    }

    function renderFullGraph(recomputeLayout) {
      if (!graphData) return;
      const mode = document.getElementById('graph-mode').value;
      const modFilter = document.getElementById('graph-module').value;
      const limitVal = document.getElementById('graph-limit').value || 'all';
      const limit = limitVal === 'all' ? 250 : parseInt(limitVal, 10);

      if (recomputeLayout) {
        const allNodes = graphData.nodes || [];
        const allEdges = graphData.edges || [];
        const byId = new Map(allNodes.map(n => [n.id, n]));

        const pool = modFilter ? allNodes.filter(n => n.id.startsWith(modFilter + '/')) : allNodes;
        let chosenIds = new Set();

        if (mode === 'focus' && (graphSelectedId || activeFile)) {
          const seed = byId.has(graphSelectedId) ? graphSelectedId : (byId.has(activeFile) ? activeFile : null);
          if (seed) {
            chosenIds.add(seed);
            const adj = new Map();
            for (const e of allEdges) {
              if (!adj.has(e.from)) adj.set(e.from, []);
              if (!adj.has(e.to)) adj.set(e.to, []);
              adj.get(e.from).push(e.to);
              adj.get(e.to).push(e.from);
            }
            let frontier = [seed];
            for (let hop = 0; hop < 2 && chosenIds.size < limit; hop++) {
              const next = [];
              for (const cur of frontier) {
                for (const nb of (adj.get(cur) || [])) {
                  if (!chosenIds.has(nb) && chosenIds.size < limit) {
                    chosenIds.add(nb);
                    next.push(nb);
                  }
                }
              }
              frontier = next;
            }
          }
        }

        if (chosenIds.size === 0) {
          const ranked = [...pool].sort((a, b) => {
            const sa = a.callers * 3 + a.deps + a.fragileScore * 2;
            const sb = b.callers * 3 + b.deps + b.fragileScore * 2;
            return sb - sa || a.id.localeCompare(b.id);
          });
          ranked.slice(0, limit).forEach(n => chosenIds.add(n.id));
        }

        const subNodes = allNodes.filter(n => chosenIds.has(n.id));
        const subEdges = allEdges.filter(e => chosenIds.has(e.from) && chosenIds.has(e.to));

        const covBadge = document.getElementById('graph-coverage-badge');
        if (covBadge) covBadge.textContent = subNodes.length + ' / ' + pool.length + ' files';

        const W = 1200, H = 600, cx = W / 2, cy = H / 2;
        const spreadR = Math.max(180, Math.min(540, Math.sqrt(Math.max(1, subNodes.length)) * 78));
        const dirs = Array.from(new Set(subNodes.map(n => n.dir))).sort();
        const dirAngle = new Map(dirs.map((d, i) => [d, (i / Math.max(1, dirs.length)) * Math.PI * 2]));

        graphLayoutNodes = subNodes.map((n, idx) => {
          const angle = (dirAngle.get(n.dir) || 0) + ((idx % 7) - 3) * 0.18;
          const radius = n.id === graphSelectedId ? 10 : (spreadR * (0.45 + (idx % 5) * 0.14));
          return {
            ...n,
            x: cx + Math.cos(angle) * radius,
            y: cy + Math.sin(angle) * radius,
            vx: 0,
            vy: 0,
            r: Math.min(18, Math.max(7, 7 + Math.sqrt(n.callers + n.deps) * 2.1))
          };
        });
        graphLayoutNodeMap = new Map(graphLayoutNodes.map(n => [n.id, n]));
        graphLayoutEdges = subEdges;

        const N = graphLayoutNodes.length;
        const minLabelX = 128, minLabelY = 54;
        for (let iter = 0; iter < 150; iter++) {
          for (let i = 0; i < N; i++) {
            const a = graphLayoutNodes[i];
            for (let j = i + 1; j < N; j++) {
              const b = graphLayoutNodes[j];
              const dx = a.x - b.x;
              const dy = a.y - b.y;
              const d2 = dx * dx + dy * dy + 1;
              if (d2 < 90000) {
                const d = Math.sqrt(d2);
                const force = 3200 / d2;
                const fx = (dx / d) * force;
                const fy = (dy / d) * force;
                a.vx += fx; a.vy += fy;
                b.vx -= fx; b.vy -= fy;
              }
              if (iter > 40 && Math.abs(dx) < minLabelX && Math.abs(dy) < minLabelY) {
                const overlapX = minLabelX - Math.abs(dx);
                const overlapY = minLabelY - Math.abs(dy);
                if (overlapX < overlapY) {
                  const push = (dx >= 0 ? 1 : -1) * overlapX * 0.18;
                  a.vx += push; b.vx -= push;
                } else {
                  const push = (dy >= 0 ? 1 : -1) * overlapY * 0.22;
                  a.vy += push; b.vy -= push;
                }
              }
            }
          }
          for (const e of graphLayoutEdges) {
            const a = graphLayoutNodeMap.get(e.from);
            const b = graphLayoutNodeMap.get(e.to);
            if (!a || !b) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;
            const pull = (d - 165) * 0.028;
            const fx = (dx / d) * pull;
            const fy = (dy / d) * pull;
            a.vx += fx; a.vy += fy;
            b.vx -= fx; b.vy -= fy;
          }
          for (const n of graphLayoutNodes) {
            n.vx += (cx - n.x) * 0.008;
            n.vy += (cy - n.y) * 0.01;
            n.vx *= 0.8; n.vy *= 0.8;
            n.x += n.vx; n.y += n.vy;
          }
        }
        fitGraphViewport(false);
      }

      drawKnowledgeSvg(false);
      updateGraphInspector();
    }

    function fitGraphViewport(smooth) {
      if (graphLayoutNodes.length === 0) {
        graphZoom = 1; graphPanX = 0; graphPanY = 0;
        return;
      }
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of graphLayoutNodes) {
        minX = Math.min(minX, n.x - 90); maxX = Math.max(maxX, n.x + 90);
        minY = Math.min(minY, n.y - 45); maxY = Math.max(maxY, n.y + 55);
      }
      const boxW = Math.max(240, maxX - minX);
      const boxH = Math.max(180, maxY - minY);
      const scale = Math.min(1.4, Math.max(0.32, Math.min(1120 / boxW, 540 / boxH)));
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      graphZoom = scale;
      graphPanX = 600 - midX * scale;
      graphPanY = 300 - midY * scale;
      const lbl = document.getElementById('zoom-label');
      if (lbl) lbl.textContent = Math.round(graphZoom * 100) + '%';
      if (smooth) drawKnowledgeSvg(true);
    }

    function drawKnowledgeSvg(animateViewport) {
      const svg = document.getElementById('knowledge-graph-svg');
      if (!svg) return;
      const searchQ = (document.getElementById('graph-search')?.value || '').trim().toLowerCase();

      const connected = new Set();
      if (graphSelectedId) {
        connected.add(graphSelectedId);
        for (const e of graphLayoutEdges) {
          if (e.from === graphSelectedId) connected.add(e.to);
          if (e.to === graphSelectedId) connected.add(e.from);
        }
      }

      const defs = '<defs>' +
        '<marker id="arrow-muted" viewBox="0 0 10 10" refX="14" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" fill-opacity="0.5"/></marker>' +
        '<marker id="arrow-caller" viewBox="0 0 10 10" refX="14" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981"/></marker>' +
        '<marker id="arrow-dep" viewBox="0 0 10 10" refX="14" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6"/></marker>' +
      '</defs>';

      const edgeLines = graphLayoutEdges.map(e => {
        const a = graphLayoutNodeMap.get(e.from);
        const b = graphLayoutNodeMap.get(e.to);
        if (!a || !b) return '';
        let stroke = '#2d3544', opacity = graphSelectedId ? '0.1' : '0.42', width = '1.1', marker = 'url(#arrow-muted)';
        if (graphSelectedId) {
          if (e.to === graphSelectedId) { stroke = '#10b981'; opacity = '0.92'; width = '1.8'; marker = 'url(#arrow-caller)'; }
          else if (e.from === graphSelectedId) { stroke = '#3b82f6'; opacity = '0.92'; width = '1.8'; marker = 'url(#arrow-dep)'; }
        }
        return '<line class="svg-edge" x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) + '" stroke="' + stroke + '" stroke-opacity="' + opacity + '" stroke-width="' + width + '" marker-end="' + marker + '" />';
      }).join('');

      const nodeEls = graphLayoutNodes.map(n => {
        const isSel = n.id === graphSelectedId;
        const isMatch = searchQ && n.id.toLowerCase().includes(searchQ);
        const dimmed = (graphSelectedId && !connected.has(n.id)) || (searchQ && !isMatch);
        let fill = '#131722', stroke = '#3b82f6';
        if (n.fragileScore >= 5) { fill = '#1f160c'; stroke = '#f59e0b'; }
        else if (n.callers >= 2) { fill = '#0f1c18'; stroke = '#10b981'; }
        if (isSel || isMatch) stroke = '#f8fafc';

        const showLabel = isSel || isMatch || connected.has(n.id) || n.callers >= 2 || graphZoom >= 0.72 || graphLayoutNodes.length <= 75;
        const opacity = dimmed ? '0.2' : '1';
        const label = n.label.length > 22 ? n.label.slice(0, 20) + '..' : n.label;

        return '<g class="svg-node" data-graph-node="' + esc(n.id) + '" opacity="' + opacity + '">' +
          '<title>' + esc(n.id) + ' (' + n.callers + ' callers, ' + n.deps + ' deps, risk ' + n.fragileScore + ')</title>' +
          (isSel ? '<circle cx="' + n.x.toFixed(1) + '" cy="' + n.y.toFixed(1) + '" r="' + (n.r + 5).toFixed(1) + '" fill="none" stroke="#f8fafc" stroke-opacity="0.35" stroke-width="1.5" />' : '') +
          '<circle cx="' + n.x.toFixed(1) + '" cy="' + n.y.toFixed(1) + '" r="' + n.r.toFixed(1) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (isSel ? '2.2' : '1.4') + '" />' +
          (showLabel ? '<text x="' + n.x.toFixed(1) + '" y="' + (n.y + n.r + 13).toFixed(1) + '" text-anchor="middle" fill="' + (isSel ? '#ffffff' : '#cbd5e1') + '" font-size="10.5" font-family="JetBrains Mono, monospace">' + esc(label) + '</text>' : '') +
        '</g>';
      }).join('');

      const transform = 'translate(' + graphPanX.toFixed(1) + ' ' + graphPanY.toFixed(1) + ') scale(' + graphZoom.toFixed(3) + ')';
      if (graphLayoutNodes.length === 0) {
        svg.innerHTML = '<text x="600" y="300" text-anchor="middle" fill="#656d7c" font-size="13" font-family="Inter, sans-serif">No AST code files available to visualize.</text>';
        return;
      }
      const cls = animateViewport ? 'graph-viewport-smooth' : '';
      svg.innerHTML = defs + '<g id="graph-viewport" class="' + cls + '" transform="' + transform + '">' + edgeLines + nodeEls + '</g>';
    }

    function updateGraphInspector() {
      const box = document.getElementById('graph-inspector');
      if (!graphSelectedId || !graphLayoutNodeMap.has(graphSelectedId)) {
        box.classList.add('hidden');
        return;
      }
      const n = graphLayoutNodeMap.get(graphSelectedId);
      box.classList.remove('hidden');
      box.innerHTML =
        '<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">' +
          '<div class="mono" style="font-size:12px; color:#ffffff; word-break:break-all;">' + esc(n.id) + '</div>' +
          '<button class="zoom-btn" onclick="graphSelectedId=null; drawKnowledgeSvg(false); updateGraphInspector();" title="Close">x</button>' +
        '</div>' +
        '<div style="display:flex; gap:6px; flex-wrap:wrap; margin:8px 0 10px;">' +
          '<span class="pill pill-ok mono">' + n.callers + ' callers</span>' +
          '<span class="pill pill-blue mono">' + n.deps + ' deps</span>' +
          '<span class="pill ' + (n.fragileScore > 0 ? 'pill-warn' : '') + ' mono">Risk ' + n.fragileScore + '</span>' +
        '</div>' +
        '<div style="display:flex; gap:6px; flex-wrap:wrap;">' +
          '<button class="btn btn-sm" data-inspect-file="' + esc(n.id) + '">Inspect</button>' +
          '<button class="btn btn-sm" onclick="document.getElementById(\\'graph-mode\\').value=\\'focus\\'; renderFullGraph(true);">2-Hop Focus</button>' +
          '<button class="btn btn-sm btn-action" data-open-ide="' + esc(n.id) + '">Open IDE</button>' +
        '</div>';
    }

    function zoomGraph(factor) {
      const prev = graphZoom;
      graphZoom = Math.min(3.5, Math.max(0.28, graphZoom * factor));
      const ratio = graphZoom / prev;
      graphPanX = 600 - (600 - graphPanX) * ratio;
      graphPanY = 300 - (300 - graphPanY) * ratio;
      document.getElementById('zoom-label').textContent = Math.round(graphZoom * 100) + '%';
      drawKnowledgeSvg(true);
    }

    function highlightGraphSearch() {
      drawKnowledgeSvg(false);
    }

    function inspectFileFromAnywhere(filePath) {
      switchTab('explorer', document.getElementById('tab-btn-explorer'));
      selectFile(filePath);
    }

    function animateHotspotBars() {
      const fills = document.querySelectorAll('.bar-fill[data-pct]');
      if (!fills.length) return;
      fills.forEach(el => { el.style.width = '0%'; });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          fills.forEach(el => { el.style.width = el.getAttribute('data-pct') + '%'; });
        });
      });
    }

    function renderHotspots() {
      const chartEl = document.getElementById('hotspot-chart');
      const el = document.getElementById('hotspot-list');
      const spots = overview?.hotspots || [];
      const aiNotes = overview?.aiHotspotNotes || {};
      if (spots.length === 0) {
        chartEl.classList.add('hidden');
        el.innerHTML = '<div class="muted">No fragile hotspots detected yet.</div>';
        return;
      }
      const maxScore = Math.max(1, ...spots.map(s => s.fragileScore || 1));
      chartEl.classList.remove('hidden');
      chartEl.innerHTML =
        '<div class="section-title" style="margin-bottom:8px;">Top Risk Distribution</div>' +
        spots.slice(0, 8).map(h => {
          const pct = Math.max(6, Math.round((h.fragileScore / maxScore) * 100));
          return '<div class="bar-row" data-inspect-file="' + esc(h.path) + '">' +
            '<span class="mono" style="font-size:11.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="' + esc(h.path) + '">' + esc(h.path) + '</span>' +
            '<div class="bar-track"><div class="bar-fill" data-pct="' + pct + '" style="width:' + pct + '%;"></div></div>' +
            '<span class="pill pill-warn mono" style="justify-self:end;">Risk ' + h.fragileScore + '</span>' +
          '</div>';
        }).join('');

      el.innerHTML = spots.map(h => {
        const note = aiNotes[h.path];
        const coCount = Object.keys(h.coChangedWith || {}).length;
        return '<div class="subcard" style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">' +
          '<div style="cursor:pointer; min-width:0; flex:1;" data-inspect-file="' + esc(h.path) + '">' +
            '<div class="mono" style="font-size:12.5px; color:#f1f5f9; word-break:break-all;">' + esc(h.path) + '</div>' +
            '<div class="muted" style="font-size:11.5px; margin-top:2px;">' + h.bugFixes + ' bug fixes · ' + h.reverts + ' reverts · ' + h.commits + ' commits · ' + coCount + ' co-changed peers</div>' +
            (note ? '<div style="font-size:11.5px; color:#93c5fd; margin-top:5px;">' + esc(note) + '</div>' : '') +
          '</div>' +
          '<div style="display:flex; gap:6px; align-items:center;">' +
            '<span class="pill pill-warn mono">Risk ' + h.fragileScore + '</span>' +
            '<button class="btn btn-sm" data-inspect-file="' + esc(h.path) + '">Blast Radius</button>' +
            '<button class="btn btn-sm btn-action" data-open-ide="' + esc(h.path) + '">Open in IDE</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    function renderDecisions() {
      const el = document.getElementById('decisions-list');
      const q = (document.getElementById('dec-search')?.value || '').trim().toLowerCase();
      const rules = (overview?.rules || []).filter(r => !q || r.rule.toLowerCase().includes(q) || (r.paths || []).join(',').toLowerCase().includes(q));
      const decisions = (overview?.decisions || []).filter(d => !q || d.title.toLowerCase().includes(q) || d.rule.toLowerCase().includes(q) || d.context.toLowerCase().includes(q));

      const rulesHtml = rules.map(r =>
        '<div class="subcard" style="display:flex; justify-content:space-between; align-items:center; gap:10px;">' +
          '<div>' +
            '<span class="pill pill-warn mono">' + esc(r.severity) + '</span>' +
            (r.paths?.length ? ' <span class="pill mono">' + esc(r.paths.join(', ')) + '</span>' : '') +
            '<span style="margin-left:8px; color:#f1f5f9;">' + esc(r.rule) + '</span>' +
          '</div>' +
          '<button class="btn btn-sm btn-danger" data-delete-rule="' + esc(r.id) + '">Delete</button>' +
        '</div>'
      ).join('');

      const decHtml = decisions.map(d => {
        const isUnreviewed = d.status === 'ai-unreviewed';
        const statusBadge = isUnreviewed
          ? '<span class="pill pill-warn mono">AI Draft (Unreviewed)</span>'
          : '<span class="pill pill-ok mono">Reviewed</span>';
        return '<div class="subcard">' +
          '<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">' +
            '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><span style="font-weight:600; color:#ffffff;">' + esc(d.title) + '</span>' + statusBadge + '</div>' +
            '<div style="display:flex; gap:6px; flex-shrink:0;">' +
              (isUnreviewed ? '<button class="btn btn-sm btn-action" data-approve-dec="' + esc(d.id) + '">Approve</button>' : '') +
              '<button class="btn btn-sm" data-edit-dec="' + esc(d.id) + '">Edit</button>' +
              '<button class="btn btn-sm btn-danger" data-delete-dec="' + esc(d.id) + '">Delete</button>' +
            '</div>' +
          '</div>' +
          (d.paths?.length ? '<div style="margin-top:4px;"><span class="pill mono">' + esc(d.paths.join(', ')) + '</span></div>' : '') +
          '<div class="muted" style="font-size:12px; margin-top:5px;">Rule: ' + esc(d.rule) + '</div>' +
          '<div class="dim" style="font-size:11.5px; margin-top:3px;">' + esc(d.context) + '</div>' +
        '</div>';
      }).join('');

      el.innerHTML = (rulesHtml + decHtml) || '<div class="subcard dim">No matching rules or decisions found.</div>';
    }

    function startEditDecision(id) {
      const dec = (overview?.decisions || []).find(d => d.id === id);
      if (!dec) return;
      document.getElementById('dec-edit-id').value = dec.id;
      document.getElementById('dec-title').value = dec.title;
      document.getElementById('dec-rule').value = dec.rule;
      document.getElementById('dec-paths').value = (dec.paths || []).join(', ');
      document.getElementById('dec-context').value = dec.context;
      document.getElementById('dec-form-title').textContent = 'Edit Architectural Decision';
      document.getElementById('dec-submit-btn').textContent = 'Update Decision';
      document.getElementById('dec-cancel-btn').classList.remove('hidden');
    }

    function cancelEditDecision() {
      document.getElementById('dec-edit-id').value = '';
      document.getElementById('dec-title').value = '';
      document.getElementById('dec-rule').value = '';
      document.getElementById('dec-paths').value = '';
      document.getElementById('dec-context').value = '';
      document.getElementById('dec-form-title').textContent = 'Record Architectural Decision';
      document.getElementById('dec-submit-btn').textContent = 'Save Decision';
      document.getElementById('dec-cancel-btn').classList.add('hidden');
    }

    async function submitDecision(e) {
      e.preventDefault();
      const editId = document.getElementById('dec-edit-id').value;
      const title = document.getElementById('dec-title').value;
      const rule = document.getElementById('dec-rule').value;
      const context = document.getElementById('dec-context').value;
      const paths = document.getElementById('dec-paths').value.split(',').map(s => s.trim()).filter(Boolean);

      if (editId) {
        await apiMutate('/api/decisions/' + encodeURIComponent(editId), 'PUT', { title, rule, context, paths });
        cancelEditDecision();
        showToast('Decision updated', 'ok');
      } else {
        await apiMutate('/api/decisions', 'POST', { title, rule, context, paths });
        e.target.reset();
        showToast('Architectural decision saved', 'ok');
      }
      await loadOverview();
    }

    async function submitRule(e) {
      e.preventDefault();
      const severity = document.getElementById('rule-sev').value;
      const paths = document.getElementById('rule-paths').value.split(',').map(s => s.trim()).filter(Boolean);
      const rule = document.getElementById('rule-text').value;
      await apiMutate('/api/rules', 'POST', { severity, paths, rule });
      e.target.reset();
      showToast('Guardrail rule added', 'ok');
      await loadOverview();
    }

    async function triggerSync() {
      const st = document.getElementById('sync-status');
      const icon = document.getElementById('sync-icon');
      st.textContent = 'Syncing...';
      if (icon) {
        icon.style.transition = 'transform 600ms linear';
        icon.style.transform = 'rotate(360deg)';
      }
      await apiMutate('/api/sync', 'POST');
      graphData = null;
      await loadOverview();
      if (!document.getElementById('tab-graph').classList.contains('hidden')) {
        await ensureGraphLoaded(true);
      }
      if (icon) {
        icon.style.transition = 'none';
        icon.style.transform = 'rotate(0deg)';
      }
      st.textContent = 'Synced';
      showToast('Knowledge graph synchronized', 'ok');
    }

    document.addEventListener('click', async (e) => {
      const toggleCol = e.target.closest('[data-toggle-blast-col]');
      if (toggleCol) {
        e.stopPropagation();
        const col = toggleCol.getAttribute('data-toggle-blast-col');
        if (col && col in expandedBlastCols) {
          expandedBlastCols[col] = !expandedBlastCols[col];
          renderBlastGraphContainer();
        }
        return;
      }
      const symBtn = e.target.closest('[data-filter-symbol]');
      if (symBtn && activeFile) {
        e.stopPropagation();
        const sym = symBtn.getAttribute('data-filter-symbol');
        selectFile(activeFile, sym || null);
        return;
      }
      const approveDec = e.target.closest('[data-approve-dec]');
      if (approveDec) {
        e.stopPropagation();
        const id = approveDec.getAttribute('data-approve-dec');
        await apiMutate('/api/decisions/' + encodeURIComponent(id), 'PUT', { status: 'human-reviewed' });
        showToast('Decision approved', 'ok');
        await loadOverview();
        return;
      }
      const editDec = e.target.closest('[data-edit-dec]');
      if (editDec) {
        e.stopPropagation();
        startEditDecision(editDec.getAttribute('data-edit-dec'));
        return;
      }
      const delDec = e.target.closest('[data-delete-dec]');
      if (delDec) {
        e.stopPropagation();
        const id = delDec.getAttribute('data-delete-dec');
        await apiMutate('/api/decisions/' + encodeURIComponent(id), 'DELETE');
        showToast('Decision deleted', 'ok');
        await loadOverview();
        return;
      }
      const delRule = e.target.closest('[data-delete-rule]');
      if (delRule) {
        e.stopPropagation();
        const id = delRule.getAttribute('data-delete-rule');
        await apiMutate('/api/rules/' + encodeURIComponent(id), 'DELETE');
        showToast('Guardrail rule deleted', 'ok');
        await loadOverview();
        return;
      }
      const openBtn = e.target.closest('[data-open-ide]');
      if (openBtn) {
        e.stopPropagation();
        openInIde(openBtn.getAttribute('data-open-ide'));
        return;
      }
      const focusBtn = e.target.closest('[data-focus-graph]');
      if (focusBtn) {
        e.stopPropagation();
        focusFileInGraph(focusBtn.getAttribute('data-focus-graph'));
        return;
      }
      const inspectBtn = e.target.closest('[data-inspect-file]');
      if (inspectBtn) {
        e.stopPropagation();
        inspectFileFromAnywhere(inspectBtn.getAttribute('data-inspect-file'));
        return;
      }
      const selectEl = e.target.closest('[data-select-file]');
      if (selectEl) {
        selectFile(selectEl.getAttribute('data-select-file'));
        return;
      }
    });

    (function setupGraphEvents() {
      const svg = document.getElementById('knowledge-graph-svg');
      if (!svg) return;

      function clientToSvgDelta(dx, dy) {
        const rect = svg.getBoundingClientRect();
        return { x: dx * (1200 / Math.max(1, rect.width)), y: dy * (600 / Math.max(1, rect.height)) };
      }

      svg.addEventListener('mousedown', (e) => {
        const nodeEl = e.target.closest('[data-graph-node]');
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        if (nodeEl) {
          const id = nodeEl.getAttribute('data-graph-node');
          dragNode = graphLayoutNodeMap.get(id) || null;
          if (dragNode) {
            dragMode = 'node';
            dragOriginX = dragNode.x;
            dragOriginY = dragNode.y;
          }
        } else {
          dragMode = 'pan';
          dragOriginX = graphPanX;
          dragOriginY = graphPanY;
        }
      });

      window.addEventListener('mousemove', (e) => {
        if (!dragMode) return;
        const delta = clientToSvgDelta(e.clientX - dragStartX, e.clientY - dragStartY);
        if (dragMode === 'node' && dragNode) {
          dragNode.x = dragOriginX + delta.x / graphZoom;
          dragNode.y = dragOriginY + delta.y / graphZoom;
          drawKnowledgeSvg(false);
        } else if (dragMode === 'pan') {
          graphPanX = dragOriginX + delta.x;
          graphPanY = dragOriginY + delta.y;
          drawKnowledgeSvg(false);
        }
      });

      window.addEventListener('mouseup', (e) => {
        if (!dragMode) return;
        const moved = Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY);
        if (dragMode === 'node' && dragNode && moved < 5) {
          graphSelectedId = dragNode.id;
          drawKnowledgeSvg(false);
          updateGraphInspector();
        }
        dragMode = null;
        dragNode = null;
      });

      svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        zoomGraph(e.deltaY < 0 ? 1.12 : 0.89);
      }, { passive: false });
    })();

    (function connectLiveEvents() {
      if (typeof EventSource === 'undefined') return;
      try {
        const es = new EventSource('/api/events');
        es.addEventListener('graph-updated', () => {
          graphData = null;
          loadOverview();
          if (!document.getElementById('tab-graph').classList.contains('hidden')) {
            ensureGraphLoaded(true);
          }
          document.getElementById('live-label').textContent = 'Live Sync';
        });
      } catch (_) {}
    })();

    window.addEventListener('resize', () => positionTabSlider());
    requestAnimationFrame(() => positionTabSlider());
    loadEditors();
    loadOverview();
  </script>
</body>
</html>`;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function listenWithFallback(
  server: http.Server,
  preferredPort: number
): Promise<number> {
  const tryListen = (portToTry: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.removeListener('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : portToTry);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(portToTry, '127.0.0.1');
    });

  return (async () => {
    if (preferredPort === 0) {
      return tryListen(0);
    }
    for (let offset = 0; offset <= 10; offset++) {
      try {
        return await tryListen(preferredPort + offset);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EADDRINUSE') throw err;
      }
    }
    return tryListen(0);
  })();
}

function isAllowedHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host.trim());
}

function isAllowedOriginHeader(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin.trim());
}

export async function startUiServer(
  repoRoot: string,
  port = 4173,
  options: { watch?: boolean } = {}
): Promise<UiServerHandle> {
  const resolvedRoot = path.resolve(repoRoot);
  await getOrSyncGraph(resolvedRoot);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const html = renderDashboardHtml(csrfToken);
  const sseClients = new Set<http.ServerResponse>();

  const broadcastUpdate = (reason: string): void => {
    const payload = `event: graph-updated\ndata: ${JSON.stringify({ reason, at: Date.now() })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const watcher = options.watch
    ? watchWhyBase(resolvedRoot, (_g, changed) => broadcastUpdate(`watch:${changed}`))
    : null;

  const server = http.createServer(async (req, res) => {
    // Prevent DNS rebinding via strict localhost Host check
    if (!isAllowedHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden host header' });
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const isMutation = req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE';
    if (isMutation) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOriginHeader(origin)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin request' });
        return;
      }
      const reqToken = req.headers['x-whybase-token'];
      if (reqToken !== csrfToken) {
        sendJson(res, 403, { error: 'Missing or invalid X-WhyBase-Token' });
        return;
      }
    }

    try {
      if (req.method === 'GET' && reqUrl.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: {}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/overview') {
        const [graph, guardrails] = await Promise.all([
          getOrSyncGraph(resolvedRoot),
          getGuardrailsForPath(resolvedRoot),
        ]);
        let totalEdges = 0;
        const files = Object.entries(graph.files)
          .filter(([, entry]) => Boolean(entry.ast))
          .map(([filePath, entry]) => {
            totalEdges += (entry.ast?.resolvedDeps || []).length;
            return {
              path: filePath,
              fragileScore: entry.git?.fragileScore || 0,
              dependentCount: (graph.dependents[filePath] || []).length,
            };
          })
          .sort((a, b) => {
            const rankA = a.dependentCount * 2 + a.fragileScore;
            const rankB = b.dependentCount * 2 + b.fragileScore;
            if (rankB !== rankA) return rankB - rankA;
            return a.path.localeCompare(b.path);
          });
        sendJson(res, 200, {
          repoName: path.basename(resolvedRoot),
          reposScanned: graph.reposScanned || 1,
          totalFilesIndexed: graph.totalFilesIndexed,
          totalCommitsScanned: graph.totalCommitsScanned,
          totalEdges,
          files,
          hotspots: graph.hotspots,
          aiHotspotNotes: graph.aiHotspotNotes || {},
          rules: guardrails.rules,
          decisions: guardrails.decisions,
        });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/graph') {
        const graph = await getOrSyncGraph(resolvedRoot);
        const astFiles = new Set(
          Object.entries(graph.files)
            .filter(([, entry]) => Boolean(entry.ast))
            .map(([filePath]) => filePath)
        );
        const nodes = Array.from(astFiles).map((filePath) => {
          const entry = graph.files[filePath];
          const dir = path.posix.dirname(filePath);
          return {
            id: filePath,
            label: path.posix.basename(filePath),
            dir: dir === '.' ? 'root' : dir,
            language: entry.ast?.language || 'unknown',
            callers: (graph.dependents[filePath] || []).length,
            deps: (entry.ast?.resolvedDeps || []).length,
            fragileScore: entry.git?.fragileScore || 0,
            commits: entry.git?.commits || 0,
            bugFixes: entry.git?.bugFixes || 0,
          };
        });
        const edges: Array<{ from: string; to: string }> = [];
        for (const filePath of astFiles) {
          const deps = graph.files[filePath]?.ast?.resolvedDeps || [];
          for (const dep of deps) {
            if (astFiles.has(dep)) {
              edges.push({ from: filePath, to: dep });
            }
          }
        }
        sendJson(res, 200, {
          repoName: path.basename(resolvedRoot),
          totalNodes: nodes.length,
          totalEdges: edges.length,
          nodes,
          edges,
        });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/blast-radius') {
        const target = toPosixPath(reqUrl.searchParams.get('path') || '');
        const symbol = reqUrl.searchParams.get('symbol') || undefined;
        if (!target) {
          sendJson(res, 400, { error: 'Missing path query parameter' });
          return;
        }
        const [graph, guardrails] = await Promise.all([
          getOrSyncGraph(resolvedRoot),
          getGuardrailsForPath(resolvedRoot, target),
        ]);
        const entry = graph.files[target];
        const blast = computeBlastRadius(graph, target, 5, symbol);
        const coChangedWith = Object.entries(entry?.git?.coChangedWith || {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([p, count]) => ({ path: p, count }));

        sendJson(res, 200, {
          path: target,
          blast,
          git: entry?.git || null,
          ast: entry?.ast || null,
          aiSummary: graph.aiHotspotNotes?.[target] || null,
          coChangedWith,
          guardrails,
        });
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/decisions') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const rule = String(body.rule || '').trim();
        const context = String(body.context || '').trim();
        const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
        if (!title || !rule || !context) {
          sendJson(res, 400, { error: 'title, rule, and context are required' });
          return;
        }
        const saved = await recordDecision(resolvedRoot, {
          title,
          rule,
          context,
          paths,
          source: 'human',
          status: 'human-reviewed',
        });
        await refreshContextBriefIfCached(resolvedRoot);
        broadcastUpdate('decision-created');
        sendJson(res, 201, { saved: true, decision: saved });
        return;
      }

      if (req.method === 'PUT' && reqUrl.pathname.startsWith('/api/decisions/')) {
        const id = decodeURIComponent(reqUrl.pathname.slice('/api/decisions/'.length));
        const body = await readJsonBody(req);
        const status =
          body.status === 'human-reviewed' || body.status === 'ai-unreviewed'
            ? body.status
            : undefined;
        const updated = await updateDecision(resolvedRoot, id, {
          title: body.title !== undefined ? String(body.title) : undefined,
          rule: body.rule !== undefined ? String(body.rule) : undefined,
          context: body.context !== undefined ? String(body.context) : undefined,
          paths: Array.isArray(body.paths) ? body.paths.map(String) : undefined,
          status,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'Decision not found' });
          return;
        }
        await refreshContextBriefIfCached(resolvedRoot);
        broadcastUpdate('decision-updated');
        sendJson(res, 200, { updated: true, decision: updated });
        return;
      }

      if (req.method === 'DELETE' && reqUrl.pathname.startsWith('/api/decisions/')) {
        const id = decodeURIComponent(reqUrl.pathname.slice('/api/decisions/'.length));
        const deleted = await deleteDecision(resolvedRoot, id);
        if (!deleted) {
          sendJson(res, 404, { error: 'Decision not found' });
          return;
        }
        await refreshContextBriefIfCached(resolvedRoot);
        broadcastUpdate('decision-deleted');
        sendJson(res, 200, { deleted: true });
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/rules') {
        const body = await readJsonBody(req);
        const rule = String(body.rule || '').trim();
        const severity = body.severity === 'warn' ? 'warn' : 'must';
        const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
        if (!rule) {
          sendJson(res, 400, { error: 'rule is required' });
          return;
        }
        const saved = await addRule(resolvedRoot, { rule, severity, paths });
        await refreshContextBriefIfCached(resolvedRoot);
        broadcastUpdate('rule-created');
        sendJson(res, 201, { saved: true, rule: saved });
        return;
      }

      if (req.method === 'DELETE' && reqUrl.pathname.startsWith('/api/rules/')) {
        const id = decodeURIComponent(reqUrl.pathname.slice('/api/rules/'.length));
        const deleted = await deleteRule(resolvedRoot, id);
        if (!deleted) {
          sendJson(res, 404, { error: 'Rule not found' });
          return;
        }
        await refreshContextBriefIfCached(resolvedRoot);
        broadcastUpdate('rule-deleted');
        sendJson(res, 200, { deleted: true });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/editors') {
        const editors = await detectEditorsStatus(resolvedRoot);
        sendJson(res, 200, { editors });
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/open') {
        const body = await readJsonBody(req);
        const relPath = toPosixPath(String(body.path || ''));
        const editor = String(body.editor || 'auto') as EditorId;
        const result = await openFileInRunningEditor(resolvedRoot, relPath, editor);
        sendJson(res, result.statusCode, result);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/sync') {
        const graph = await syncWhyBase(resolvedRoot);
        broadcastUpdate('manual-sync');
        sendJson(res, 200, { synced: true, totalFilesIndexed: graph.totalFilesIndexed });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    }
  });

  const actualPort = await listenWithFallback(server, port);
  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    csrfToken,
    close: () =>
      new Promise<void>((resolve, reject) => {
        watcher?.close();
        for (const client of sseClients) {
          try {
            client.end();
          } catch {
            // ignore
          }
        }
        sseClients.clear();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
