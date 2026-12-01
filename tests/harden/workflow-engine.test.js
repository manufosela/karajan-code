import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import yaml from "js-yaml";
import * as prettier from "prettier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pythonInputs } from "../../src/harden/quality-inputs.js";
import { installWorkflows } from "../../src/harden/workflow-engine.js";

let dir;
const wfPath = join(".github", "workflows", "kj-no-ai-attribution.yml");
const read = (rel) => readFileSync(join(dir, rel), "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-wf-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("installWorkflows", () => {
  it("seeds a marked, valid-YAML no-AI-attribution workflow", () => {
    const res = installWorkflows({ projectDir: dir });
    expect(res.workflows[0]).toMatchObject({ file: wfPath, action: "inserted" });
    const text = read(wfPath);
    expect(text).toContain(">>> kj:managed:wf-no-ai v1 >>>");
    // GitHub expressions survive verbatim (not interpolated by JS).
    expect(text).toContain("${{ github.event.pull_request.base.sha }}");
    const parsed = yaml.load(text);
    expect(parsed.name).toBe("Block AI attribution");
    expect(parsed.jobs.scan["runs-on"]).toBe("ubuntu-latest");
    // Fail-loud (codex catch, KJC-TSK-0818): an unresolvable base range must
    // FAIL the job — swallowing it would pass the scan on an empty corpus.
    expect(text).not.toContain("|| true");
    expect(text).toContain("cannot resolve ${BASE_SHA}..${HEAD_SHA}");
    // KJC-BUG-0164: the PR body is attribution surface too — via env (never
    // interpolated into the script: untrusted text), scanned with the pattern.
    expect(text).toContain("PR_BODY: ${{ github.event.pull_request.body }}");
    expect(text).toContain("AI attribution detected in the PR body");
  });

  it("is idempotent", () => {
    installWorkflows({ projectDir: dir });
    const res = installWorkflows({ projectDir: dir });
    expect(res.workflows[0].action).toBe("unchanged");
  });

  // KJC-BUG-0182: the pre-commit's format:check rejected the workflows harden
  // had just written (prettier wants a blank line between a block scalar and
  // the closing marker). Every workflow harden can write, with every extra on,
  // must already be what prettier would print.
  it("writes every workflow exactly as prettier formats it", async () => {
    mkdirSync(join(dir, ".karajan"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "policy.yml"), "rules: []\n");
    writeFileSync(join(dir, ".karajan", "kj.config.yml"), "steward:\n  action: true\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", bin: { x: "cli.js" }, scripts: { lint: "eslint ." } }));
    const res = installWorkflows({ projectDir: dir, language: "javascript", profile: "strict", mutation: true, kjVersion: "9.9.9" });
    expect(res.workflows.length).toBeGreaterThanOrEqual(7);
    expect(res.workflows.map((wf) => wf.file)).toContain(join(".github", "workflows", "kj-secrets.yml"));
    for (const wf of res.workflows) {
      const text = read(wf.file);
      expect(await prettier.format(text, { parser: "yaml" }), wf.file).toBe(text);
    }
    // HU-4037: the Gradle Quality workflow too.
    writeFileSync(join(dir, "build.gradle.kts"), 'plugins { id("io.gitlab.arturbosch.detekt") }\nkotlin { jvmToolchain(21) }\n');
    installWorkflows({ projectDir: dir, language: "gradle" });
    const gradle = read(join(".github", "workflows", "kj-quality.yml"));
    expect(gradle).toContain("setup-java");
    expect(await prettier.format(gradle, { parser: "yaml" })).toBe(gradle);
    // HU-4067: the Swift one as well.
    for (const file of ["Package.swift", ".swiftlint.yml", ".swiftformat"]) writeFileSync(join(dir, file), "");
    installWorkflows({ projectDir: dir, language: "swift" });
    const swift = read(join(".github", "workflows", "kj-quality.yml"));
    expect(swift).toContain("brew install swiftlint swiftformat");
    expect(await prettier.format(swift, { parser: "yaml" })).toBe(swift);
  });

  // HU-4050 (KJC-BUG-0569): the Python quality and mutation workflows too.
  it("writes the Python workflows exactly as prettier formats them", async () => {
    writeFileSync(join(dir, "pyproject.toml"), "[project]\nname = \"x\"\n");
    const res = installWorkflows({ projectDir: dir, language: "python", mutation: true, kjVersion: "9.9.9" });
    const python = res.workflows.filter((wf) => /python-version/.test(read(wf.file)));
    expect(python.length).toBeGreaterThanOrEqual(1);
    for (const wf of python) {
      const text = read(wf.file);
      expect(await prettier.format(text, { parser: "yaml" }), wf.file).toBe(text);
    }
  });

  // KJC-BUG-0399: the PR's own code must never judge the PR. The policy check ran
  // `node bin/kj.js` from the PR checkout, so a PR could rewrite the judge and pass.
  it("the policy check runs the base branch's kj on the PR as data, never the PR's own kj", () => {
    mkdirSync(join(dir, ".karajan"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "policy.yml"), "rules: []\n");
    installWorkflows({ projectDir: dir, kjVersion: "9.9.9" });
    const text = read(".github/workflows/kj-policy.yml");
    expect(text).not.toMatch(/node bin\/kj\.js/);
    // The base ref is fetched explicitly: a missing ref must not fall back to npx in silence.
    expect(text.indexOf('git fetch --no-tags origin "${BASE_REF}:refs/remotes/origin/${BASE_REF}"')).toBeLessThan(text.indexOf("git cat-file"));
    expect(text).toContain('git worktree add --detach "$JUDGE" "origin/${BASE_REF}"');
    expect(text).toContain('KJ="node $JUDGE/bin/kj.js"');
    expect(text).toContain('$KJ policy check --range "origin/${BASE_REF}...HEAD" --strict');
  });

  // KJC-BUG-0419 (GHSA-3xrh-frxv-mwxr): on `pull_request` GitHub runs the YAML of the
  // PR, so a PR could rewrite this very workflow (exit 0, another kj) and pass. The
  // YAML and the judge must come from the base; the PR is fetched and read, never run.
  it("the policy workflow runs from the base branch and treats the PR only as data", () => {
    mkdirSync(join(dir, ".karajan"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "policy.yml"), "rules: []\n");
    installWorkflows({ projectDir: dir, kjVersion: "9.9.9" });
    const text = read(".github/workflows/kj-policy.yml");
    const wf = yaml.load(text);
    expect(Object.keys(wf.on)).toEqual(["pull_request_target"]);
    expect(wf.permissions).toEqual({ contents: "read" });
    const step = wf.jobs["policy-check"].steps.find((s) => s.run);
    expect(step.env.PR_NUMBER).toBe("${{ github.event.pull_request.number }}");
    expect(step.run).not.toContain("${{");
    // No npx: it would resolve config from whatever directory it runs in.
    expect(step.run).not.toMatch(/\bnpx\b/);
    expect(step.run).toContain('git fetch --no-tags origin "+refs/pull/${PR_NUMBER}/head:refs/remotes/origin/kj-pr-head"');
    expect(step.run).toContain("npm install --no-save --ignore-scripts --no-audit --no-fund karajan-code@9.9.9");
    expect(step.run).toContain('KJ="node $JUDGE/node_modules/karajan-code/bin/kj.js"');
    // The PR is checked out apart, after the judge is installed, and only judged there.
    const afterPr = step.run.slice(step.run.indexOf('cd "$PR_TREE"'));
    expect(step.run.indexOf('git worktree add --detach "$PR_TREE" origin/kj-pr-head')).toBeGreaterThan(step.run.indexOf("fi"));
    expect(afterPr.trim().split("\n")).toEqual(['cd "$PR_TREE"', '$KJ policy check --range "origin/${BASE_REF}...HEAD" --strict']);
  });

  // KJC-BUG-0424: the PR that moves the trigger gets no policy-check at all (the base's
  // YAML listens to pull_request, the new one to pull_request_target). Harden says so.
  it("warns when it moves an existing policy workflow from pull_request to pull_request_target", () => {
    mkdirSync(join(dir, ".karajan"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "policy.yml"), "rules: []\n");
    const wfDir = join(dir, ".github", "workflows");
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(join(wfDir, "kj-policy.yml"), "# >>> kj:managed:wf-policy v1 >>>\nname: Policy\non:\n  pull_request:\njobs: {}\n# <<< kj:managed:wf-policy <<<\n");
    const moved = installWorkflows({ projectDir: dir, kjVersion: "9.9.9" }).workflows.find((w) => w.file.endsWith("kj-policy.yml"));
    expect(moved.action).toBe("updated");
    expect(moved.note).toMatch(/pull_request_target/);
    expect(moved.note).toMatch(/admin/);
    const again = installWorkflows({ projectDir: dir, kjVersion: "9.9.9" }).workflows.find((w) => w.file.endsWith("kj-policy.yml"));
    expect(again.note).toBeUndefined();
  });

  it("does not warn when it seeds the policy workflow for the first time", () => {
    mkdirSync(join(dir, ".karajan"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "policy.yml"), "rules: []\n");
    const seeded = installWorkflows({ projectDir: dir, kjVersion: "9.9.9" }).workflows.find((w) => w.file.endsWith("kj-policy.yml"));
    expect(seeded.action).toBe("inserted");
    expect(seeded.note).toBeUndefined();
  });

  it("never overwrites a user workflow without our marker", () => {
    const abs = join(dir, ".github", "workflows");
    mkdirSync(abs, { recursive: true });
    writeFileSync(join(abs, "kj-no-ai-attribution.yml"), "name: mine\n");
    const res = installWorkflows({ projectDir: dir });
    expect(res.workflows[0].action).toBe("skipped");
    expect(read(wfPath)).toBe("name: mine\n");
  });

  it("dry-run writes nothing", () => {
    installWorkflows({ projectDir: dir, dryRun: true });
    expect(existsSync(join(dir, wfPath))).toBe(false);
  });

  it("adds a stack-aware Quality workflow for a known language", () => {
    const res = installWorkflows({ projectDir: dir, language: "go" });
    expect(res.workflows.map((w) => w.file)).toContain(join(".github", "workflows", "kj-quality.yml"));
    const text = read(join(".github", "workflows", "kj-quality.yml"));
    expect(text).toContain("actions/setup-go@924ae3a1cded613372ab5595356fb5720e22ba16 # v6");
    expect(text).toContain("go test ./...");
    expect(yaml.load(text).jobs.quality["runs-on"]).toBe("ubuntu-latest");
  });

  it("php gets a setup-php Quality workflow", () => {
    installWorkflows({ projectDir: dir, language: "php" });
    const text = read(join(".github", "workflows", "kj-quality.yml"));
    expect(text).toContain("shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962 # v2");
    expect(text).toContain("vendor/bin/phpunit");
  });

  it("php renders today's version 8.3 without composer.json, and the lowest allowed one with it", () => {
    installWorkflows({ projectDir: dir, language: "php" });
    expect(read(join(".github", "workflows", "kj-quality.yml"))).toContain("php-version: '8.3'");
    writeFileSync(join(dir, "composer.json"), JSON.stringify({ require: { php: "^8.2 || ^8.3" } }));
    installWorkflows({ projectDir: dir, language: "php", dryRun: false });
    expect(read(join(".github", "workflows", "kj-quality.yml"))).toContain("php-version: '8.2'");
  });

  it("php refuses a version that is not major.minor instead of writing it into the YAML", async () => {
    const { qualityWorkflowFor } = await import("../../src/harden/workflow-templates.js");
    expect(qualityWorkflowFor("php", "npm", true, ".", { phpVersion: "8.4" }).body).toContain("php-version: '8.4'");
    // `\d` is ASCII-only in JavaScript, like the `[0-9]` it replaced: fullwidth digits are refused too.
    for (const phpVersion of ["8", "8.4.1", "8.4'\n  run: x", "８.４"]) {
      expect(() => qualityWorkflowFor("php", "npm", true, ".", { phpVersion })).toThrow(/is not a PHP version/);
    }
  });

  it("python gets ruff + pytest, javascript gets npm", () => {
    const py = mkdtempSync(join(tmpdir(), "kj-wf-py-"));
    installWorkflows({ projectDir: py, language: "python" });
    expect(readFileSync(join(py, ".github", "workflows", "kj-quality.yml"), "utf8")).toContain("ruff check .");
    rmSync(py, { recursive: true, force: true });
    installWorkflows({ projectDir: dir, language: "typescript" });
    expect(read(join(".github", "workflows", "kj-quality.yml"))).toContain("npm test");
  });

  // HU-4827 (#4810, point 5): kj-quality pinned 3.12 whatever Python the project declares.
  it("python takes its version from .python-version, then pyproject.toml requires-python, else 3.12", () => {
    const py = mkdtempSync(join(tmpdir(), "kj-wf-pyver-"));
    const quality = () => readFileSync(join(py, ".github", "workflows", "kj-quality.yml"), "utf8");
    try {
      installWorkflows({ projectDir: py, language: "python" });
      expect(quality()).toContain('python-version: "3.12"');
      writeFileSync(join(py, "pyproject.toml"), "[project]\nname = 'demo'\nrequires-python = '>=3.10'\n");
      installWorkflows({ projectDir: py, language: "python" });
      expect(quality()).toContain("python-version-file: pyproject.toml");
      expect(quality()).not.toContain('python-version: "3.12"');
      writeFileSync(join(py, ".python-version"), "3.11\n");
      installWorkflows({ projectDir: py, language: "python" });
      expect(quality()).toContain("python-version-file: .python-version");
      writeFileSync(join(py, "pyproject.toml"), "[project]\nname = 'demo'\n");
      rmSync(join(py, ".python-version"));
      installWorkflows({ projectDir: py, language: "python" });
      expect(quality()).toContain('python-version: "3.12"');
    } finally {
      rmSync(py, { recursive: true, force: true });
    }
  });

  // HU-4827: pythonInputs names the file it found (under the root), and says so when it falls back to 3.12.
  it("pythonInputs prefers .python-version, prefixes the root, and notes the 3.12 fallback", () => {
    const py = mkdtempSync(join(tmpdir(), "kj-wf-pyin-"));
    try {
      expect(pythonInputs({ appDir: py, root: "." })).toEqual({
        options: { pythonFile: null, pythonInstall: null },
        note: "kj-quality: no Python version in .python-version or pyproject.toml requires-python; using 3.12",
      });
      writeFileSync(join(py, "pyproject.toml"), "[project]\nrequires-python = '>=3.10'\n");
      writeFileSync(join(py, ".python-version"), "3.11\n");
      expect(pythonInputs({ appDir: py, root: "app" })).toEqual({ options: { pythonFile: "app/.python-version", pythonInstall: { tool: "editable", requirements: [] } }, note: "" });
    } finally {
      rmSync(py, { recursive: true, force: true });
    }
  });

  // HU-4831 (#4810, point 4): installing only ruff and pytest made pytest fail at collection
  // on any project with runtime or test dependencies.
  it.each([
    ["uv", { "uv.lock": "", "pyproject.toml": "[project]\nname = 'demo'\n" }, ["uv sync", "uv run --with pytest pytest", "uv run --with ruff ruff check ."], ["pip install -e .", "poetry install"]],
    ["poetry", { "poetry.lock": "", "pyproject.toml": "[tool.poetry]\nname = 'demo'\n" }, ["poetry install", "poetry run python -m pip install ruff pytest", "poetry run pytest", "poetry run ruff check ."], ["pip install -e .", "uv sync"]],
    ["requirements files", { "requirements.txt": "requests\n", "requirements-dev.txt": "pytest\n" }, ["pip install -r requirements.txt", "pip install -r requirements-dev.txt", "pytest"], ["pip install -e ."]],
    ["an installable pyproject", { "pyproject.toml": "[project]\nname = 'demo'\n" }, ["pip install -e .", "pip install ruff pytest", "pytest"], ["uv sync", "poetry install"]],
    ["nothing to install", {}, ["pip install ruff pytest", "pytest"], ["pip install -e .", "pip install -r", "uv sync", "poetry install"]],
  ])("python with %s installs the project before pytest", (_name, files, present, absent) => {
    const py = mkdtempSync(join(tmpdir(), "kj-wf-pydeps-"));
    try {
      for (const [name, body] of Object.entries(files)) writeFileSync(join(py, name), body);
      installWorkflows({ projectDir: py, language: "python" });
      const text = readFileSync(join(py, ".github", "workflows", "kj-quality.yml"), "utf8");
      for (const line of present) expect(text).toContain(line);
      for (const line of absent) expect(text).not.toContain(line);
      // Whatever installs the project runs before the tests.
      const installAt = Math.max(...["uv sync", "poetry install", "pip install -r", "pip install -e ."].map((s) => text.indexOf(s)));
      expect(text.lastIndexOf("pytest")).toBeGreaterThan(installAt);
    } finally {
      rmSync(py, { recursive: true, force: true });
    }
  });

  // KJC-BUG-0309 (#2023): the app lives in a subdirectory and the root has no package.json.
  it("runs the Quality workflow in the language root, with that root's package manager and lint", async () => {
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "app", "package.json"), JSON.stringify({ name: "x", private: true, scripts: { lint: "eslint ." } }));
    writeFileSync(join(dir, "app", "pnpm-lock.yaml"), "");
    installWorkflows({ projectDir: dir, language: "javascript", root: "app" });
    const text = read(join(".github", "workflows", "kj-quality.yml"));
    const job = yaml.load(text).jobs.quality;
    expect(job.defaults).toEqual({ run: { "working-directory": "app" } });
    expect(text).toContain("pnpm install --frozen-lockfile");
    expect(text).toContain("pnpm run -s lint");
    expect(await prettier.format(text, { parser: "yaml" })).toBe(text);
    // the root of the repo needs no defaults; an unsafe root is refused, not written
    installWorkflows({ projectDir: dir, language: "go", root: "." });
    expect(yaml.load(read(join(".github", "workflows", "kj-quality.yml"))).jobs.quality.defaults).toBeUndefined();
    expect(() => installWorkflows({ projectDir: dir, language: "go", root: "a: b\n" })).toThrow(/not a safe directory/);
  });

  it("omits the Quality workflow for an unknown language", () => {
    const res = installWorkflows({ projectDir: dir, language: "ruby" });
    expect(res.workflows.map((w) => w.file)).not.toContain(join(".github", "workflows", "kj-quality.yml"));
  });

  it("adds shrink-budget only on the strict profile", () => {
    const std = installWorkflows({ projectDir: dir, profile: "standard" });
    expect(std.workflows.map((w) => w.file)).not.toContain(join(".github", "workflows", "kj-shrink-budget.yml"));
    const strictDir = mkdtempSync(join(tmpdir(), "kj-wf-strict-"));
    const strict = installWorkflows({ projectDir: strictDir, profile: "strict" });
    expect(strict.workflows.map((w) => w.file)).toContain(join(".github", "workflows", "kj-shrink-budget.yml"));
    expect(yaml.load(readFileSync(join(strictDir, ".github", "workflows", "kj-shrink-budget.yml"), "utf8")).name).toBe(
      "Shrink budget"
    );
    rmSync(strictDir, { recursive: true, force: true });
  });

  it("adds pack-smoke only for a publishable npm package", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", bin: { x: "cli.js" } }));
    const res = installWorkflows({ projectDir: dir });
    expect(res.workflows.map((w) => w.file)).toContain(join(".github", "workflows", "kj-pack-smoke.yml"));
  });

  it("omits pack-smoke for a private package", () => {
    const priv = mkdtempSync(join(tmpdir(), "kj-wf-priv-"));
    writeFileSync(join(priv, "package.json"), JSON.stringify({ name: "x", private: true, main: "i.js" }));
    const res = installWorkflows({ projectDir: priv });
    expect(res.workflows.map((w) => w.file)).not.toContain(join(".github", "workflows", "kj-pack-smoke.yml"));
    rmSync(priv, { recursive: true, force: true });
  });

  const mutFile = join(".github", "workflows", "kj-mutation.yml");

  it("omits the mutation workflow unless it is opted into", () => {
    const res = installWorkflows({ projectDir: dir, language: "javascript" });
    expect(res.workflows.map((w) => w.file)).not.toContain(mutFile);
  });

  it("seeds a nightly/manual, non-blocking mutation workflow when opted in", () => {
    const res = installWorkflows({ projectDir: dir, language: "javascript", mutation: true });
    expect(res.workflows.map((w) => w.file)).toContain(mutFile);
    const parsed = yaml.load(read(mutFile));
    // Never a PR gate: only schedule + manual dispatch.
    expect(parsed.on.schedule).toBeTruthy();
    expect(parsed.on).toHaveProperty("workflow_dispatch");
    expect(parsed.on).not.toHaveProperty("pull_request");
    const step = parsed.jobs.mutation.steps.find((s) => s["continue-on-error"]);
    expect(step["continue-on-error"]).toBe(true);
    expect(read(mutFile)).toContain("kj mutate");
  });

  it("omits the mutation workflow for a stack without a JSON report (go)", () => {
    const res = installWorkflows({ projectDir: dir, language: "go", mutation: true });
    expect(res.workflows.map((w) => w.file)).not.toContain(mutFile);
  });

  // KJC-BUG-0131 (issue #1330): npm ci in a pnpm repo kills every PR check.
  it("a pnpm repo installs with pnpm and lints through pnpm", () => {
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", bin: { x: "cli.js" }, scripts: { lint: "eslint ." } }));
    installWorkflows({ projectDir: dir, language: "javascript", mutation: true });
    const q = read(join(".github", "workflows", "kj-quality.yml"));
    expect(q).toContain("corepack enable");
    expect(q).toContain("pnpm install --frozen-lockfile");
    expect(q).toContain("pnpm run -s lint");
    expect(q).not.toContain("npm ci");
    expect(read(join(".github", "workflows", "kj-pack-smoke.yml"))).not.toContain("npm ci");
    expect(read(mutFile)).not.toContain("npm ci");
  });

  // KJC-BUG-0450 (#2789): hooks and workflows read the package manager the same way;
  // the packageManager field wins over a lockfile that is not there yet.
  it("packageManager in package.json picks pnpm even before a lockfile exists", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", packageManager: "pnpm@9.12.0", scripts: { lint: "eslint ." } }));
    installWorkflows({ projectDir: dir, language: "javascript" });
    const q = read(join(".github", "workflows", "kj-quality.yml"));
    expect(q).toContain("pnpm install --frozen-lockfile");
    expect(q).not.toContain("npm ci");
  });

  // KJC-BUG-0137 (issue #1357): `--if-present` let the gate disarm itself when
  // the script was missing — silently green, the opposite of the local hook.
  // Now the lint step only exists when the project HAS a lint script at harden
  // time, and when it exists it ENFORCES.
  it("a repo with a lint script gets an enforcing lint step — never --if-present (KJC-BUG-0137)", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { lint: "eslint ." } }));
    installWorkflows({ projectDir: dir, language: "javascript" });
    const q = read(join(".github", "workflows", "kj-quality.yml"));
    expect(q).toContain("- run: npm run -s lint");
    expect(q).not.toContain("--if-present");
  });

  it("a repo without a lint script gets NO lint step — a gate that exists always enforces", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { test: "vitest" } }));
    installWorkflows({ projectDir: dir, language: "javascript" });
    const q = read(join(".github", "workflows", "kj-quality.yml"));
    expect(q).not.toContain("lint");
    expect(q).toContain("npm test");
  });

  it("a yarn repo installs with yarn; no lockfile keeps npm ci", () => {
    writeFileSync(join(dir, "yarn.lock"), "");
    installWorkflows({ projectDir: dir, language: "typescript" });
    const q = read(join(".github", "workflows", "kj-quality.yml"));
    expect(q).toContain("yarn install --frozen-lockfile");
    expect(q).not.toContain("npm ci");
    const plain = mkdtempSync(join(tmpdir(), "kj-wf-npm-"));
    installWorkflows({ projectDir: plain, language: "javascript" });
    expect(readFileSync(join(plain, ".github", "workflows", "kj-quality.yml"), "utf8")).toContain("npm ci");
    rmSync(plain, { recursive: true, force: true });
  });

  it("mutation workflow is idempotent", () => {
    installWorkflows({ projectDir: dir, language: "python", mutation: true });
    const res = installWorkflows({ projectDir: dir, language: "python", mutation: true });
    expect(res.workflows.find((w) => w.file === mutFile).action).toBe("unchanged");
  });
});

