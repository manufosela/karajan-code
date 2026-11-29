/**
 * Tests-with-code gate (KJC-TSK-0687, MG-B of épica KJC-PCS-0068). The
 * verifiable half of TDD is deterministic: a staged diff that touches
 * source files without touching a single test warns — or blocks, via
 * `method_gates.tests_with_code`. Test-FIRST remains the reviewer's
 * judgment; test-PRESENT belongs to the gate. Patterns come from the
 * project's own `development.*` config (same ones headless enforces).
 * No escape (ADR 0015): deletions and comment-only cleanups already pass.
 */

import { isGenerated } from "./loc-budget.js";

// HU-4073: Kotlin (src/test, KMP commonTest, androidTest) and Swift (*Tests.swift, SwiftPM Tests/).
const DEFAULT_TEST_PATTERNS = ["/tests/", "/__tests__/", ".test.", ".spec.", "/src/test/", "/src/commonTest/", "/src/androidTest/", "Tests.swift", "/Tests/"];
const DEFAULT_SOURCE_EXTS = [".js", ".jsx", ".ts", ".tsx", ".py", ".go", ".java", ".rb", ".php", ".cs", ".kt", ".kts", ".swift"];
// A Gradle build/settings script is configuration, not code under test.
const GRADLE_SCRIPT = /(^|\/)(build|settings)\.gradle\.kts$/;

// HU-5112: a helper under these directories is test code even without a .test/.spec suffix.
const TEST_DIRS = /(^|\/)(test|tests|__tests__|e2e)\//;

/**
 * The staged files that are SOURCE by the project's own definition: source
 * extension and not a test. Shared by every gate that must tell "code" from
 * "docs" (tests-with-code, the sonar coverage proof of KJC-TSK-0838).
 */
export function sourceFilesOf(config = {}, files = [], generated = new Set()) {
  const patterns = config.development?.test_file_patterns || DEFAULT_TEST_PATTERNS;
  const exts = config.development?.source_file_extensions || DEFAULT_SOURCE_EXTS;
  // Staged paths are repo-relative (no leading slash) — normalize so the
  // "/tests/" style patterns also match the top-level tests directory.
  const isTest = (f) => patterns.some((p) => `/${f}`.includes(p)) || TEST_DIRS.test(f);
  // KJC-BUG-0377: build output (a rebuilt docs site's _astro/*.js) is nobody's code.
  return {
    sources: files.filter((f) => !isTest(f) && !isGenerated(f) && !generated.has(f) && !GRADLE_SCRIPT.test(f) && exts.some((e) => f.endsWith(e))),
    hasTests: files.some(isTest),
  };
}

export function checkTestsWithCode({ config = {}, stagedFiles = [], numstat = null, generated }) {
  const { sources, hasTests } = sourceFilesOf(config, stagedFiles, generated);

  if (sources.length === 0 || hasTests) return { ok: true, mode: "pass" };
  // KJC-TSK-0795 AC1 (epic KJC-PCS-0082): deleting code adds no behavior to
  // test. When the caller hands the numbers and EVERY touched source only
  // removed lines, the gate stands down — demanding a test here is the false
  // positive that teaches people to skip the gate (measured in GREBLA's two
  // cleanup PRs). Callers that only know names keep the old behavior.
  if (Array.isArray(numstat)) {
    const bySource = numstat.filter((n) => sources.includes(n.file));
    // KJC-BUG-0235: a cleanup also corrects the comments the deletion left
    // lying; lines the caller PROVED to be comments carry no behavior either.
    const cleanup = (n) => (n.added || 0) === 0 || n.commentOnly === true;
    if (bySource.length === sources.length && bySource.every(cleanup)) {
      return { ok: true, mode: "delete-only", sources, reason: "every touched source only removes lines or corrects comments — deleting is not new behavior" };
    }
  }

  const policy = config.method_gates?.tests_with_code || "warn";
  const reason = `source changes without any test change (${sources.slice(0, 5).join(", ")}${sources.length > 5 ? "…" : ""}) — the failing test comes first: add one`;
  return policy === "block"
    ? { ok: false, mode: "block", sources, reason }
    : { ok: true, mode: "warn", sources, reason };
}
