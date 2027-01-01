import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const { answeredBy, correctedFiles, confirmCorrection } = await import("../../src/test/green-correction.js");
const CARD = "HU-6423", TEST = "tests/contract.test.js", REPLACEMENT = "tests/replacement.test.js";
const CONTRACT = `.karajan/harness/test-contract/${CARD}.json`;
const ORIGINAL = 'import { it, expect } from "vitest"; it("required", () => { expect(1).toBe(1); expect(2).toBe(2); });\n';
const CORRECTED = 'import { it, expect } from "vitest"; it("required", () => { expect(1).toBe(1); });\n';
const sha = (s) => createHash("sha256").update(s).digest("hex");
const bin = resolve("node_modules/.bin/vitest");
let repo, logger, previousExit, tester, confirmer, createAgent;
const put = (p, s) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), s); };
const read = (p) => readFileSync(join(repo, p), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: repo, stdio: "pipe" });
const logs = () => [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].flat().join("\n");
const run = (flags = {}, runner) => testAuthorCommand({
  config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, tester: { provider: "agy" }, reviewer: { provider: "codex" }, solomon: { provider: "agy" } } },
  logger, flags: { card: CARD, retry: true, base: "main", taskFile: join(repo, ".karajan/note.md"), ...flags },
  deps: {
    resolveCardContext: async () => ({ huId: CARD, title: "MARKER_CARD", acceptanceTests: [{ content: "Then the required behavior holds" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: async () => null, pinnedCommands: async () => ({}), takeCard: vi.fn(), createAgent,
    runTestFiles: runner ?? (({ args, cwd }) => { const r = spawnSync(bin, args.slice(1), { cwd, encoding: "utf8" }); return { exitCode: r.status, output: `${r.stdout}${r.stderr}` }; }),
  },
});

beforeEach(() => {
  previousExit = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-green-correction-"));
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
  put("tests/base.test.js", ORIGINAL); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", `feature/${CARD}`);
  put(TEST, ORIGINAL); put("src/feature.js", "export const value = 1;\n"); git("add", "-A"); git("commit", "-qm", "feature");
  put(CONTRACT, JSON.stringify({ card: CARD, ranBy: "agy", red: "verified", files: [{ path: TEST, sha256: sha(ORIGINAL) }] }));
  put(".karajan/note.md", "MARKER_NOTE: remove the unnecessary second assertion, keep the required behavior covered.\n");
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } };
  tester = vi.fn(async () => { put(TEST, CORRECTED); return { ok: true, provider: "agy", output: "done", exitCode: 0 }; });
  confirmer = vi.fn(async () => ({ ok: true, provider: "codex", output: JSON.stringify({ verdict: "approved", reason: "MARKER_CONFIRMED", approved: true }), exitCode: 0 }));
  createAgent = vi.fn((provider) => ({ runTask: provider === "agy" ? tester : confirmer }));
});
afterEach(() => { process.exitCode = previousExit; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it("accepts a green correction confirmed by another AI and records why red was unverified and who confirmed it", async () => {
  const result = await run();
  const contract = JSON.parse(read(CONTRACT));
  expect(result.ok).toBe(true);
  expect(read(TEST)).toBe(CORRECTED);
  expect(contract.files).toContainEqual({ path: TEST, sha256: sha(CORRECTED) });
  expect(contract.red).toBe("unverified");
  expect(JSON.stringify(contract)).toMatch(/correction/i);
  expect(JSON.stringify(contract)).toContain("codex");
  expect(confirmer).toHaveBeenCalled();
  expect(JSON.stringify(confirmer.mock.calls)).toContain("MARKER_NOTE");
  expect(JSON.stringify(confirmer.mock.calls)).toContain("required behavior");
});

it("accepts a confirmed green replacement when the old contract file is dropped", async () => {
  tester.mockImplementation(async () => { rmSync(join(repo, TEST)); put(REPLACEMENT, CORRECTED); return { ok: true, provider: "agy", output: "done", exitCode: 0 }; });
  const result = await run({ drop: TEST });
  expect(result.ok).toBe(true);
  expect(existsSync(join(repo, TEST))).toBe(false);
  expect(read(REPLACEMENT)).toBe(CORRECTED);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: REPLACEMENT, sha256: sha(CORRECTED) }]);
  expect(confirmer).toHaveBeenCalled();
});

