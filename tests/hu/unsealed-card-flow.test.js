// HU-6213: an unsealed kj install leaves seal-only files (.github/workflows/kj-*.yml, .karajan/hooks/*) pending;
// card flow and kj next treat untouched kj-written seal-only files as unsealed install state, not card work,
// while hand edits or project files count as card work and the governance gate still blocks all seal-only files.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { hardenCommand } from "../../src/commands/harden.js";
import { nextCommand } from "../../src/commands/next.js";
import { policyCommand } from "../../src/commands/policy.js";
import { cardState } from "../../src/hu/card-flow.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { isKjOwnFile, pendingSeal, recordPendingSeal, withoutPendingSeal } from "../../src/harden/pending-seal.js";

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const FETCH_OK = async () => ({ ok: true, json: async () => ({ versions: { [PKG_VERSION]: {} } }) });

let root, dir, home, logger;

const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const git = (...args) => gitIn(dir, ...args);

const runNext = async (card = "HU-7") => {
  const out = [];
  const res = await nextCommand({ config: { projectDir: dir }, flags: { card, base: "main" }, log: (line) => out.push(line) });
  return { res, text: out.join("\n") };
};

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6213-flow-")));
  dir = path.join(root, "repo"); home = path.join(root, "home");
  for (const d of [dir, home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nreviewer: codex\n");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("ATRIL_USER_ROOT", path.join(root, "no-atril"));
  vi.stubGlobal("fetch", vi.fn(FETCH_OK));
  logger = createNoopLoggerWithContext();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "tester"); git("config", "user.email", "tester@example.com");
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"hu6213-demo","private":true,"scripts":{"test":"vitest run"}}\n');
  git("add", "package.json"); git("commit", "-qm", "chore: seed"); git("checkout", "-qb", "chore/kj-contract");
  await hardenCommand({ projectDir: dir, profile: "standard", guidelines: false, fetchFn: FETCH_OK, contractReview: async () => ({ status: "unavailable" }), logger });
  git("branch", "-f", "main", "HEAD"); git("checkout", "-qb", "feat/HU-7-marker");
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });

