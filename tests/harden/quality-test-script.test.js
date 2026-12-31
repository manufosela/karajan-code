import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectTestScript, qualityInputs } from "../../src/harden/quality-inputs.js";
import { installWorkflows } from "../../src/harden/workflow-engine.js";
import { hardenCommand } from "../../src/commands/harden.js";

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-script-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const setup = (scripts) => writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
const inputs = () => qualityInputs({ projectDir: dir, appDir: dir, root: "." });
const workflow = () => {
  const result = installWorkflows({ projectDir: dir, language: "javascript" });
  const entry = result.workflows.find((w) => w.file.endsWith("kj-quality.yml"));
  return { text: readFileSync(join(dir, entry.file), "utf8"), note: entry.note, info: entry.info };
};

const endToEnd = [
  ...["npm exec playwright test", "npm exec -- playwright test", "npm exec --yes -- cypress run",
    "npm x playwright test", "npx --yes playwright test", "npx --quiet playwright test", "npx --any-flag playwright test", "npx -p playwright playwright test",
    "yarn exec cypress run", "bun x playwright test", "pnpx cypress run"].map((cmd) => [cmd, {}]),
  ["playwright test", {}], ["vitest run && playwright test", {}], ["cypress run", {}],
  ["firebase emulators:exec 'vitest'", {}], ["start-server-and-test dev 3000 vitest", {}],
  ["npm run test:unit && npm run test:e2e", { "test:e2e": "playwright test" }],
  ["pnpm --filter web test:e2e", { "test:e2e": "playwright test" }],
  ["npm run test:all", { "test:all": "npm run test:e2e", "test:e2e": "playwright test" }],
  ["run-p test:*", { "test:e2e": "playwright test" }],
  ['echo "$(playwright test)"', {}],
  ["echo `npm run test:e2e`", { "test:e2e": "playwright test" }],
  ["npx playwright test", {}], ["cross-env CI=1 cypress run", {}],
  ["dotenv -- playwright test", {}], ["xvfb-run cypress run", {}],
  ...['"playwright" test', "xvfb-run -a cypress run", "npx --no playwright test",
    "npx -- playwright test", "npx --bun playwright test"].map((cmd) => [cmd, {}]),
  ...["vitest run\nplaywright test", "vitest run\r\nplaywright test", "npx --no-install playwright test",
    "bunx --bun playwright test", "npm exec -w web -- playwright test", "pnpm --filter web exec playwright test"].map((cmd) => [cmd, {}]),
  ['concurrently "vite" "cypress run"', {}], ["./node_modules/.bin/playwright test", {}],
  ...["node_modules/.bin/cypress run", "../../node_modules/.bin/playwright test"].map((cmd) => [cmd, {}]),
  ...["/usr/local/bin/playwright test", "$HOME/.local/bin/cypress run"].map((cmd) => [cmd, {}]),
  ...["./tools/playwright test", "./scripts/cypress run", "vitest run && ./tools/playwright test",
    "npx ./tools/playwright test"].map((cmd) => [cmd, {}]),
  ...["npx --no-install ./tools/playwright test", "npm exec --yes -- ./tools/playwright test", "bunx --bun ./tools/cypress run"].map((cmd) => [cmd, {}]),
  ...["CI=true ./tools/playwright test", "CI=1 DEBUG=pw npx --yes ./tools/cypress run", "cross-env CI=1 ./tools/playwright test"].map((cmd) => [cmd, {}]),
];