it.each(["MARKER_WRONG_NOTE", "MARKER_REQUIRED_ASSERTION", "MARKER_MISSING_REQUIREMENT"])("refuses and restores the tree when the other AI rejects: %s", async (reason) => {
  const before = read(CONTRACT);
  confirmer.mockResolvedValue({ ok: true, provider: "codex", output: JSON.stringify({ verdict: "rejected", reason, approved: false }), exitCode: 0 });
  const result = await run();
  expect(result.ok).toBe(false);
  expect(`${result.error} ${logs()}`).toContain(reason);
  expect(read(TEST)).toBe(ORIGINAL);
  expect(read(CONTRACT)).toBe(before);
  expect(confirmer).toHaveBeenCalled();
});

it.each(["unavailable", "unreadable"])("refuses and restores the tree when confirmation is %s", async (kind) => {
  const before = read(CONTRACT);
  if (kind === "unavailable") confirmer.mockRejectedValue(new Error("MARKER_UNAVAILABLE"));
  else confirmer.mockResolvedValue({ ok: true, provider: "codex", output: "MARKER_UNREADABLE", exitCode: 0 });
  const result = await run();
  expect(result.ok).toBe(false);
  expect(`${result.error} ${logs()}`).toMatch(/confirm|review|available|read/i);
  expect(read(TEST)).toBe(ORIGINAL);
  expect(read(CONTRACT)).toBe(before);
});

it.each(["no note", "new test", "base test"])("refuses a green retry with %s without asking for confirmation", async (kind) => {
  const before = read(CONTRACT);
  if (kind === "new test") tester.mockImplementation(async () => { put(REPLACEMENT, CORRECTED); return { ok: true, provider: "agy", output: "done", exitCode: 0 }; });
  if (kind === "base test") tester.mockImplementation(async () => { put("tests/base.test.js", CORRECTED); return { ok: true, provider: "agy", output: "done", exitCode: 0 }; });
  const result = await run(kind === "no note" ? { taskFile: undefined } : {});
  expect(result.ok).toBe(false);
  expect(confirmer).not.toHaveBeenCalled();
  expect(read(TEST)).toBe(ORIGINAL);
  expect(read("tests/base.test.js")).toBe(ORIGINAL);
  expect(existsSync(join(repo, REPLACEMENT))).toBe(false);
  expect(read(CONTRACT)).toBe(before);
});

it("correctedFiles identifies contract corrections and one replacement per dropped contract file", () => {
  const contract = { files: [{ path: TEST }] };
  const newInBranch = (path) => path !== "tests/base.test.js";
  expect(correctedFiles({ byTester: [TEST], drop: [], contract, newInBranch })).toEqual([TEST]);
  expect(correctedFiles({ byTester: [TEST, REPLACEMENT], drop: [TEST], contract, newInBranch })).toEqual([REPLACEMENT]);
  expect(correctedFiles({ byTester: [REPLACEMENT], drop: [], contract, newInBranch })).toBeNull();
  expect(correctedFiles({ byTester: ["tests/base.test.js"], drop: [TEST], contract, newInBranch })).toBeNull();
  expect(correctedFiles({ byTester: [REPLACEMENT], drop: ["tests/not-in-contract.test.js"], contract, newInBranch })).toBeNull();
});

it("confirmCorrection sends the note, criteria and before and after tests to another AI", async () => {
  put(TEST, CORRECTED);
  const result = await confirmCorrection({
    projectDir: repo, base: "main", tester: { provider: "agy" },
    config: { roles: { reviewer: { provider: "codex" }, solomon: { provider: "agy" } } }, logger,
    deps: { assertAgentsAvailable: vi.fn(), createAgent },
    card: { huId: CARD, title: "MARKER_CARD", acceptanceTests: [{ content: "MARKER_CRITERION" }] },
    note: "MARKER_NOTE", corrected: [TEST], drop: [], paths: [TEST], before: () => ORIGINAL,
  });
  expect(result.correction).toMatchObject({ confirmedBy: { provider: "codex" }, reason: "MARKER_CONFIRMED" });
  expect(result.correction.why).toMatch(/no red/i);
  expect(confirmer).toHaveBeenCalledOnce();
  const prompt = confirmer.mock.calls[0][0].prompt;
  expect(prompt).toContain("MARKER_NOTE");
  expect(prompt).toContain("MARKER_CRITERION");
  expect(prompt).toContain(ORIGINAL.trim());
  expect(prompt).toContain(CORRECTED.trim());
});

