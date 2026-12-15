// HU-5709: kj notebook enters .karajan then .karajan/notebooks one at a time, operates on files/locks by bare name from inside, stops on mid-run link swaps, and always restores cwd.
import { execFileSync } from "node:child_process";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { notebookCommand } from "../../src/commands/notebook.js";
import { notebookContractSection } from "../../src/test/notebook-contract.js";

const ORIG_CWD = process.cwd();
const CARD_FILE_RE = /(^|[/\\])HU-7\.(md|lock(\.[^/\\]+)*)$/;
const LOCK_FILE_RE = /(^|[/\\])\.?HU-7\.lock([^/\\]*)$/;
const AGREE = { agree: true, use_cases: [], corner_cases: [], security: [], rules: [] };
const ROLES = {
  coder: { provider: "claude", model: "claude-sonnet-4-6" },
  reviewer: { provider: "codex", model: "gpt-5.4" },
  solomon: { provider: "agy", model: "gemini-3-pro" },
};
const SIGNED_MD = (item) => [
  "# Notebook HU-7: MARKER_CARD_TITLE", "", "## Contract", "", "### Use cases", "", `- ${item}`, "",
  "## Signatures", "", "- coder: claude (claude-sonnet-4-6)", "- reviewer: codex (gpt-5.4)", "- solomon: agy (gemini-3-pro)", "",
].join("\n");

let startDir, repo, outside, backup, moveSeq;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const notebooks = (name = "") => join(repo, ".karajan", "notebooks", name);
const plant = (root, rel, content) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), content); };
const isBareStep = (arg, name) => arg === name || arg === `./${name}`;
const isBareName = (p) => typeof p === "string" && p.length > 0 && p !== "." && p !== ".." && !/[/\\]/.test(p);
const isBareCardOp = (o, dir) => o.cwd === dir && isBareName(o.path) && (o.to === undefined || isBareName(o.to));
const lockFreedByBareNames = (ops) => {
  const renamed = new Set(ops.filter((o) => o.kind === "rename" && o.path === "HU-7.lock" && isBareName(o.to)).map((o) => o.to));
  return ops.some((o) => o.kind === "remove" && (o.path === "HU-7.lock" || renamed.has(o.path)));
};
const isUnder = (dir, root) => dir === root || dir.startsWith(`${root}/`);
const swapWithLink = (targetPath, linkTarget) => { renameSync(targetPath, join(backup, `moved-${moveSeq++}`)); symlinkSync(linkTarget, targetPath); };

