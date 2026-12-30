/**
 * Karajan's default configuration — the baseline every user's config is
 * merged on top of.
 *
 * This is **pure data**. It was extracted from `src/config.js` in TSK-0332
 * (Oleada 2 of the v2.7.4 audit refactor) so that consumers that only
 * need the shape (schema tests, display, docs) don't drag the loader's
 * fs/yaml imports.
 *
 * Source of truth is here; `src/config.js` re-exports `DEFAULTS` for
 * back-compat.
 */

const DEFAULTS = {
  coder: "claude",
  reviewer: "codex",
  roles: {
    planner: { provider: null, model: null },
    coder: { provider: null, model: null },
    reviewer: { provider: null, model: null },
    refactorer: { provider: null, model: null },
    solomon: { provider: null, model: null },
    researcher: { provider: null, model: null },
    tester: { provider: null, model: null },
    security: { provider: null, model: null },
    impeccable: { provider: null, model: null },
    triage: { provider: null, model: null },
    discover: { provider: null, model: null },
    architect: { provider: null, model: null },
    hu_reviewer: { provider: null, model: null },
    translator: { provider: null, model: null },
    start: { provider: null, model: null } // on claude, StartDecidorRole takes the newest haiku
  },
  pipeline: {
    planner: { enabled: false },
    refactorer: { enabled: false },
    solomon: { enabled: true },
    researcher: { enabled: false },
    tester: { enabled: true },
    security: { enabled: true },
    impeccable: { enabled: false },
    perf: { enabled: false },
    triage: { enabled: true },
    discover: { enabled: false },
    architect: { enabled: false },
    hu_reviewer: { enabled: false },
    brain: { enabled: true },
    auto_simplify: true
  },
  brain: {
    enabled: true,
    provider: "claude",
    bypass_solomon_on_correctness: true,
    max_consecutive_verification_failures: 2
  },
  review_mode: "standard",
  max_iterations: 5,
  hu_max_iterations: 3,
  // Hard per-run spend ceiling, ON by default (KJC-TSK-0621): a stuck or
  // runaway run must never drain a subscription quota unattended. Explicit
  // null in the user's config opts out (no cap).
  max_budget_usd: 5,
  // ENV-D1 (KJC-TSK-0642): where work items live. The HU Board ships with
  // kj; "planning-game" routes the v4 playbook to the user's PG MCP;
  // "external" (KJC-TSK-0684) points card-first at the project's own board
  // (Linear, Trello, Jira, GitHub Issues…) named in board.name — worked
  // through the host agent's MCP/tools, never mirrored by kj. There is NO
  // "none": Karajan does not run without a board.
  state_backend: "hu-board",
  // verify_cmd (KJC-TSK-0732): user adapter that checks a card ref against
  // the real tracker — prints {exists, live, status} JSON; {ref} substituted.
  // unverifiable (KJC-TSK-0878): que hacer cuando el adaptador no puede
  // responder (sin red, sin credenciales, JSON invalido). "warn" degrada a
  // branch-ref diciendolo; "block" se niega a aprobar lo que no ha comprobado.
  board: { name: null, verify_cmd: null, unverifiable: "warn" },
  // Method gates (KJC-PCS-0068): rules climb from playbook text to
  // deterministic enforcement. card_first: "auto" = block with hu-board
  // (fully verifiable), warn with planning-game/external (presence only);
  // explicit "warn" | "block" override. Release branches are exempt.
  method_gates: {
    card_first: "auto",
    card_first_exempt_branches: ["chore/release-"],
    // HU-3812: branch prefixes whose pure version + changelog bump commits without a verdict.
    review_exempt_branches: [],
    // MG-B: source changes without a test change — "warn" | "block".
    tests_with_code: "warn",
    // MG-C + KJC-BUG-0326: ~pr_size_warn added lines is the ideal; up to
    // pr_size_max is allowed without asking; above it, partition (warn, or
    // block with pr_size: "block"). A policy net_lines_added max wins over pr_size_max.
    pr_size_warn: 150,
    pr_size_max: 200,
    // HU-5525: tests have their own, larger budget (a huge test diff can still hide a weakened test).
    pr_test_size_max: 400,
    // HU-5750 (ADR 0083): the PR's own ceiling (kj pr-size, third-party PR checks), weighed by language.
    pr_size_ceiling: 2000,
    pr_test_size_ceiling: 4000,
    // CLM-B (claims-with-evidence ADR): the Stop gate crosses the hard data of
    // the turn's final message against that turn's tool outputs. "off" (adoption
    // is explicit) | "warn" (report only) | "block" (a datum DENIED by its own
    // source refuses to end the turn; unbacked data is still only reported).
    claims: "off",
    // KJC-TSK-1651 (ADR 0059): the Stop gate holds the turn while the session's cards wait and the
    // final message names no stop kj can check. "block" (default) | "warn" (report only) | "off".
    continuation: "block",
    // KJC-TSK-0717 (SPD-A): the module mutation score a REWORK needs (0.8 = 80 %).
    rework_mutation_min: 0.8,
    // KJC-TSK-1056: a dependency published under supply_chain.cooldown_hours
    // ago: "warn" (said in kj review) | "block" (stops the review; a human
    // grant on method.dep_cooldown lifts it). Unverifiable ones never block.
    dep_cooldown: "warn"
  },
  // KJC-TSK-0719 (SPD-C): kj check says the audit is due after this many
  // distinct cards or work commits since the last scored audit.
  audit_cycle: { every_cards: 10, every_commits: 60 },
  review_rules: "./.karajan/review-rules.md",
  coder_rules: "./.karajan/coder-rules.md",
  base_branch: "main",
  harden: { personal: false, strict_status_checks: true },
  coder_options: { model: null, auto_approve: true, fallback_coder: null },
  // KJC-BUG-0217: los flags con los que kj invoca el CLI de cada provider son
  // los que su version acepta, y eso cambia con el CLI. Aqui se declaran por
  // agente cuando los de serie no valen: { kimi: { task_args: [] } } deja el
  // prompt solo, sin auto-aprobado, para una version que rechaza la combinacion.
  agents: {},
  reviewer_options: {
    output_format: "json",
    require_schema: true,
    model: null,
    deterministic: true,
    retries: 1,
    fallback_reviewer: null
  },
  development: {
    methodology: "tdd",
    require_test_changes: true,
    // KJC-TSK-0398: opt-in red-then-green gate. When true, the pipeline
    // stashes source files and re-runs the test suite to confirm the new
    // tests actually fail without the implementation. Off by default to
    // preserve current iteration latency.
    require_red_then_green: false,
    // KJC-BUG-0298: with TDD the project's test suite runs every iteration and a
    // red suite goes back to the coder, never to the reviewer.
    require_green_suite: true,
    test_file_patterns: ["/tests/", "/__tests__/", ".test.", ".spec."],
    source_file_extensions: [".js", ".jsx", ".ts", ".tsx", ".py", ".go", ".java", ".rb", ".php", ".cs"]
  },
  sonarqube: {
    enabled: true,
    // KJC-BUG-0368 (#2216): sonar-scanner runs this many reviews at once per machine.
    max_parallel_scans: 2,
    host: "http://localhost:9000",
    external: false,
    container_name: "karajan-sonarqube",
    network: "karajan_sonar_net",
    volumes: {
      data: "karajan_sonar_data",
      logs: "karajan_sonar_logs",
      extensions: "karajan_sonar_extensions"
    },
    timeouts: {
      healthcheck_seconds: 5,
      compose_up_ms: 300000,
      compose_control_ms: 120000,
      logs_ms: 30000,
      scanner_ms: 900000,
      analysis_ms: 600000
    },
    token: null,
    project_key: null,
    admin_user: null,
    admin_password: null,
    coverage: {
      enabled: false,
      command: null,
      timeout_ms: 300000,
      block_on_failure: true,
      lcov_report_path: null,
      // Comma-separated jacoco XML reports (Kotlin/Java) -> sonar.coverage.jacoco.xmlReportPaths.
      // May be set together with lcov_report_path. Like it, it applies only when kj builds
      // the scanner options: a repo with its own sonar-project.properties owns this.
      jacoco_xml_report_paths: null
    },
    quality_gate: true,
    enforcement_profile: "pragmatic",
    gate_block_on: [
      "new_reliability_rating=E",
      "new_security_rating=E",
      "new_maintainability_rating=E",
      "new_coverage<80",
      "new_duplicated_lines_density>5"
    ],
    fail_on: ["BLOCKER", "CRITICAL"],
    ignore_on: ["INFO"],
    max_scan_retries: 3,
    scanner: {
      sources: "src,public,lib",
      exclusions: "**/node_modules/**,**/fake-apps/**,**/scripts/**,**/playground/**,**/dist/**,**/build/**,**/*.min.js",
      test_inclusions: "**/*.test.js,**/*.spec.js,**/tests/**,**/__tests__/**",
      coverage_exclusions: "**/tests/**,**/__tests__/**,**/*.test.js,**/*.spec.js",
      disabled_rules: ["javascript:S1116", "javascript:S3776"]
    }
  },
  sonarcloud: {
    enabled: false,
    organization: null,
    token: null,
    project_key: null,
    host: "https://sonarcloud.io",
    scanner: {
      sources: "src,public,lib",
      exclusions: "**/node_modules/**,**/dist/**,**/build/**,**/*.min.js",
      test_inclusions: "**/*.test.js,**/*.spec.js,**/tests/**,**/__tests__/**"
    }
  },
  // KJC-TSK-0884 (ADR 0011): on by default, like Sonar; a declared false opts out.
  hu_board: {
    enabled: true,
    port: 4000,
    auto_start: true
  },
  language: "en",
  hu_language: "en",
  policies: {},
  serena: { enabled: false },
  planning_game: { enabled: false, project_id: null, codeveloper: null },
  skills: {
    mode: "auto",
    // KJC-TSK-1188 (ADR 0021, step 15): the budget of a role's block when atril resolves it.
    max_per_role: 3,
    sources: ["addyosmani", "openskills", "local"],
    addyosmani: {
      enabled: true,
      refreshDays: 7,
      repoUrl: "https://github.com/addyosmani/agent-skills.git"
    }
  },
  ci: { enabled: false, review_event: "kj-review", comment_event: "kj-comment", comment_prefix: true },
  // KJC-BUG-0299: pr_size_limit = lines added (CI budget count) over which the pipeline commits nothing.
  git: { pr_size_limit: 200, auto_commit: false, auto_push: false, auto_pr: false, auto_rebase: true, branch_prefix: "feat/" },
  output: { report_dir: "./.reviews", log_level: "info", quiet: true },
  budget: {
    warn_threshold_pct: 80,
    currency: "usd",
    exchange_rate_eur: 0.92
  },
  model_selection: {
    enabled: true,
    tiers: {},
    role_overrides: {}
  },
  session: {
    // Opt-in per-iteration supervision (KJC-TSK-0628): pause after each
    // iteration with a report and ask continue / stop / instructions.
    iteration_gate: false,
    // Concurrent HU lanes per plan run (KJC-TSK-0626). 1 = sequential.
    // Raising it multiplies token burn rate — the plan budget scales with it.
    max_parallel_hus: 1,
    // Command run inside each fresh lane worktree before the coder starts
    // (KJC-TSK-0630). null = auto-detect: `npm ci` when package-lock.json
    // exists, nothing otherwise. Submodules are always initialized first.
    worktree_setup: null,
    max_iteration_minutes: 30,
    max_total_minutes: 120,
    max_planner_minutes: 60,
    checkpoint_interval_minutes: 5,
    max_agent_silence_minutes: 20,
    fail_fast_repeats: 2,
    repeat_detection_threshold: 2,
    max_sonar_retries: 3,
    max_reviewer_retries: 3,
    max_tester_retries: 1,
    max_security_retries: 1,
    max_auto_resumes: 2,
    expiry_days: 30
  },
  failFast: {
    repeatThreshold: 2
  },
  webperf: {
    enabled: true,
    devtools_mcp: false,
    thresholds: { lcp: 2500, cls: 0.1, inp: 200 }
  },
  rag: {
    // KJC-TSK-0455 — Auto-refresh the local RAG index. `onRun` runs a
    // delta re-index before every `kj run`; `onCommit` is consulted by
    // `kj rag install-hooks` to decide whether to install the post-merge
    // hook. Both default ON; flip to false to opt out without uninstalling.
    // maxFiles (KJC-BUG-0304): past this drift the pre-query refresh answers from the index as it is.
    // rebuildStale (HU-3363): a large index at an old embed schema is rebuilt once in the background, from the main checkout.
    autoUpdate: { onCommit: true, onRun: true, maxFiles: 25, rebuildStale: true },
    // KJC-TSK-0682 — sensitivity of the indexed code. Cloud embedders
    // (openai/voyage/cohere/mistral) require an explicit "public"; the
    // safe default blocks them (local ollama/onnx always allowed).
    sensitivity: "internal"
  },
  // KJC-TSK-1183 — a document over this size (task file, ADR) reaches the roles as its headings
  // index; they fetch a section whole with `kj doc section` when the task needs it.
  docs: { indexFirstBytes: 12000 },
  // Opt-in. Set by the `kj init` wizard (explicit consent prompt in the OS
  // locale). When the key is absent or false, no events are sent. See
  // src/utils/telemetry.js and the Privacy & Telemetry section of README.md.
  telemetry: false,
  guards: {
    output: {
      enabled: true,
      patterns: [],
      protected_files: [],
      // KJC-BUG-0215: cauce declarado para el falso positivo de las reglas que
      // acusan por el NOMBRE del identificador. Entradas `NAME` (todo el repo)
      // o `path/to/file:NAME` (solo ese fichero, que es lo preferible).
      non_secret_assignments: [],
      on_violation: "block"
    },
    perf: {
      enabled: true,
      patterns: [],
      block_on_warning: false,
      frontend_extensions: []
    },
    intent: {
      enabled: false,
      patterns: [],
      confidence_threshold: 0.85
    }
  }
};
export { DEFAULTS };