it("confirmCorrection refuses an answer actually supplied by the tester's AI", async () => {
  confirmer.mockResolvedValue({ ok: true, provider: "agy", output: JSON.stringify({ approved: true, reason: "MARKER_REASON" }) });
  const result = await confirmCorrection({
    projectDir: repo, base: "main", tester: { provider: "agy" },
    config: { roles: { reviewer: { provider: "codex" }, solomon: { provider: "agy" } } }, logger,
    deps: { assertAgentsAvailable: vi.fn(), createAgent },
    card: { huId: CARD, acceptanceTests: [{ content: "MARKER_CRITERION" }] },
    note: "MARKER_NOTE", corrected: [TEST], drop: [], paths: [TEST], before: () => ORIGINAL,
  });
  expect(result.correction).toBeUndefined();
  expect(result.error).toMatch(/tester|other AI/i);
});


it("answeredBy records the reported model and falls back to the requested model only when absent", () => {
  const asked = { provider: "agy", model: "gemini-3-pro" };
  expect(answeredBy({ provider: "agy", model: "claude-sonnet-4-6" }, asked)).toEqual({ provider: "agy", model: "claude-sonnet-4-6" });
  expect(answeredBy({ provider: "agy" }, asked)).toEqual(asked);
});

it("refuses an approving confirmer whose reported model is the tester's model", async () => {
  const agent = vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, provider: "agy", model: "claude-sonnet-4-6", output: JSON.stringify({ approved: true, reason: "MARKER_REASON" }) })) }));
  const result = await confirmCorrection({
    projectDir: repo, base: "main", tester: { provider: "agy", model: "claude-sonnet-4-6" },
    config: { roles: { reviewer: { provider: "agy", model: "gemini-3-pro" }, solomon: { provider: "agy", model: "claude-sonnet-4-6" } } }, logger,
    deps: { assertAgentsAvailable: vi.fn(), createAgent: agent }, card: { huId: CARD, acceptanceTests: [{ content: "MARKER_CRITERION" }] },
    note: "MARKER_NOTE", corrected: [TEST], drop: [], paths: [TEST], before: () => ORIGINAL,
  });
  expect(result.correction).toBeUndefined();
  expect(result.error).toMatch(/tester.s AI/i);
});

it.each(["gemini-3-flash", undefined])("records the actual confirmer model, or requested model when absent: %s", async (reported) => {
  const agent = vi.fn(() => ({ runTask: vi.fn(async () => ({ ok: true, provider: "agy", ...(reported && { model: reported }), output: JSON.stringify({ approved: true, reason: "MARKER_REASON" }) })) }));
  const result = await confirmCorrection({
    projectDir: repo, base: "main", tester: { provider: "agy", model: "claude-sonnet-4-6" },
    config: { roles: { reviewer: { provider: "agy", model: "gemini-3-pro" }, solomon: { provider: "agy", model: "claude-sonnet-4-6" } } }, logger,
    deps: { assertAgentsAvailable: vi.fn(), createAgent: agent }, card: { huId: CARD, acceptanceTests: [{ content: "MARKER_CRITERION" }] },
    note: "MARKER_NOTE", corrected: [TEST], drop: [], paths: [TEST], before: () => ORIGINAL,
  });
  expect(result.correction.confirmedBy).toEqual({ provider: "agy", model: reported ?? "gemini-3-pro" });
});

it.each(["different text", "read error"])("reads the task file once even if a second read would yield %s", async (kind) => {
  const notePath = join(repo, ".karajan/note.md"), originalRead = fs.readFileSync;
  let reads = 0;
  vi.spyOn(fs, "readFileSync").mockImplementation((path, ...args) => {
    if (String(path) === notePath && ++reads > 1) {
      if (kind === "read error") throw new Error("MARKER_SECOND_READ");
      return "MARKER_CHANGED_NOTE";
    }
    return originalRead(path, ...args);
  });
  const result = await run();
  expect(result.ok).toBe(true);
  expect(reads).toBe(1);
  expect(tester.mock.calls[0][0].prompt).toContain("MARKER_NOTE");
  expect(confirmer.mock.calls[0][0].prompt).toContain("MARKER_NOTE");
  expect(confirmer.mock.calls[0][0].prompt).not.toContain("MARKER_CHANGED_NOTE");
});