// KJC-BUG-0136 (issue #1374) — a mutable action tag lets its owner run
// arbitrary code inside every hardened repo's CI. Every generated workflow
// pins actions to a full commit SHA with the version in a comment — the
// practice kj audit itself demands (semgrep github-actions-mutable-action-tag).
describe("pinned actions — no mutable tags in generated workflows (KJC-BUG-0136)", () => {
  it("every `uses:` in every template is pinned to a 40-hex SHA with a version comment", async () => {
    const t = await import("../../src/harden/workflow-templates.js");
    const flat = (w) => {
      if (!w) return "";
      return typeof w === "string" ? w : (w.content ?? Object.values(w).join("\n"));
    };
    const corpora = [
      t.NO_AI_ATTRIBUTION_WORKFLOW,
      t.shrinkBudgetWorkflowFor("9.9.9"),
      t.packSmokeWorkflow("npm"),
      t.packSmokeWorkflow("pnpm"),
      ...["node", "python", "go", "php"].map((lang) => flat(t.qualityWorkflowFor(lang))),
      ...["node", "python"].map((lang) => flat(t.mutationWorkflowFor(lang))),
    ].join("\n");
    const uses = corpora.split("\n").filter((l) => l.includes("uses:"));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v/);
      expect(line).not.toMatch(/@v\d/);
    }
  });

  // HU-5187: setup-node v5+ caches on its own when package.json names npm; a generated step caches only if it asks.
  it("no generated setup-node step caches unless it asks for it", async () => {
    const t = await import("../../src/harden/workflow-templates.js");
    const bodies = [
      t.policyWorkflowFor("9.9.9"),
      t.verdictsWorkflowFor("9.9.9"),
      t.secretsWorkflowFor("9.9.9"),
      t.shrinkBudgetWorkflowFor("9.9.9"),
      t.stewardWorkflowFor("9.9.9"),
      t.mutationWorkflowFor("javascript").body,
      ...["npm", "pnpm", "yarn"].flatMap((pm) => [t.packSmokeWorkflow(pm), t.qualityWorkflowFor("javascript", pm).body]),
      t.qualityWorkflowFor("typescript", "npm", true, ".", { nodeVersion: { file: ".nvmrc" } }).body,
    ];
    for (const body of bodies) {
      const steps = Object.values(yaml.load(body).jobs).flatMap((job) => job.steps);
      const setups = steps.filter((step) => step.uses?.startsWith("actions/setup-node@"));
      expect(setups, body).toHaveLength(1);
      if (!setups[0].with.cache) expect(setups[0].with["package-manager-cache"], body).toBe(false);
    }
  });

  // STW-E (KJC-TSK-0793): the scheduled Action is OPT-IN (steward.action:
  // true) and carries the same discipline as every generated workflow.
  it("the steward workflow is pinned, scheduled, dispatchable, and publishes the report", async () => {
    const t = await import("../../src/harden/workflow-templates.js");
    const body = t.stewardWorkflowFor("4.22.0", "karajan-code");
    expect(body).toMatch(/schedule:/);
    expect(body).toMatch(/workflow_dispatch/);
    expect(body).toMatch(/karajan-code@4\.22\.0/);
    expect(body).toMatch(/kj steward sweep/);
    for (const line of body.split("\n").filter((l) => l.includes("uses:"))) {
      expect(line).toMatch(/@[0-9a-f]{40} # v/);
    }
  });

  // KJC-TSK-1492 (KJC-BUG-0519): the budget is counted by kj itself (loc-budget.js: lockfiles,
  // generated output, docs, shared plans), with the kj that ran harden, not a list of its own.
  it("the generated shrink budget runs the pinned kj pr-size, with no exclusion list of its own", async () => {
    const t = await import("../../src/harden/workflow-templates.js");
    const body = t.shrinkBudgetWorkflowFor("9.9.9", "karajan-code");
    expect(body).toContain("npm install --no-save --ignore-scripts --no-audit --no-fund karajan-code@9.9.9");
    expect(body).toContain('pr-size --base "$BASE_REF" --limit "$LOC_LIMIT"');
    expect(body).toContain('LOC_LIMIT: "200"');
    expect(body).not.toMatch(/:!|exclude\)/);
  });

  // HU-5144: a pin behind the kj that sealed the file is on purpose; the line above it says so.
  it.each(["policyWorkflowFor", "verdictsWorkflowFor", "secretsWorkflowFor", "shrinkBudgetWorkflowFor", "stewardWorkflowFor"])("%s says why its pin may be behind, right above the install", async (render) => {
    const t = await import("../../src/harden/workflow-templates.js");
    const note = "# the newest kj on npm when kj harden wrote this, never newer than that kj; run kj harden again to move it";
    const body = t[render]("9.9.9", "karajan-code");
    const lines = body.split("\n");
    const install = lines.findIndex((l) => l.includes("karajan-code@9.9.9"));
    expect(lines[install - 1].trim()).toBe(note);
    expect(lines.filter((l) => l.includes(note))).toHaveLength(1);
    expect(() => yaml.load(body)).not.toThrow();
  });
});
