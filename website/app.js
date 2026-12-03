const MCP_EXAMPLES = {
  get_blast_radius: `{
  "target": "src/core/decisions.ts",
  "directDependents": [
    "src/cli/index.ts",
    "src/cli/pr-check.ts",
    "src/cli/rules-sync.ts",
    "src/core/store.ts",
    "src/mcp/resources.ts",
    "src/mcp/tools.ts",
    "src/ui/server.ts",
    "test/git-decisions.test.ts",
    "test/phase2.test.ts",
    "test/phase4-upgrades.test.ts"
  ],
  "symbolCallers": [
    { "symbol": "getGuardrailsForPath", "callersCount": 8 },
    { "symbol": "recordDecision", "callersCount": 6 }
  ],
  "relatedTests": [
    "test/git-decisions.test.ts",
    "test/phase2.test.ts",
    "test/phase4-upgrades.test.ts"
  ],
  "totalImpacted": 15
}`,
  why_this_exists: `{
  "path": "src/billing/webhook-lock.ts",
  "symbol": "acquireIdempotencyLock",
  "aiHotspotSummary": "Edited 6 times for concurrent Stripe webhook duplicate deliveries.",
  "gitHistory": {
    "commits": 9,
    "bugFixes": 3,
    "reverts": 1,
    "fragileScore": 14.5,
    "topCoChangedFiles": [
      { "path": "src/routes/webhooks.ts", "coChanges": 5 }
    ]
  },
  "applicableDecisions": [
    {
      "id": "001-payment-idempotency-lock",
      "title": "Keep 4500ms webhook lock",
      "rule": "Never remove LOCK_MS without distributed Redis lock."
    }
  ]
}`,
  get_fragile_zones: `{
  "hotspots": [
    {
      "path": "src/auth/session-guard.ts",
      "fragileScore": 15.5,
      "bugFixes": 4,
      "reverts": 1,
      "commits": 11,
      "topCoChangedFiles": [
        { "path": "src/middleware.ts", "coChanges": 6 }
      ],
      "recentFixSubjects": [
        "fix: prevent refresh token race across concurrent tabs",
        "revert: remove stateless cookie shortcut"
      ]
    }
  ]
}`,
  get_architecture_map: `{
  "totalFilesIndexed": 1518,
  "totalCommitsScanned": 1037,
  "detectedRoutes": [
    "src/routes/auth.ts: POST /api/auth/login",
    "src/routes/billing.ts: POST /api/webhooks/stripe"
  ],
  "modules": [
    {
      "path": "src/core/decisions.ts",
      "language": "typescript",
      "exports": ["loadRules", "loadDecisions", "recordDecision", "getGuardrailsForPath"],
      "dependencies": ["src/core/git-analyzer.ts", "src/core/types.ts"],
      "dependentCount": 9
    }
  ]
}`,
  get_guardrails: `{
  "rules": [
    {
      "id": "preserve-defensive-guards",
      "severity": "must",
      "paths": ["**"],
      "rule": "Before removing null checks, retries, locks, or delays, verify why they exist with WhyBase."
    }
  ],
  "decisions": [
    {
      "id": "001-payment-lock",
      "title": "Payment webhook idempotency lock",
      "rule": "Always acquire Redis/DB lock before charging."
    }
  ]
}`,
  record_decision: `{
  "saved": true,
  "reviewNote": "Saved with status \\"ai-unreviewed\\". A human can approve it in whybase ui or via git review.",
  "decision": {
    "id": "002-keep-retry-backoff",
    "title": "Keep exponential retry backoff",
    "rule": "Do not lower upstream timeout below 8000ms.",
    "paths": ["src/integrations/**"],
    "source": "ai-mcp",
    "status": "ai-unreviewed",
    "filePath": ".ai-context/decisions/002-keep-retry-backoff.md"
  }
}`
};

function copyText(text, btn) {
  navigator.clipboard?.writeText(text).then(() => {
    if (!btn) return;
    const prev = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = prev; }, 1600);
  });
}

document.addEventListener('click', (e) => {
  const copyTrigger = e.target.closest('[data-copy]');
  if (copyTrigger) {
    copyText(copyTrigger.getAttribute('data-copy'), copyTrigger);
    return;
  }

  const winTab = e.target.closest('[data-win-tab]');
  if (winTab) {
    const target = winTab.getAttribute('data-win-tab');
    document.querySelectorAll('[data-win-tab]').forEach((b) => b.classList.remove('active'));
    winTab.classList.add('active');
    document.querySelectorAll('[data-win-panel]').forEach((p) => {
      p.classList.toggle('hidden', p.getAttribute('data-win-panel') !== target);
    });
    return;
  }

  const mcpBtn = e.target.closest('[data-mcp-tool]');
  if (mcpBtn) {
    const key = mcpBtn.getAttribute('data-mcp-tool');
    document.querySelectorAll('[data-mcp-tool]').forEach((b) => b.classList.remove('active'));
    mcpBtn.classList.add('active');
    const out = document.getElementById('mcp-json-output');
    const lbl = document.getElementById('mcp-json-label');
    if (out && MCP_EXAMPLES[key]) out.textContent = MCP_EXAMPLES[key];
    if (lbl) lbl.textContent = key + '() response';
  }
});