it("refuses a round when the tester reports the same model family as every confirmer", async () => {
  tester.mockImplementation(async () => { put(TEST, CORRECTED); return { ok: true, provider: "agy", model: "gpt-5.3-codex", output: "done", exitCode: 0 }; });
  const result = await run();
  expect(result.ok).toBe(false);
  expect(`${result.error} ${logs()}`).toMatch(/tester|other AI/i);
  expect(read(TEST)).toBe(ORIGINAL);
  expect(confirmer).not.toHaveBeenCalled();
});


it.each(["link", "parent link", "outside"])("never reads or sends an unsafe corrected path: %s", async (kind) => {
  const outside = mkdtempSync(join(tmpdir(), "kj-marker-outside-"));
  try {
    writeFileSync(join(outside, "external.test.js"), "MARKER_EXTERNAL_CONTENT");
    let path;
    if (kind === "link") { path = "tests/link.test.js"; fs.symlinkSync(join(outside, "external.test.js"), join(repo, path)); }
    else if (kind === "parent link") { path = "linked/external.test.js"; fs.symlinkSync(outside, join(repo, "linked")); }
    else path = `../${outside.split("/").at(-1)}/external.test.js`;
    const { textOnDisk } = await import("../../src/test/refused-run.js");
    const agent = vi.fn();
    const result = await confirmCorrection({ projectDir: repo, base: "main", tester: { provider: "agy" },
      config: { roles: { reviewer: { provider: "codex" } } }, logger,
      deps: { assertAgentsAvailable: vi.fn(), createAgent: agent },
      card: { huId: CARD, acceptanceTests: [{ content: "MARKER_CRITERION" }] },
      note: "MARKER_NOTE", corrected: [path], drop: [], paths: [path], before: () => ORIGINAL });
    expect(textOnDisk(repo, path)).toBeNull();
    expect(result.error).toContain(path);
    expect(agent).not.toHaveBeenCalled();
    expect(JSON.stringify(agent.mock.calls)).not.toContain("MARKER_EXTERNAL_CONTENT");
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

it("refuses a green retry that replaces a contract test with an external symlink and restores it", async () => {
  const outside = mkdtempSync(join(tmpdir(), "kj-marker-outside-"));
  try {
    const external = join(outside, "external.test.js"), before = read(CONTRACT);
    writeFileSync(external, "MARKER_EXTERNAL_CONTENT");
    tester.mockImplementation(async () => { rmSync(join(repo, TEST)); fs.symlinkSync(external, join(repo, TEST)); return { ok: true, provider: "agy", output: "done" }; });
    const runner = vi.fn(({ args, cwd }) => {
      writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "passed", assertionResults: [{ status: "passed" }] }] }));
      return { exitCode: 0, output: "" };
    });
    const result = await run({}, runner);
    expect(result.ok).toBe(false);
    expect(confirmer).not.toHaveBeenCalled();
    expect(fs.lstatSync(join(repo, TEST)).isFile()).toBe(true);
    expect(read(TEST)).toBe(ORIGINAL);
    expect(read(CONTRACT)).toBe(before);
    expect(readFileSync(external, "utf8")).toBe("MARKER_EXTERNAL_CONTENT");
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

it.each(["README.md", "docs/guide.md", "data.json", "package-lock.json", "AGENTS.md", ".gitignore", ".github/workflows/kj-check.yml"])("does not treat committed %s as implementation", async (path) => {
  git("reset", "--soft", "main");
  git("reset");
  rmSync(join(repo, "src/feature.js"));
  put(path, "MARKER_NON_CODE\n");
  git("add", "-A"); git("commit", "-qm", "tests and non-code");
  const before = read(CONTRACT);
  const result = await run();
  expect(result.ok).toBe(false);
  expect(confirmer).not.toHaveBeenCalled();
  expect(read(TEST)).toBe(ORIGINAL);
  expect(read(CONTRACT)).toBe(before);
});

it("accepts a correction when a code change is committed alongside a README", async () => {
  put("README.md", "MARKER_README\n"); git("add", "README.md"); git("commit", "-qm", "docs");
  const result = await run();
  expect(result.ok).toBe(true);
  expect(confirmer).toHaveBeenCalledOnce();
  expect(read(TEST)).toBe(CORRECTED);
});
