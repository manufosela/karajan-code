import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { removeFolder } from "../_helpers/remove-folder.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { recordPendingSeal } from "../../src/harden/pending-seal.js";
import { nextCommand } from "../../src/commands/next.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));
const { createAgent } = await import("../../src/agents/index.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { reviewGateCommand } = await import("../../src/commands/review-gate.js");

const card = "HU-6430", adr = ".karajan/adrs/0001-example.md", src = "src/feature.js", test = "tests/feature.test.js";
let root, dir, cwd, exitCode, oldPlans, coder, launch, printed;
const put = (file, text) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const staged = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
const cfg = () => ({ projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false }, roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } } });
const run = () => codeCommand({ task: null, config: cfg(), logger: createNoopLoggerWithContext(), flags: { card, cycle: true }, deps: { launch } });
const events = () => readCardEvents(dir, card);

beforeEach(async () => {
  vi.clearAllMocks(); cwd = process.cwd(); exitCode = process.exitCode; oldPlans = process.env.KJ_PLANS_DIR; process.exitCode = 0;
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6430-cycle-"))); dir = path.join(root, "repo"); fs.mkdirSync(dir);
  process.env.KJ_PLANS_DIR = path.join(root, "plans");
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/*\n!.karajan/adrs/\n");
  put("package.json", '{"devDependencies":{"vitest":"^4"}}\n');
  put(src, "export const MARKER_BASE = 1;\n"); put(adr, "MARKER_ADR_BASE\n");
  put(".karajan/hooks/pre-commit", "MARKER_HOOK_BASE\n");
  put(".karajan/policy.yml", "sealed_files:\n  - .karajan/custom-sealed.md\n");
  put(".karajan/rules.yml", "rules: []\n"); put(".karajan/supervisor-signers.json", "{}\n"); put(".karajan/custom-sealed.md", "MARKER_SEALED_BASE\n");
  git("add", "-A"); git("add", "-f", ".karajan/hooks/pre-commit", ".karajan/policy.yml", ".karajan/rules.yml", ".karajan/supervisor-signers.json", ".karajan/custom-sealed.md");
  git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6430-shared"); process.chdir(dir);
  await savePlan(dir, { planId: "p-6430", version: 2, hus: [{ id: "hu_6430", short_id: card, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  const body = "import { expect, it } from 'vitest';\nit('MARKER_TEST', () => { expect(false).toBe(true); });\n";
  put(test, body); put(`.karajan/harness/test-contract/${card}.json`, JSON.stringify({ card, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini", files: [{ path: test, sha256: createHash("sha256").update(body).digest("hex") }], red: "verified", at: "2026-12-20T00:00:00.000Z" }));
  seedRagLedger(dir, [src, test, adr]);
  coder = async () => {}; launch = vi.fn(async () => ({ ok: true })); printed = [];
  createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => { await coder(); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }) }));
  vi.spyOn(console, "log").mockImplementation((m) => printed.push(String(m)));
  vi.spyOn(console, "warn").mockImplementation((m) => printed.push(String(m)));
  vi.spyOn(console, "error").mockImplementation((m) => printed.push(String(m)));
});
afterEach(() => { process.chdir(cwd); process.exitCode = exitCode; if (oldPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = oldPlans; vi.restoreAllMocks(); removeFolder(root); });

it("stages the coder's source and tracked ADR and launches the next step", async () => {
  coder = async () => { put(src, "MARKER_CODE_EDIT\n"); put(adr, "MARKER_ADR_EDIT\n"); }; await run();
  expect(staged()).toEqual(expect.arrayContaining([src, adr]));
  expect(git("diff", "--cached")).toContain("MARKER_ADR_EDIT");
  expect(launch).toHaveBeenCalled();
});
it("stages a newly shared ADR written alongside source", async () => {
  const added = ".karajan/adrs/0002-new.md";
  coder = async () => { put(src, "MARKER_CODE_EDIT\n"); put(added, "MARKER_NEW_ADR\n"); }; await run();
  expect(staged()).toEqual(expect.arrayContaining([src, added])); expect(launch).toHaveBeenCalled();
});
it("counts an ADR-only edit as coder work", async () => {
  coder = async () => put(adr, "MARKER_ADR_ONLY\n"); await run();
  expect(staged()).toContain(adr); expect(launch).toHaveBeenCalled();
  expect(JSON.stringify(events()) + printed.join("\n")).not.toContain("the coder changed no file in the tree");
});
it("continues when the coder changes only the executable bit of a pending workflow with core.fileMode disabled", async () => {
  const file = ".github/workflows/kj-quality.yml";
  git("config", "core.fileMode", "false"); put(file, "MARKER_PENDING_WORKFLOW\n");
  fs.chmodSync(path.join(dir, file), 0o644); recordPendingSeal(dir, [file]);
  coder = async () => fs.chmodSync(path.join(dir, file), 0o755); await run();
  expect(JSON.stringify(events()) + printed.join("\n")).not.toContain("the coder changed no file in the tree");
  expect(git("ls-files", "--stage", "--", file).trim()).toMatch(/^100755 /);
  expect(launch).toHaveBeenCalled();
});
it("stages a committed 0644 contract file as 100755 with the same blob as HEAD when the coder only chmods it under core.fileMode false", async () => {
  const file = "AGENTS.md";
  put(file, "MARKER_AGENTS_BASE\n");
  fs.chmodSync(path.join(dir, file), 0o644);
  git("add", file); git("commit", "-qm", "commit agents 0644");
  git("config", "core.fileMode", "false");
  coder = async () => fs.chmodSync(path.join(dir, file), 0o755);
  await run();
  expect(git("diff", "--cached", "--raw", "--", file).trim()).toMatch(/^:100644 100755 ([0-9a-f]+) \1 M\tAGENTS\.md$/);
  expect(launch).toHaveBeenCalled();
});
it("stages a committed 0755 contract file as 100644 when the coder chmods it to 0644 under core.fileMode false", async () => {
  const file = "AGENTS.md";
  put(file, "MARKER_AGENTS_EXEC\n");
  fs.chmodSync(path.join(dir, file), 0o755);
  git("add", "--chmod=+x", file); git("commit", "-qm", "commit agents 0755");
  git("config", "core.fileMode", "false");
  coder = async () => fs.chmodSync(path.join(dir, file), 0o644);
  await run();
  expect(git("diff", "--cached", "--raw", "--", file).trim()).toMatch(/^:100755 100644 ([0-9a-f]+) \1 M\tAGENTS\.md$/);
  expect(launch).toHaveBeenCalled();
});
it("stages a normal src file with changed content and bit as 100644 under core.fileMode false", async () => {
  git("config", "core.fileMode", "false");
  coder = async () => {
    put(src, "export const MARKER_SRC_EDIT = 2;\n");
    fs.chmodSync(path.join(dir, src), 0o755);
  };
  await run();
  expect(git("show", `:${src}`)).toBe("export const MARKER_SRC_EDIT = 2;\n");
  expect(git("ls-files", "--stage", "--", src).trim()).toMatch(/^100644 /);
  expect(launch).toHaveBeenCalled();
});
it("reports protected files when the coder replaces .karajan with a regular file", async () => {
  coder = async () => { fs.rmSync(path.join(dir, ".karajan"), { recursive: true }); put(".karajan", "MARKER_REPLACEMENT\n"); };
  const error = await run().then(() => null, (err) => err);
  expect(error).toBeInstanceOf(Error);
  expect(error?.message).toMatch(/only.*(person|human).*(seal|approv)/i);
  expect(error?.message).toContain(".karajan/hooks/pre-commit");
  expect(error?.message).toContain(".karajan/policy.yml");
  expect(staged()).toEqual([]); expect(launch).not.toHaveBeenCalled();
});
it.each([".karajan/hooks/pre-commit", ".karajan/policy.yml", ".karajan/rules.yml", ".karajan/supervisor-signers.json", ".karajan/custom-sealed.md"])("stops before launching another step when the coder changes %s", async (file) => {
  coder = async () => { put(src, "MARKER_CODE_EDIT\n"); put(file, "MARKER_SEALED_EDIT\n"); }; await run();
  const last = events().at(-1);
  expect(last?.stop).toBeTruthy(); expect(last?.reason).toContain(file); expect(last?.reason).toMatch(/only.*(person|human).*(seal|approv)/i);
  expect(staged()).not.toContain(file); expect(launch).not.toHaveBeenCalled();
});
it("stops when the coder deletes a hook", async () => {
  const file = ".karajan/hooks/pre-commit";
  coder = async () => { put(src, "MARKER_CODE_EDIT\n"); fs.unlinkSync(path.join(dir, file)); }; await run();
  const last = events().at(-1);
  expect(last?.stop).toBeTruthy(); expect(last?.reason).toContain(file); expect(last?.reason).toMatch(/only.*(person|human).*(seal|approv)/i);
  expect(staged()).not.toContain(file); expect(launch).not.toHaveBeenCalled();
});
it("stops when the coder stages a hook edit and restores its working copy", async () => {
  const file = ".karajan/hooks/pre-commit";
  coder = async () => { put(src, "MARKER_CODE_EDIT\n"); put(file, "MARKER_HOOK_INDEX\n"); git("add", "-f", file); git("restore", "--source=HEAD", "--worktree", file); }; await run();
  expect(events().at(-1)?.stop).toBeTruthy();
  expect(JSON.stringify(events()) + printed.join("\n")).toContain(file);
  expect(JSON.stringify(events()) + printed.join("\n")).toMatch(/only.*(person|human).*(seal|approv)/i);
  expect(launch).not.toHaveBeenCalled();
});
it("leaves untouched pending seal files unstaged and continues", async () => {
  const file = ".karajan/hooks/pre-commit"; put(file, "MARKER_PENDING_SEAL\n"); recordPendingSeal(dir, [file]);
  coder = async () => put(src, "MARKER_CODE_EDIT\n"); await run();
  expect(staged()).toContain(src); expect(staged()).not.toContain(file); expect(launch).toHaveBeenCalled();
});
it("stops before review and names a pre-existing unstaged ADR edit", async () => {
  put(adr, "MARKER_PRIOR_EDIT\n"); coder = async () => put(src, "MARKER_CODE_EDIT\n"); await run();
  expect(staged()).not.toContain(adr); expect(launch).not.toHaveBeenCalled();
  expect(events().at(-1)?.stop).toBeTruthy(); expect(JSON.stringify(events()) + printed.join("\n")).toContain(adr);
});
it("kj next names an unstaged tracked ADR when code is written", async () => {
  put(src, "MARKER_CODE_EDIT\n"); put(adr, "MARKER_PRIOR_EDIT\n"); const out = [];
  const result = await nextCommand({ config: { projectDir: dir }, flags: { card, base: "main" }, log: (line) => out.push(line) });
  expect(result.step).toBe("review"); expect(JSON.stringify(result) + out.join("\n")).toContain(adr);
});
it("stops when the coder commits a hook edit, restores it in a second commit, and edits code", async () => {
  const file = ".karajan/hooks/pre-commit";
  coder = async () => {
    put(file, "MARKER_HOOK_COMMIT\n"); git("add", "-f", file); git("commit", "-qm", "hook edit");
    git("restore", "--source=HEAD^", "--staged", "--worktree", file); git("commit", "-qm", "restore hook");
    put(src, "MARKER_CODE_EDIT\n");
  };
  await run();
  const last = events().at(-1);
  expect(last?.stop).toBeTruthy();
  expect(last?.reason).toContain(file);
  expect(last?.reason).toMatch(/only.*(person|human).*(seal|approv)/i);
  expect(staged()).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
});
it("stages a new file re-included by the repository .gitignore under .karajan/* and continues", async () => {
  put(".gitignore", ".karajan/*\n!.karajan/adrs/\n!.karajan/team-docs/\n");
  git("add", ".gitignore"); git("commit", "-qm", "share team-docs");
  const doc = ".karajan/team-docs/guide.md";
  coder = async () => put(doc, "MARKER_TEAM_DOC\n");
  await run();
  expect(staged()).toContain(doc);
  expect(launch).toHaveBeenCalled();
});
it("kj review --staged names an unstaged tracked ADR once before card-first rejects and does not launch the reviewer", async () => {
  await savePlan(dir, { planId: "p-6430", version: 2, hus: [{ id: "hu_6430", short_id: card, title: "MARKER_CARD", status: "done", acceptance_criteria: ["Given MARKER_AC"] }] });
  put(src, "MARKER_CODE_EDIT\n"); git("add", src);
  put(adr, "MARKER_ADR_UNSTAGED\n");
  const res = await reviewGateCommand({ config: cfg(), logger: createNoopLoggerWithContext(), flags: { staged: true } });
  const out = printed.join("\n");
  expect(res.verdict).toBe("rejected");
  expect(res.reviewer).toBe("card-first");
  expect(out.match(new RegExp(adr.replaceAll(".", "\\."), "g"))).toHaveLength(1);
  expect(out.indexOf(adr)).toBeLessThan(out.indexOf("card-first gate"));
  expect(createAgent).not.toHaveBeenCalled();
});