function makeDeps({ scripts = null, onTurn = null } = {}) {
  const queues = scripts ? Object.fromEntries(Object.entries(scripts).map(([k, v]) => [k, [...v]])) : null;
  const prompts = [];
  const createAgent = vi.fn((provider) => ({
    reviewTask: vi.fn(async (task) => {
      prompts.push(task.prompt);
      onTurn?.({ provider, turn: prompts.length, prompt: task.prompt });
      return { ok: true, exitCode: 0, provider, output: JSON.stringify(queues?.[provider]?.shift() ?? AGREE) };
    }),
  }));
  return {
    prompts,
    deps: {
      resolveCardContext: vi.fn(async () => ({ huId: "HU-7", title: "MARKER_CARD_TITLE", section: "## Card HU-7 — MARKER_CARD_TITLE", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_CRITERION_1" }], external: false, tier: "standard" })),
      assertAgentsAvailable: vi.fn(async () => {}),
      createAgent,
    },
  };
}

function spyFsOps(pattern, ops, singleMethods) {
  for (const [method, kind] of singleMethods) {
    const real = fs[method].bind(fs);
    vi.spyOn(fs, method).mockImplementation((target, ...rest) => {
      if (typeof target === "string" && pattern.test(target)) ops.push({ kind, method, path: target, cwd: process.cwd() });
      return real(target, ...rest);
    });
  }
  for (const [method, kind] of [["renameSync", "rename"], ["linkSync", "link"]]) {
    const real = fs[method].bind(fs);
    vi.spyOn(fs, method).mockImplementation((from, to) => {
      if ((typeof from === "string" && pattern.test(from)) || (typeof to === "string" && pattern.test(to))) ops.push({ kind, method, path: from, to, cwd: process.cwd() });
      return real(from, to);
    });
  }
}

function traceDirsAndCardOps() {
  const [chdirs, fileOps, realChdir] = [[], [], process.chdir.bind(process)];
  vi.spyOn(process, "chdir").mockImplementation((target) => {
    const before = process.cwd();
    try { const out = realChdir(target); chdirs.push({ arg: target, before, after: process.cwd() }); return out; }
    catch (err) { chdirs.push({ arg: target, before, threw: true }); throw err; }
  });
  spyFsOps(CARD_FILE_RE, fileOps, [["openSync", "open"], ["writeFileSync", "create"], ["readFileSync", "read"], ["rmSync", "remove"], ["unlinkSync", "remove"], ["lstatSync", "stat"], ["statSync", "stat"]]);
  return { chdirs, fileOps };
}

beforeEach(() => {
  [startDir, repo, outside, backup] = ["kj-nb-start-", "kj-nb-repo-", "kj-nb-out-", "kj-nb-bak-"].map((p) => realpathSync(mkdtempSync(join(tmpdir(), p))));
  moveSeq = 0;
  git("init", "-q", "-b", "main");
  process.chdir(startDir);
});

afterEach(() => {
  process.chdir(ORIG_CWD);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  for (const dir of [startDir, repo, outside, backup]) rmSync(dir, { recursive: true, force: true });
});

describe("kj notebook checked-directory traversal (HU-5709)", () => {
  it("enters .karajan then notebooks one at a time, operates on notebook and lock by bare name from inside, and restores cwd", async () => {
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_OLD_NOTEBOOK\n");
    const trace = traceDirsAndCardOps();
    const { deps } = makeDeps({
      scripts: {
        claude: [{ ...AGREE, agree: false, use_cases: ["MARKER_UC_1"], security: ["MARKER_SEC_1"] }, AGREE],
        codex: [{ ...AGREE, agree: false, corner_cases: ["MARKER_CORNER_1"] }, AGREE],
        agy: [{ ...AGREE, agree: false, rules: ["MARKER_RULE_1"] }, AGREE],
      },
    });

    const result = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps });
    const [karajanDir, notebooksDir] = [join(repo, ".karajan"), notebooks()];
    const enteredKarajan = trace.chdirs.filter((c) => c.after === karajanDir);
    const enteredNotebooks = trace.chdirs.filter((c) => c.after === notebooksDir);

    expect(result).toMatchObject({ ok: true, agreed: true, card: "HU-7", path: notebooks("HU-7.md") });
    expect(process.exitCode ?? 0).toBe(0);
    expect(enteredKarajan.length).toBeGreaterThan(0);
    expect(enteredKarajan.every((c) => c.before === repo && isBareStep(c.arg, ".karajan"))).toBe(true);
    expect(enteredNotebooks.length).toBeGreaterThan(0);
    expect(enteredNotebooks.every((c) => c.before === karajanDir && isBareStep(c.arg, "notebooks"))).toBe(true);
    expect(trace.chdirs.some((c) => typeof c.arg === "string" && /\.karajan[/\\]notebooks/.test(c.arg))).toBe(false);
    expect(trace.fileOps.some((o) => (o.kind === "create" || o.kind === "open") && o.path === "HU-7.lock")).toBe(true);
    expect(trace.fileOps.some((o) => o.kind === "remove" && o.path === "HU-7.md")).toBe(true);
    expect(trace.fileOps.some((o) => (o.kind === "open" || o.kind === "create") && o.path === "HU-7.md")).toBe(true);
    expect(lockFreedByBareNames(trace.fileOps)).toBe(true);
    expect(trace.fileOps.every((o) => isBareCardOp(o, notebooksDir))).toBe(true);
    expect(readdirSync(notebooksDir)).toEqual(["HU-7.md"]);
    expect(process.cwd()).toBe(startDir);
  });

  it("reads a signed notebook contract by bare name from inside checked .karajan and notebooks directories and restores cwd", () => {
    plant(repo, ".karajan/notebooks/HU-7.md", SIGNED_MD("MARKER_CONTRACT_UC_1"));
    const trace = traceDirsAndCardOps();
    const section = notebookContractSection({ projectDir: repo, card: { huId: "HU-7", tier: "standard" }, logger: createNoopLoggerWithContext() });
    const [karajanDir, notebooksDir] = [join(repo, ".karajan"), notebooks()];
    const enteredKarajan = trace.chdirs.filter((c) => c.after === karajanDir);
    const enteredNotebooks = trace.chdirs.filter((c) => c.after === notebooksDir);

    expect(section).toContain("MARKER_CONTRACT_UC_1");
    expect(enteredKarajan.length).toBeGreaterThan(0);
    expect(enteredKarajan.every((c) => c.before === repo && isBareStep(c.arg, ".karajan"))).toBe(true);
    expect(enteredNotebooks.length).toBeGreaterThan(0);
    expect(enteredNotebooks.every((c) => c.before === karajanDir && isBareStep(c.arg, "notebooks"))).toBe(true);
    expect(trace.fileOps.some((o) => (o.kind === "read" || o.kind === "open") && o.path === "HU-7.md")).toBe(true);
    expect(trace.fileOps.every((o) => o.path === "HU-7.md" && o.cwd === notebooksDir)).toBe(true);
    expect(process.cwd()).toBe(startDir);
  });

  it.each([
    [".karajan", ".karajan", "notebooks"],
    [".karajan/notebooks", "notebooks", ""],
  ])("stops kj notebook without creating, writing or removing anything outside when %s is swapped for a link right before entering it", async (linkRel, stepName, outSub) => {
    mkdirSync(notebooks(), { recursive: true });
    const [outMd, outLock] = [join(outside, outSub, "HU-7.md"), join(outside, outSub, "HU-7.lock")];
    plant(outside, join(outSub, "HU-7.md"), "MARKER_OUTSIDE_NOTEBOOK\n");
    plant(outside, join(outSub, "HU-7.lock"), "MARKER_OUTSIDE_LOCK\n");
    const outsideBefore = readdirSync(outside, { recursive: true });

    let swapped = false;
    const realChdir = process.chdir.bind(process);
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      if (!swapped && isBareStep(target, stepName)) { swapped = true; swapWithLink(join(repo, linkRel), outside); }
      return realChdir(target);
    });

    const result = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps: makeDeps().deps });

    expect(swapped).toBe(true);
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(readdirSync(outside, { recursive: true })).toEqual(outsideBefore);
    expect(readFileSync(outMd, "utf8")).toBe("MARKER_OUTSIDE_NOTEBOOK\n");
    expect(readFileSync(outLock, "utf8")).toBe("MARKER_OUTSIDE_LOCK\n");
    expect(process.cwd()).toBe(startDir);
  });

  it("checks notebooks after entering .karajan and stops without entering the link target when notebooks is swapped mid-traversal", async () => {
    mkdirSync(notebooks(), { recursive: true });
    plant(outside, "HU-7.md", "MARKER_OUTSIDE_NOTEBOOK\n");
    plant(outside, "HU-7.lock", "MARKER_OUTSIDE_LOCK\n");
    const outsideBefore = readdirSync(outside, { recursive: true });

    let [swapped, enteredOutside] = [false, false];
    const realChdir = process.chdir.bind(process);
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      const out = realChdir(target);
      if (isUnder(process.cwd(), outside)) enteredOutside = true;
      if (!swapped && process.cwd() === join(repo, ".karajan")) { swapped = true; swapWithLink(notebooks(), outside); }
      return out;
    });

    const result = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps: makeDeps().deps });

    expect(swapped).toBe(true);
    expect(enteredOutside).toBe(false);
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(readdirSync(outside, { recursive: true })).toEqual(outsideBefore);
    expect(readFileSync(join(outside, "HU-7.md"), "utf8")).toBe("MARKER_OUTSIDE_NOTEBOOK\n");
    expect(readFileSync(join(outside, "HU-7.lock"), "utf8")).toBe("MARKER_OUTSIDE_LOCK\n");
    expect(process.cwd()).toBe(startDir);
  });

  it.each([
    [".karajan", "notebooks"],
    [".karajan/notebooks", ""],
  ])("stops without reading, writing or removing anything outside when %s is swapped for a link while kj notebook debates", async (linkRel, outSub) => {
    const [outMd, outLock] = [join(outside, outSub, "HU-7.md"), join(outside, outSub, "HU-7.lock")];
    plant(outside, join(outSub, "HU-7.md"), "MARKER_OUTSIDE_NOTEBOOK\n");
    plant(outside, join(outSub, "HU-7.lock"), "MARKER_OUTSIDE_LOCK\n");

    let swapped = false;
    const { deps, prompts } = makeDeps({ onTurn: ({ turn }) => { if (turn === 1 && !swapped) { swapped = true; swapWithLink(join(repo, linkRel), outside); } } });
    const outcome = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps })
      .then((result) => ({ ok: Boolean(result?.ok), threw: false, result }), (err) => ({ ok: false, threw: true, error: err.message }));

    expect(swapped).toBe(true);
    expect(outcome.ok).toBe(false);
    expect(outcome.threw || process.exitCode === 1).toBe(true);
    expect(prompts.every((p) => !p.includes("MARKER_OUTSIDE_NOTEBOOK"))).toBe(true);
    expect(existsSync(outLock)).toBe(true);
    expect(readFileSync(outLock, "utf8")).toBe("MARKER_OUTSIDE_LOCK\n");
    expect(readFileSync(outMd, "utf8")).toBe("MARKER_OUTSIDE_NOTEBOOK\n");
    expect(process.cwd()).toBe(startDir);
  });

  it.each([
    [".karajan", ".karajan", "notebooks"],
    [".karajan/notebooks", "notebooks", ""],
  ])("stops notebook contract reading without reading or writing outside when %s is swapped for a link mid-traversal", (linkRel, stepName, outSub) => {
    plant(repo, ".karajan/notebooks/HU-7.md", SIGNED_MD("MARKER_LOCAL_UC"));
    plant(outside, join(outSub, "HU-7.md"), SIGNED_MD("MARKER_OUTSIDE_CONTRACT"));
    const outsideBefore = readdirSync(outside, { recursive: true });

    let swapped = false;
    const [outsideReads, realChdir] = [[], process.chdir.bind(process)];
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      if (!swapped && isBareStep(target, stepName)) { swapped = true; swapWithLink(join(repo, linkRel), outside); }
      return realChdir(target);
    });
    for (const method of ["readFileSync", "openSync"]) {
      const real = fs[method].bind(fs);
      vi.spyOn(fs, method).mockImplementation((target, ...rest) => {
        if (typeof target === "string" && target.endsWith("HU-7.md") && isUnder(process.cwd(), outside)) outsideReads.push({ method, target });
        return real(target, ...rest);
      });
    }

    const logger = createNoopLoggerWithContext();
    const section = notebookContractSection({ projectDir: repo, card: { huId: "HU-7", tier: "standard" }, logger });

    expect(swapped).toBe(true);
    expect(section).toBeNull();
    expect(outsideReads).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(readdirSync(outside, { recursive: true })).toEqual(outsideBefore);
    expect(process.cwd()).toBe(startDir);
  });

  it("removes the lock by bare name from inside .karajan/notebooks and restores cwd when opening the notebook fails", async () => {
    mkdirSync(notebooks(), { recursive: true });
    const [notebooksDir, lockOps, realOpen] = [notebooks(), [], fs.openSync.bind(fs)];
    vi.spyOn(fs, "openSync").mockImplementation((target, ...rest) => {
      if (typeof target === "string" && /(^|[/\\])HU-7\.md$/.test(target)) throw Object.assign(new Error("EACCES: cannot open notebook"), { code: "EACCES" });
      return realOpen(target, ...rest);
    });
    spyFsOps(LOCK_FILE_RE, lockOps, [["rmSync", "remove"], ["unlinkSync", "remove"], ["lstatSync", "stat"], ["statSync", "stat"]]);

    const result = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps: makeDeps().deps });

    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(lockOps.length).toBeGreaterThan(0);
    expect(lockFreedByBareNames(lockOps)).toBe(true);
    expect(lockOps.every((r) => isBareCardOp(r, notebooksDir))).toBe(true);
    expect(readdirSync(notebooksDir).filter((name) => LOCK_FILE_RE.test(name))).toEqual([]);
    expect(process.cwd()).toBe(startDir);
  });

  it("restores cwd on held-lock and pre-existing-link failures without entering the link target", async () => {
    plant(repo, ".karajan/notebooks/HU-7.lock", "99999\n");
    const { deps } = makeDeps();
    const held = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps });
    const cwdAfterHeld = process.cwd();

    rmSync(join(repo, ".karajan"), { recursive: true, force: true });
    plant(outside, "notebooks/HU-7.md", SIGNED_MD("MARKER_OUTSIDE_CONTRACT"));
    symlinkSync(outside, join(repo, ".karajan"));

    let enteredOutside = false;
    const realChdir = process.chdir.bind(process);
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      const out = realChdir(target);
      if (isUnder(process.cwd(), outside)) enteredOutside = true;
      return out;
    });

    const linkedWrite = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps });
    const cwdAfterLinkedWrite = process.cwd();
    const linkedRead = notebookContractSection({ projectDir: repo, card: { huId: "HU-7", tier: "standard" }, logger: createNoopLoggerWithContext() });
    const cwdAfterLinkedRead = process.cwd();

    expect(held.ok).toBe(false);
    expect(cwdAfterHeld).toBe(startDir);
    expect(linkedWrite.ok).toBe(false);
    expect(linkedRead).toBeNull();
    expect(enteredOutside).toBe(false);
    expect(cwdAfterLinkedWrite).toBe(startDir);
    expect(cwdAfterLinkedRead).toBe(startDir);
  });

  it("keeps kj notebook and contract reading working as today on a fresh project when nothing is swapped", async () => {
    const { deps } = makeDeps({
      scripts: {
        claude: [{ ...AGREE, agree: false, use_cases: ["MARKER_FRESH_UC"] }, AGREE],
        codex: [{ ...AGREE, agree: false, security: ["MARKER_FRESH_SEC"] }, AGREE],
        agy: [{ ...AGREE, agree: false, rules: ["MARKER_FRESH_RULE"] }, AGREE],
      },
    });

    const result = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger: createNoopLoggerWithContext(), flags: { card: "HU-7" }, deps });
    const cwdAfterWrite = process.cwd();
    const md = readFileSync(notebooks("HU-7.md"), "utf8");
    const section = notebookContractSection({ projectDir: repo, card: { huId: "HU-7", tier: "standard" }, logger: createNoopLoggerWithContext() });

    expect(result).toMatchObject({ ok: true, agreed: true, card: "HU-7", path: notebooks("HU-7.md") });
    expect(process.exitCode ?? 0).toBe(0);
    expect(readdirSync(notebooks())).toEqual(["HU-7.md"]);
    expect(md).toContain("## Contract");
    expect(md).toContain("## Signatures");
    expect(md).toContain("MARKER_FRESH_UC");
    expect(section).toContain("MARKER_FRESH_UC");
    expect(section).toContain("MARKER_FRESH_SEC");
    expect(section).toContain("MARKER_FRESH_RULE");
    expect(cwdAfterWrite).toBe(startDir);
    expect(process.cwd()).toBe(startDir);
  });

  it.each([
    ["notebooks is replaced", false, ["HU-7.lock"], () => {
      renameSync(notebooks(), join(backup, "notebooks-moved"));
      plant(repo, ".karajan/notebooks/HU-7.lock", "MARKER_OTHER_RUN_LOCK\n");
    }],
    ["HU-7.lock is replaced in place", true, ["HU-7.lock", "HU-7.md"], () => {
      rmSync(notebooks("HU-7.lock"));
      writeFileSync(notebooks("HU-7.lock"), "MARKER_OTHER_RUN_LOCK\n");
    }],
  ])("leaves another run's lock untouched and reports the lock change when %s during the debate", async (_label, sameDir, expectedEntries, replace) => {
    const lockMutations = [];
    spyFsOps(LOCK_FILE_RE, lockMutations, [["unlinkSync", "remove"], ["rmSync", "remove"]]);
    let [swapped, dirBefore] = [false, null];
    const { deps } = makeDeps({
      onTurn: ({ turn }) => {
        if (turn === 1 && !swapped) {
          swapped = true;
          dirBefore = fs.statSync(notebooks(), { bigint: true });
          replace();
          lockMutations.length = 0;
        }
      },
    });
    const logger = createNoopLoggerWithContext();

    const outcome = await notebookCommand({ config: { projectDir: repo, roles: ROLES }, logger, flags: { card: "HU-7" }, deps })
      .then((result) => ({ ok: Boolean(result?.ok), threw: false, result }), (err) => ({ ok: false, threw: true, error: err.message }));
    const errorText = [outcome.error, outcome.result?.error, ...logger.error.mock.calls.flat()].filter(Boolean).join("\n");
    const dirAfter = fs.statSync(notebooks(), { bigint: true });

    expect(swapped).toBe(true);
    expect(dirAfter.dev === dirBefore.dev && dirAfter.ino === dirBefore.ino).toBe(sameDir);
    expect(outcome.ok).toBe(false);
    expect(outcome.threw || process.exitCode === 1).toBe(true);
    expect(outcome.threw || logger.error.mock.calls.length > 0).toBe(true);
    expect(errorText).toMatch(/lock/i);
    expect(errorText).toMatch(/chang|replac|mov|different|not the (lock|dir)|mismatch|untouched/i);
    expect(lockMutations).toEqual([]);
    expect(existsSync(notebooks("HU-7.lock"))).toBe(true);
    expect(readFileSync(notebooks("HU-7.lock"), "utf8")).toBe("MARKER_OTHER_RUN_LOCK\n");
    expect(readdirSync(notebooks()).toSorted()).toEqual(expectedEntries);
    expect(process.cwd()).toBe(startDir);
  });
});
