import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { huCommand } from "../../src/commands/hu.js";
import { addFromRequest } from "../../src/commands/hu-from.js";
import { CODER_INHERITED_ROLES } from "../../src/config/role-resolver.js";
import { OPTIONAL_CAPABILITY_VALUES } from "../../packages/story-contract/src/story-contract.js";
import { createGithubManager } from "../../packages/board-github/src/manager.js";
import { createLinearManager } from "../../packages/board-linear/src/manager.js";

let dir;
let requestFile;
let runRole;
let create;
let deps;
const card = (title = "Add a clear label") => ({
  title, story: { as: "a reader", want: "a clear label", so: "I understand" },
  criteria: [{ given: "a page", when: "I read it", then: "the label is clear" }],
  tier: "standard", tierReason: "one view", taskType: "sw", estimate: 3,
});
const answer = (value) => ({ output: JSON.stringify(value), provider: "codex", model: "MARKER_MODEL" });
const add = (flags = {}, args = []) => huCommand({ config: { projectDir: dir }, action: "add", args, flags: { from: requestFile, json: true, ...flags }, deps });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-from-"));
  requestFile = path.join(dir, "request.txt");
  fs.writeFileSync(requestFile, "MARKER_REQUEST\nMARKER_DECISION\nhttps://example.test/MARKER_LINK");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  runRole = vi.fn(async () => answer({ cards: [card()] }));
  create = vi.fn(async ({ title }) => ({ short_id: "HU-42", title, status: "pending" }));
  deps = {
    boardConfig: async () => ({ backend: "github", repo: "example/project" }),
    manager: { capabilities: { tier: true, taskType: true, story: true }, list: async () => [], create },
    writeMirror: async () => {}, runRole,
    resolveRagContext: async () => "MARKER_RAG",
    collectAcceptedAdrs: async () => "MARKER_ADR",
    pinGhIdentity: () => {},
  };
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("kj hu add --from", () => {
  it.each([
    [{}, ["A title"], /title/i], [{ ac: ["criterion"] }, [], /--ac/], [{ criteria: ["criterion"] }, [], /--criteria/],
    [{ tier: "standard" }, [], /--tier/], [{ tierReason: "reason" }, [], /--tier-reason/], [{ taskType: "sw" }, [], /--task-type/],
    [{ id: "HU-X" }, [], /--id/], [{ tests: ["npm test"] }, [], /--tests/], [{ scope: "src/" }, [], /--scope/],
    [{ id: "HU-X", tests: ["npm test"], scope: "src/" }, [], /(?=.*--id)(?=.*--tests)(?=.*--scope)/s],
  ])("rejects role-owned inputs before running the agent or writing %#", async (flags, args, flag) => {
    const err = await add(flags, args).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/--from/i);
    expect(err.message).toMatch(flag);
    expect(runRole).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each(["empty", "missing"])("rejects a %s request naming its path before running an agent", async (kind) => {
    if (kind === "empty") fs.writeFileSync(requestFile, " \n");
    else fs.unlinkSync(requestFile);
    await expect(add()).rejects.toThrow(requestFile);
    expect(runRole).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a card with the role's story, criterion, estimate, attribution and single ref", async () => {
    await add({ ref: "MARKER_REF" });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Add a clear label", ref: "MARKER_REF", acceptanceCriteria: ["Given a page, when I read it, then the label is clear"],
      story: card().story, estimate: 3, writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_MODEL" }, taskType: "sw",
    }));
  });

  it("refuses a ref for a split before creating either card", async () => {
    runRole.mockResolvedValue(answer({ cards: [card("First part"), card("Second part")] }));
    await expect(add({ ref: "MARKER_REF" })).rejects.toThrow(/ref/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("returns questions without creating a card", async () => {
    runRole.mockResolvedValue(answer({ questions: ["MARKER_QUESTION?"] }));
    const result = await add();
    expect(result).toMatchObject({ questions: ["MARKER_QUESTION?"] });
    expect(create).not.toHaveBeenCalled();
  });

  it("stops creation and names files changed by the role", async () => {
    runRole.mockImplementation(async () => { fs.writeFileSync(path.join(dir, "MARKER_CHANGED"), "changed"); return answer({ cards: [card()] }); });
    await expect(add()).rejects.toThrow(/MARKER_CHANGED/);
    expect(create).not.toHaveBeenCalled();
  });

  it("stops creation and names a tracked script whose executable bit was flipped by the role", async () => {
    const script = path.join(dir, "MARKER_SCRIPT.sh");
    fs.writeFileSync(script, "#!/bin/sh\necho ok\n");
    fs.chmodSync(script, 0o755);
    const git = (...gitArgs) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...gitArgs], { env: isolatedGitEnv() });
    git("init", "-q");
    git("add", "MARKER_SCRIPT.sh");
    git("commit", "-qm", "init");
    const before = fs.statSync(script);

    runRole.mockImplementation(async () => {
      fs.chmodSync(script, 0o644);
      return answer({ cards: [card()] });
    });

    await expect(add()).rejects.toThrow(/MARKER_SCRIPT\.sh/);
    const after = fs.statSync(script);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.mode).not.toBe(before.mode);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("addFromRequest", () => {
  it("passes request, RAG, ADRs, rules and non-skipped board cards to the role and forwards written metadata", async () => {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "MARKER_RULE");
    deps.manager.list = async () => [
      { short_id: "HU-1", status: "running", title: "Live work" },
      { short_id: "HU-2", status: "skipped", title: "Skipped work" },
    ];
    const addCard = vi.fn(async (title) => ({ short_id: "HU-10", title, status: "pending" }));
    const result = await addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard,
    });
    const prompt = runRole.mock.calls[0][0].prompt;
    expect(prompt).toContain("MARKER_REQUEST");
    expect(prompt).toContain("MARKER_RAG");
    expect(prompt).toContain("MARKER_ADR");
    expect(prompt).toContain("MARKER_RULE");
    expect(prompt).toContain("HU-1");
    expect(prompt).not.toContain("Skipped work");
    expect(addCard).toHaveBeenCalledWith("Add a clear label", expect.objectContaining({
      ac: ["Given a page, when I read it, then the label is clear"],
      tier: "standard",
      tierReason: "one view",
      taskType: "sw",
      written: { story: card().story, estimate: 3, writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_MODEL" } },
    }));
    expect(result).toMatchObject({ cards: [{ short_id: "HU-10", title: "Add a clear label" }], writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_MODEL" } });
  });

  it("creates split cards in order and reports created vs uncreated cards if a later creation fails", async () => {
    runRole.mockResolvedValue(answer({ cards: [card("First part"), card("Second part")] }));
    const addCard = vi.fn(async (title) => ({ short_id: `HU-${addCard.mock.calls.length}`, title, status: "pending" }));
    const created = await addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard,
    });
    expect(created.cards.map((c) => c.title)).toEqual(["First part", "Second part"]);

    const failingAddCard = vi.fn()
      .mockResolvedValueOnce({ short_id: "HU-11", title: "First part" })
      .mockRejectedValueOnce(new Error("board down"));
    await expect(addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard: failingAddCard,
    })).rejects.toThrow(/Second part.*board down.*Created: HU-11.*Not created: "Second part"/s);
  });

  it("returns adopt and done decisions without calling addCard", async () => {
    deps.manager.list = async () => [{ short_id: "HU-1", status: "running", title: "Live work" }];
    const addCard = vi.fn();
    runRole.mockResolvedValueOnce(answer({ adopt: { id: "HU-1", why: "Already tracked" } }));
    const adopted = await addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard,
    });
    expect(adopted).toEqual({ adopt: { id: "HU-1", why: "Already tracked" }, writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_MODEL" } });

    runRole.mockResolvedValueOnce(answer({ done: { where: "src/example.js", why: "Already fixed" } }));
    const done = await addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard,
    });
    expect(done).toEqual({ done: { where: "src/example.js", why: "Already fixed" }, writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_MODEL" } });
    expect(addCard).not.toHaveBeenCalled();
  });

  it("continues best-effort when RAG or ADR lookup fails", async () => {
    deps.resolveRagContext = async () => { throw new Error("rag unavailable"); };
    deps.collectAcceptedAdrs = async () => ({ available: false, reason: "no adrs" });
    const addCard = vi.fn(async (title) => ({ short_id: "HU-12", title, status: "pending" }));
    const result = await addFromRequest({
      config: { projectDir: dir }, projectDir: dir, shared: true, args: [], flags: { from: requestFile, json: true }, deps, addCard,
    });
    expect(result.cards).toHaveLength(1);
    expect(addCard).toHaveBeenCalledTimes(1);
  });
});

it("declares the card writer as a coder-inherited role and story as an optional capability", () => {
  const linearConfig = {
    team: "TRI",
    states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Failed", skipped: "Canceled" },
  };
  expect(CODER_INHERITED_ROLES.has("card-writer")).toBe(true);
  expect(OPTIONAL_CAPABILITY_VALUES.story).toEqual([true, false]);
  expect(createGithubManager({ repo: "example/project" }).capabilities.story).toBe(true);
  expect(createLinearManager({ config: linearConfig, getToken: async () => null }).capabilities.story).toBe(true);
});
