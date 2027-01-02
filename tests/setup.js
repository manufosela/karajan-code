/**
 * Global Vitest setup. Applied to every test file via vitest.config.js
 * `setupFiles`.
 *
 * Three effects:
 *
 * 1) Preload API-key env vars so the token checks in the extended preflight
 *    don't fail for providers that orchestrator tests happen to reference
 *    (claude, codex, gemini…) without caring about real credentials.
 *    Individual tests that want to assert missing-key behavior can
 *    `delete process.env.XXX` in their own setup.
 *
 * 2) Default the extended preflight to OFF under Vitest. Orchestrator tests
 *    don't mock the new IO surfaces (port-check, fs.stat, spawn, openskills
 *    CLI) so running extended preflight against a real machine causes flaky
 *    failures. Tests that explicitly exercise the extended preflight set
 *    `config.preflight.extended: true` or override the global.
 *
 * 3) Point npm at an unreachable loopback registry (`http://127.0.0.1:9`)
 *    with zero fetch retries (`npm_config_fetch_retries=0`) after stripping
 *    inherited case-insensitive registry/retry/proxy variants and bypassing
 *    proxies for `127.0.0.1`, so tests never contact registry.npmjs.org or
 *    hang on retries. A test that starts its own local registry still wins
 *    by overriding `npm_config_registry` in the child env or via `--registry`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// HU-6285: give every Vitest worker an isolated HOME / USERPROFILE inside
// os.tmpdir() BEFORE importing anything from src/, so no test or module-level
// initializer can read or write the developer's real ~/.claude.json or
// ~/.codex/config.toml. Tools that legitimately need the real npm cache keep
// npm_config_cache pointing at the real ~/.npm; ~/.gitconfig is never brought in.
const realHome = (process.env.KJ_TEST_REAL_HOME ??= os.homedir());
process.env.npm_config_cache ??= path.join(realHome, ".npm");

// HU-6434: strip inherited npm registry/retry/proxy variants case-insensitively
// and force an unreachable loopback registry with 0 retries, without offline mode.
const NPM_STRIP_KEYS = new Set([
  "npm_config_registry",
  "npm_config_fetch_retries",
  "npm_config_proxy",
  "npm_config_http_proxy",
  "npm_config_https_proxy",
  "npm_config_noproxy",
]);
for (const key of Object.keys(process.env)) {
  if (NPM_STRIP_KEYS.has(key.toLowerCase())) delete process.env[key];
}
process.env.npm_config_registry = "http://127.0.0.1:9";
process.env.npm_config_fetch_retries = "0";
const withLoopbackNoProxy = (val) => {
  const parts = String(val ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.includes("127.0.0.1")) parts.push("127.0.0.1");
  return parts.join(",");
};
process.env.NO_PROXY = withLoopbackNoProxy(process.env.NO_PROXY);
process.env.no_proxy = withLoopbackNoProxy(process.env.no_proxy);
process.env.npm_config_noproxy = "127.0.0.1";
// tests/global-setup.js already moves TMPDIR/TMP/TEMP to karajan-vitest-run-* and removes it whole on teardown.
const workerHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-worker-home-"));
process.env.HOME = workerHome;
process.env.USERPROFILE = workerHome;
delete process.env.CODEX_HOME;
delete process.env.CLAUDE_CONFIG_DIR;

const { getKarajanHome } = await import("../src/utils/paths.js");
const { pinGitDiffFormat } = await import("../src/utils/git-diff-format.js");

// HU-4316: harden's contract-commit review never calls a real reviewer under test.
process.env.KJ_NO_CONTRACT_REVIEW ??= "1";
process.env.ANTHROPIC_API_KEY ??= "sk-test-anthropic";
process.env.OPENAI_API_KEY ??= "sk-test-openai";
process.env.GEMINI_API_KEY ??= "sk-test-gemini";
process.env.GOOGLE_API_KEY ??= "sk-test-google";
process.env.OPENCODE_API_KEY ??= "sk-test-opencode";

// loadConfig refuses local config without a global counterpart (KJC-TSK-0395).
// Under Vitest, KARAJAN_HOME is auto-isolated to a tmp dir per worker but the
// cwd is still the karajan-code repo, which ships a real `.karajan/kj.config.yml`.
// Pre-seed an empty global config so loadConfig is happy in tests that exercise
// it (i18n.test.js, board.test.js, sea-build.test.js).
//
// HU-2598: a shell that exports KARAJAN_HOME or KJ_HOME outranks the per-worker vitest
// home (packages/core/src/paths.js) and points tests at the real ~/.karajan.
delete process.env.KARAJAN_HOME;
delete process.env.KJ_HOME;
const _home = getKarajanHome();
fs.mkdirSync(_home, { recursive: true });
const _globalCfg = path.join(_home, "kj.config.yml");
if (!fs.existsSync(_globalCfg)) {
  fs.writeFileSync(_globalCfg, "");
}

globalThis.__KJ_DEFAULT_PREFLIGHT_EXTENDED = false;

// Default skills mode to "regex" under Vitest so orchestrator tests that do
// not mock the semantic detector don't spawn classifier agents and skew
// agent-invocation assertions. Tests that exercise the semantic path set
// `flags.skillsMode = "auto"` or `config.skills.mode = "semantic"` explicitly.
globalThis.__KJ_DEFAULT_SKILLS_MODE = "regex";

// Default the Brain decisor OFF under Vitest. Many orchestrator tests assert
// exact pipeline flag state after triage; the Brain routing may legitimately
// override those flags per its decision logic. Tests that exercise Brain
// routing opt in via `config.brain.decisor.enabled = true` explicitly.
globalThis.__KJ_DEFAULT_BRAIN_DECISOR = false;

// Default the addyosmani/agent-skills catalog OFF under Vitest. Many
// orchestrator tests assert exact event/command sequences; the catalog step
// would add a git probe + skills:addyosmani-ready event that they don't
// expect. Tests that exercise the catalog opt in via
// `config.skills.addyosmani.enabled = true` explicitly (or rely on the direct
// unit tests in tests/skills/addyosmani-*.test.js which mock git themselves).
globalThis.__KJ_DEFAULT_ADDYOSMANI_ENABLED = false;

// Disable the Sonar stage under Vitest. Sonar is intrinsic to Karajan in
// production for code tasks (sw/refactor/add-tests) and the production
// preflight auto-starts the Docker container. Forcing every test that touches
// the flow runner to bring up SonarQube would be both slow (20-40 s warmup)
// and brittle (requires Docker on the runner). Tests that specifically
// exercise the sonar stage opt in by setting __KJ_DISABLE_SONAR_STAGE = false
// in their own setup, or mock runSonarStage directly.
globalThis.__KJ_DISABLE_SONAR_STAGE = true;

// KJC-BUG-0298: the suite-green gate runs the project's real test command every
// iteration under TDD. Under Vitest that command is THIS repo's own suite, run
// from inside a test (minutes, and a timeout). Off by default here; the gate has
// its own unit tests (tests/orchestrator/suite-green-stage.test.js).
globalThis.__KJ_DISABLE_SUITE_GREEN_STAGE = true;

// KJC-BUG-0252: on a Claude host without the Sentinel harness the preflight
// stops the run. The suite is not a Claude host, however it was launched; the
// tests that need one set CLAUDECODE themselves.
delete process.env.CLAUDECODE;
delete process.env.CLAUDE_CODE;
// KJC-TSK-1208 (ADR 0030): a guard run from the package takes the project from this
// variable; the suite's guards must find their temp project by their working directory.
delete process.env.CLAUDE_PROJECT_DIR;

// KJC-BUG-0234: every git the suite launches inherits this, so a commit in a
// temp repo never leaves a background gc or maintenance writing into
// .git/objects while the teardown removes the directory (ENOTEMPTY).
process.env.GIT_CONFIG_COUNT = "2";
process.env.GIT_CONFIG_KEY_0 = "gc.auto";
process.env.GIT_CONFIG_VALUE_0 = "0";
process.env.GIT_CONFIG_KEY_1 = "maintenance.auto";
process.env.GIT_CONFIG_VALUE_1 = "false";
// KJC-BUG-0408 (#2560): appended after the two above, so a developer's diff.mnemonicPrefix
// cannot turn the suite red.
pinGitDiffFormat();