describe("HU-6213: unsealed kj-written seal-only files in card flow and governance gate", () => {
  it("treats a card with only kj-written seal-only files pending as new and proposes kj test without staging them", async () => {
    expect(fs.existsSync(path.join(dir, ".github/workflows/kj-quality.yml"))).toBe(true);
    expect(fs.existsSync(path.join(dir, ".karajan/hooks/pre-commit"))).toBe(true);

    const state = await cardState({ projectDir: dir, cardId: "HU-7", base: "main" });
    expect(state).toBe("new");

    const gate = await assertStep({ projectDir: dir, cardId: "HU-7", step: "test", base: "main" });
    expect(gate).toMatchObject({ legal: true, state: "new", step: "test", next: "test" });

    const { res, text } = await runNext();
    expect(res).toMatchObject({ state: "new", step: "test", command: "kj test --card HU-7" });
    expect(res.before).toBeUndefined();
    expect(text).toContain("kj test --card HU-7");
    expect(text).not.toContain("git --literal-pathspecs add");
    expect(text).not.toContain("kj review --staged");
    expect(text).not.toContain(".github/workflows/kj-");
  });

  it("counts a project file next to kj-written seal-only files as code_written and never stages seal-only files", async () => {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/feature.js"), "export const MARKER_FEATURE = 1;\n");

    expect(await cardState({ projectDir: dir, cardId: "HU-7", base: "main" })).toBe("code_written");
    const { res, text } = await runNext();
    expect(res).toMatchObject({ state: "code_written", step: "review", before: "git --literal-pathspecs add -- 'src/feature.js'" });
    expect(text).not.toContain(".github/workflows/kj-");
    expect(text).not.toContain(".karajan/hooks/");
  });

  it("counts a hand-edited seal-only file as card work and governance gate still blocks seal-only files", async () => {
    const editedWf = path.join(dir, ".github/workflows/kj-quality.yml");
    fs.appendFileSync(editedWf, "# MARKER_HAND_EDIT\n");

    expect(await cardState({ projectDir: dir, cardId: "HU-7", base: "main" })).toBe("code_written");
    const { res } = await runNext();
    expect(res.before).toContain(".github/workflows/kj-quality.yml");
    expect(res.before).not.toContain(".github/workflows/kj-no-ai-attribution.yml");

    git("add", ".github/workflows/kj-quality.yml");
    expect(await policyCommand({ action: "check", config: { projectDir: dir }, flags: { strict: true }, logger })).toBe(2);
    git("reset", "-q");

    git("add", "-f", ".github/workflows/kj-no-ai-attribution.yml", ".karajan/hooks/pre-commit");
    expect(await policyCommand({ action: "check", config: { projectDir: dir }, flags: { strict: true }, logger })).toBe(2);
  });

  it("counts a seal-only file when edited or deleted in the index even if kj bytes stay on disk", async () => {
    const wfRel = ".github/workflows/kj-quality.yml";
    const wfBytes = fs.readFileSync(path.join(dir, wfRel));
    fs.writeFileSync(path.join(dir, wfRel), `${wfBytes}# MARKER_STAGED_EDIT\n`);
    git("add", wfRel); fs.writeFileSync(path.join(dir, wfRel), wfBytes);
    expect(withoutPendingSeal(dir, [wfRel])).toEqual([wfRel]);
    expect(await cardState({ projectDir: dir, cardId: "HU-7", base: "main" })).not.toBe("new");

    const noAiRel = ".github/workflows/kj-no-ai-attribution.yml";
    const noAiBytes = fs.readFileSync(path.join(dir, noAiRel));
    git("reset", "-q"); git("add", noAiRel);
    git("branch", "-f", "main", git("commit-tree", git("write-tree").trim(), "-p", "main", "-m", "chore: seed seal").trim());
    git("reset", "--soft", "main"); git("rm", "-qf", noAiRel);
    fs.writeFileSync(path.join(dir, noAiRel), noAiBytes);
    expect(pendingSeal(dir)).not.toContain(noAiRel);
    expect(withoutPendingSeal(dir, [noAiRel])).toEqual([noAiRel]);
    expect(await cardState({ projectDir: dir, cardId: "HU-7", base: "main" })).not.toBe("new");
  });

  it("treats chmod 644 on .karajan/hooks/pre-commit with core.fileMode true as a change by hand on disk and in the index", () => {
    const hookRel = ".karajan/hooks/pre-commit";
    const hookPath = path.join(dir, hookRel);
    git("config", "core.fileMode", "true");
    fs.chmodSync(hookPath, 0o644);
    expect(pendingSeal(dir)).not.toContain(hookRel);
    expect(withoutPendingSeal(dir, [hookRel])).toEqual([hookRel]);

    git("add", hookRel);
    fs.chmodSync(hookPath, 0o755);
    expect(pendingSeal(dir)).not.toContain(hookRel);
    expect(withoutPendingSeal(dir, [hookRel])).toEqual([hookRel]);
  });

  it("isKjOwnFile identifies unsealed .karajan files and excludes sealed or project files", () => {
    expect(isKjOwnFile(".karajan/review-rules.md")).toBe(true);
    expect(isKjOwnFile(".karajan/hooks/pre-commit")).toBe(false);
    expect(isKjOwnFile(".karajan/policy.yml")).toBe(false);
    expect(isKjOwnFile(".github/workflows/kj-quality.yml")).toBe(false);
    expect(isKjOwnFile("src/feature.js")).toBe(false);
  });

  it("lists an untracked recorded seal-only file by its project-relative path when projectDir is a subfolder", () => {
    const mono = path.join(root, "mono"), app = path.join(mono, "app"), wfRel = ".github/workflows/kj-quality.yml";
    fs.mkdirSync(path.join(app, ".github/workflows"), { recursive: true });
    gitIn(mono, "init", "-q", "-b", "main");
    gitIn(mono, "config", "user.name", "tester"); gitIn(mono, "config", "user.email", "tester@example.com");
    gitIn(mono, "commit", "--allow-empty", "-qm", "chore: seed");
    fs.writeFileSync(path.join(app, wfRel), "name: MARKER_MONO\n");
    recordPendingSeal(app, [wfRel]);
    expect(pendingSeal(app)).toEqual([wfRel]);
  });
});