describe("quality test script selection (HU-6336)", () => {
  it.each([["run-s unit", "unit/e2e", "test"], ["run-s unit:*", "unit:web/e2e", "test:unit"]])
  ("matches script names and wildcard segments: %s", (test, name, expected) => {
    setup({ test, unit: "vitest run", [name]: "playwright test", "test:unit": "vitest run" });
    expect(detectTestScript(dir)).toBe(expected);
  });
  it.each([
    ['vitest run && echo "For browser tests use npm run test:e2e"', "test"],
    ["echo 'playwright test is apart' && vitest run", "test"], ["printf 'npm run test:e2e\\n'; vitest run", "test"],
    ["echo starting && npm run test:e2e", "test:unit"],
    ["npm run unit -- --grep '*'", "test"], ["pnpm run unit e2e", "test"],
    ...["npm run unit -- --coverage tests/playwright", "npm run unit -- tests/cypress"].map((cmd) => [cmd, "test"]),
    ["run-s unit e2e", "test:unit"], ["run-p unit:*", "test"],
    ["run-p unit:**", "test:unit"], ["npm run *", "test"],
    ["vitest run --exclude cypress", "test"], ['vitest run --exclude "cypress"', "test"],
    ["vitest run --exclude=cypress", "test"], ["vitest run --project !playwright", "test"],
    ["vitest run --exclude '**/cypress/**'", "test"],
    ...["vitest run tests/playwright", "vitest run ./cypress", "jest src/detox/", "node scripts/playwright"].map((cmd) => [cmd, "test"]),
    ...["npx vitest run --coverage tests/playwright", "npx --yes vitest ./cypress"].map((cmd) => [cmd, "test"]),
    ...["--exclude", "--project", "--ignore", "--dir", "--grep", "--testNamePattern", "--testPathIgnorePatterns"]
      .map((option) => [`vitest run ${option} cypress`, "test"]),
  ])("distinguishes script arguments and patterns: %s", (test, expected) => {
    setup({ test, unit: "vitest run", e2e: "playwright test", "test:e2e": "playwright test", "unit:web:e2e": "playwright test", "test:unit": "vitest run" });
    expect(detectTestScript(dir)).toBe(expected);
  });

  it("terminates on cyclic script references without end-to-end tools", () => {
    setup({ test: "npm run a", a: "npm run test" });
    expect(detectTestScript(dir)).toBe("test");
  });

  it.each([{}, { "test:unit": "vitest run" }])("runs test when it is a unit suite: %j", (extra) => {
    setup({ test: "vitest run", ...extra });
    writeFileSync(join(dir, ".nvmrc"), "22\n");
    expect(detectTestScript(dir)).toBe("test");
    expect(inputs().options.testScript).toBe("test");
    expect(inputs().note).toBeFalsy();
    expect(inputs().info).toMatch(/\btest\b/);
    const result = workflow();
    expect(result.text).toContain("npm test");
    expect(result.note).toBeFalsy();
    expect(result.info).toMatch(/\btest\b/);
  });

  it.each(endToEnd)("uses unit tests instead of end-to-end: %s", (test, extra) => {
    setup({ test, ...extra, "test:unit": "vitest run" });
    expect(detectTestScript(dir)).toBe("test:unit");
    expect(inputs().options.testScript).toBe("test:unit");
    expect(inputs().note).toMatch(/test:unit/);
    expect(inputs().note).toMatch(/end.to.end|e2e|playwright|cypress|emulator|server/i);
    const result = workflow();
    expect(result.text).toContain("npm run -s test:unit");
    expect(result.text).not.toContain("npm test");
    expect(result.note).toMatch(/test:unit/);
  });

  it.each(endToEnd)("runs no tests without a unit script: %s", (test, extra) => {
    setup({ test, ...extra });
    expect(detectTestScript(dir)).toBeNull();
    expect(inputs().options.testScript).toBeNull();
    expect(inputs().note).toMatch(/test:unit/);
    expect(inputs().note).toMatch(/no tests/i);
    const result = workflow();
    expect(result.text).not.toMatch(/npm test|npm run -s test:unit/);
    expect(result.note).toMatch(/test:unit/);
  });

  it("uses a unit script on its own", () => {
    setup({ "test:unit": "vitest run" });
    expect(detectTestScript(dir)).toBe("test:unit");
    expect(inputs().options.testScript).toBe("test:unit");
  });

  it("reports no tests when no test script exists", () => {
    setup({ lint: "eslint ." });
    expect(detectTestScript(dir)).toBeNull();
    expect(inputs().note).toMatch(/no test or test:unit script.*runs no tests/);
  });

});

describe("kj harden reports the selected quality script (HU-6336)", () => {
  it.each([
    [{ test: "vitest run" }, "info", /\btest\b/],
    [{ test: "playwright test", "test:unit": "vitest run" }, "warn", /test:unit.*(?:end.to.end|e2e)/i],
    [{ test: "cypress run" }, "warn", /(?:no tests.*test:unit|test:unit.*no tests)/i],
  ])("reports %j once at %s level", async (scripts, level, message) => {
    execFileSync("git", ["init", "-q", dir]);
    setup(scripts);
    writeFileSync(join(dir, ".nvmrc"), "22\n");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const result = await hardenCommand({ projectDir: dir, profile: "standard", guidelines: false, logger,
      fetchFn: async () => ({ ok: true, json: async () => ({ versions: {} }) }) });
    const matching = (method) => logger[method].mock.calls.flatMap(([line]) => String(line).split("\n"))
      .filter((line) => /kj-quality/.test(line) && message.test(line));
    expect(result.ok).toBe(true);
    expect(matching(level)).toHaveLength(1);
    expect(matching(level === "info" ? "warn" : "info")).toHaveLength(0);
    if (level === "info") expect(matching(level)[0]).not.toContain("⚠");
    else expect(matching(level)[0]).toContain("⚠");
  });
});

describe("kj harden defers to the repo's pnpm CI (HU-6336)", () => {
  it.each([false, true])("names ci.yml and leaves no managed quality workflow (existing: %s)", async (existing) => {
    execFileSync("git", ["init", "-q", dir]);
    setup({ test: "playwright test", "test:unit": "vitest run" });
    writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    if (existing) installWorkflows({ projectDir: dir, language: "javascript" });
    const workflows = join(dir, ".github", "workflows");
    mkdirSync(workflows, { recursive: true });
    writeFileSync(join(workflows, "ci.yml"), "jobs:\n  test:\n    steps:\n      - run: pnpm run test:unit\n");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const result = await hardenCommand({ projectDir: dir, profile: "standard", guidelines: false, logger,
      fetchFn: async () => ({ ok: true, json: async () => ({ versions: {} }) }) });
    const lines = logger.info.mock.calls.flatMap(([line]) => String(line).split("\n"));
    expect(result.ok).toBe(true);
    expect(existsSync(join(workflows, "kj-quality.yml"))).toBe(false);
    expect(lines.filter((line) => /ci\.yml/.test(line) && /quality|tests/i.test(line))).toHaveLength(1);
  });
});
