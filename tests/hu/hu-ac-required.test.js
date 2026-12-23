// HU-5906: kj hu add and kj hu adopt refuse a card without acceptance criteria.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { huCommand } from "../../src/commands/hu.js";
import { createGithubManager } from "../../src/hu/managers/github/index.js";

const REPO = "acme/app";
const LINEAR_BOARD = {
  backend: "linear",
  linear: { team: "ENG", label: "kj:hu", states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" } },
};
const ALL_LABELS = ["kj:hu", "kj:pending", "kj:running", "kj:done", "kj:failed", "kj:skipped", "kj:tier:trivial", "kj:tier:standard", "kj:tier:deep"].map((name) => ({ name }));

let dir, plansDir, plansEnv;

beforeEach(() => {
  plansEnv = process.env.KJ_PLANS_DIR;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5906-repo-")));
  plansDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5906-plans-")));
  process.env.KJ_PLANS_DIR = plansDir;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  if (plansEnv === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = plansEnv;
  vi.restoreAllMocks();
  for (const tmp of [dir, plansDir]) fs.rmSync(tmp, { recursive: true, force: true });
});

const localDeps = () => ({ boardConfig: async () => ({ backend: "local" }), who: "me" });
const hu = (action, args, flags, deps) => huCommand({ config: { projectDir: dir }, action, args, flags: { json: true, ...flags }, deps });
const captureError = (fn) => fn().then(() => null, (err) => err);
const openIssue = (body) => ({ number: 187, state: "open", title: "MARKER_ISSUE_HU5906", body, labels: [{ name: "bug" }] });

function fakeGh({ issue = null } = {}) {
  const calls = [];
  const edits = [];
  const addedLabels = [];
  let currentBody = issue?.body ?? "";
  let createdBody = null;
  let nextNumber = 42;

  const run = async (_cmd, args) => {
    calls.push(args);
    const key = args.slice(0, 2).join(" ");
    if (key.startsWith(`api repos/${REPO}/issues/`)) return { exitCode: 0, stdout: JSON.stringify(issue && edits.length ? { ...issue, assignees: [], body: currentBody, labels: [...issue.labels, ...addedLabels.map((name) => ({ name }))] } : issue) };
    if (key === "label list") return { exitCode: 0, stdout: JSON.stringify(ALL_LABELS) };
    if (key === "issue create") {
      const idx = args.indexOf("--body");
      createdBody = idx === -1 ? "" : args[idx + 1];
      return { exitCode: 0, stdout: `https://github.com/${REPO}/issues/${nextNumber++}\n` };
    }
    if (key === "issue view") return { exitCode: 0, stdout: JSON.stringify({ labels: [{ name: "kj:hu" }, { name: "kj:pending" }] }) };
    if (key === "issue edit") {
      edits.push(args);
      const idx = args.indexOf("--body");
      if (idx !== -1) currentBody = args[idx + 1];
      for (let i = 0; i < args.length; i += 1) if (args[i] === "--add-label" && args[i + 1]) addedLabels.push(args[i + 1]);
      return { exitCode: 0, stdout: "" };
    }
    if (key === "issue list") {
      const rows = issue && addedLabels.includes("kj:hu")
        ? [{ number: issue.number, title: issue.title, state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }], assignees: [], body: currentBody }]
        : [];
      return { exitCode: 0, stdout: JSON.stringify(rows) };
    }
    return { exitCode: 0, stdout: "" };
  };

  return { run, calls, edits, addedLabels, currentBody: () => currentBody, createdBody: () => createdBody };
}

function githubEnv({ issue = null } = {}) {
  const gh = fakeGh({ issue });
  const writeMirror = vi.fn(async () => {});
  const manager = createGithubManager({ repo: REPO, run: gh.run });
  const deps = { boardConfig: async () => ({ backend: "github", repo: REPO }), manager, writeMirror, pinGhIdentity: () => {}, who: "me" };
  return { gh, writeMirror, deps };
}

describe("kj hu add without acceptance criteria (HU-5906)", () => {
  it("refuses local kj hu add with no --ac nor --criteria, names --ac, and creates no card", async () => {
    const err = await captureError(() => hu("add", ["MARKER_STORY_LOCAL_NO_AC"], {}, localDeps()));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(err.message).toMatch(/at least one|needs?|requires?|without/i);
    expect(await hu("list", [], {}, localDeps())).toEqual([]);
  });

  it.each([
    ["empty --ac array", { ac: [] }],
    ["blank --ac", { ac: ["   \n\t  "] }],
    ["blank --criteria", { criteria: "  \n  " }],
  ])("refuses local kj hu add when %s, creating no card", async (_label, flags) => {
    const err = await captureError(() => hu("add", ["MARKER_STORY_LOCAL_BLANK"], flags, localDeps()));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(await hu("list", [], {}, localDeps())).toEqual([]);
  });

  it("refuses GitHub shared-board kj hu add with no --ac nor --criteria and creates no issue or mirror", async () => {
    const { gh, writeMirror, deps } = githubEnv();
    const err = await captureError(() => hu("add", ["MARKER_STORY_GH_NO_AC"], {}, deps));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(err.message).toMatch(/at least one|needs?|requires?|without/i);
    expect(gh.calls.some((a) => a[0] === "issue" && a[1] === "create")).toBe(false);
    expect(writeMirror).not.toHaveBeenCalled();
  });

  it("refuses Linear shared-board kj hu add with no --ac nor --criteria and creates no issue or mirror", async () => {
    const writeMirror = vi.fn(async () => {});
    const manager = { idHint: "ENG-<n>", capabilities: { tier: false }, list: vi.fn(async () => []), create: vi.fn(async () => ({ short_id: "ENG-1", status: "pending" })) };
    const deps = { boardConfig: async () => LINEAR_BOARD, manager, writeMirror, who: "me" };
    const err = await captureError(() => hu("add", ["MARKER_STORY_LINEAR_NO_AC"], {}, deps));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(manager.create).not.toHaveBeenCalled();
    expect(writeMirror).not.toHaveBeenCalled();
  });
});

describe("kj hu adopt without acceptance criteria (HU-5906)", () => {
  it.each([
    ["plain body", "MARKER_BODY_NO_AC\n\nNo criteria in this issue."],
    ["empty body", ""],
    ["null body", null],
    ["empty Acceptance criteria heading", "MARKER_BODY_EMPTY_HEADING\n\n## Acceptance criteria\n\n## Notes\n- not a criterion"],
  ])("refuses adopting an issue with %s and no --ac, leaving the issue untouched", async (_label, body) => {
    const { gh, writeMirror, deps } = githubEnv({ issue: openIssue(body) });
    const err = await captureError(() => hu("adopt", ["187"], {}, deps));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(err.message).toMatch(/at least one|needs?|requires?|without/i);
    expect(gh.edits).toHaveLength(0);
    expect(gh.calls.some((a) => a[0] === "issue" && a[1] === "create")).toBe(false);
    expect(writeMirror).not.toHaveBeenCalled();
  });

  it("refuses adopting an issue without body criteria when --ac is blank", async () => {
    const { gh, writeMirror, deps } = githubEnv({ issue: openIssue("MARKER_BODY_BLANK_AC") });
    const err = await captureError(() => hu("adopt", ["187"], { ac: ["   \n  "] }, deps));
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/acceptance criteri(on|a)/i);
    expect(err.message).toMatch(/--ac/);
    expect(gh.edits).toHaveLength(0);
    expect(writeMirror).not.toHaveBeenCalled();
  });
});

describe("kj hu add and kj hu adopt with at least one criterion (HU-5906)", () => {
  it("creates a local card when --ac is given", async () => {
    const added = await hu("add", ["MARKER_STORY_LOCAL_AC"], { ac: ["Given A, then B", "Given C, then D"] }, localDeps());
    expect(added).toMatchObject({ short_id: "HU-0001", status: "pending", acceptance_criteria: ["Given A, then B", "Given C, then D"] });
    expect(await hu("list", [], {}, localDeps())).toHaveLength(1);
  });

  it("creates a local card when legacy --criteria is given without --ac", async () => {
    const added = await hu("add", ["MARKER_STORY_LOCAL_LEGACY"], { criteria: "Given legacy flag, then card is created" }, localDeps());
    expect(added).toMatchObject({ short_id: "HU-0001", status: "pending", acceptance_criteria: ["Given legacy flag, then card is created"] });
    expect(await hu("list", [], {}, localDeps())).toHaveLength(1);
  });

  it("creates a GitHub shared-board issue when --ac is given", async () => {
    const { gh, writeMirror, deps } = githubEnv();
    const added = await hu("add", ["MARKER_STORY_GH_AC"], { ac: ["Given X, then Y"] }, deps);
    expect(added).toMatchObject({ short_id: "HU-42", status: "pending", board: "github", repo: REPO });
    expect(gh.createdBody()).toContain("- Given X, then Y");
    expect(writeMirror).toHaveBeenCalledTimes(1);
  });

  it("creates a GitHub shared-board issue when legacy --criteria is given without --ac", async () => {
    const { gh, writeMirror, deps } = githubEnv();
    const added = await hu("add", ["MARKER_STORY_GH_LEGACY"], { criteria: "Given legacy, then issue created" }, deps);
    expect(added).toMatchObject({ short_id: "HU-42", status: "pending", board: "github", repo: REPO });
    expect(gh.createdBody()).toContain("- Given legacy, then issue created");
    expect(writeMirror).toHaveBeenCalledTimes(1);
  });

  it("adopts an issue whose body already has acceptance criteria without --ac", async () => {
    const body = "MARKER_BODY_WITH_AC\n\n## Acceptance criteria\n- Given body AC, then adopt works";
    const { gh, writeMirror, deps } = githubEnv({ issue: openIssue(body) });
    const adopted = await hu("adopt", ["187"], {}, deps);
    expect(adopted).toMatchObject({ short_id: "HU-187", number: 187, status: "pending", board: "github", repo: REPO, acceptance_criteria: ["Given body AC, then adopt works"] });
    expect(gh.edits.length).toBeGreaterThan(0);
    expect(gh.addedLabels).toEqual(expect.arrayContaining(["kj:hu", "kj:pending"]));
    expect(gh.currentBody()).toContain("MARKER_BODY_WITH_AC");
    expect(gh.currentBody()).toContain("<!-- kj:hu -->");
    expect(gh.calls.some((a) => a[0] === "issue" && a[1] === "create")).toBe(false);
    expect(writeMirror).toHaveBeenCalledTimes(1);
  });

  it("adopts an issue without body criteria when --ac supplies at least one criterion", async () => {
    const body = "MARKER_BODY_CLI_AC\n\nOriginal description.";
    const criteria = ["Given supplied AC, then adopted", "Given second AC, then stored"];
    const { gh, writeMirror, deps } = githubEnv({ issue: openIssue(body) });
    const adopted = await hu("adopt", ["187"], { ac: criteria }, deps);
    expect(adopted).toMatchObject({ short_id: "HU-187", number: 187, status: "pending", board: "github", repo: REPO, acceptance_criteria: criteria });
    expect(gh.edits.length).toBeGreaterThan(0);
    expect(gh.addedLabels).toEqual(expect.arrayContaining(["kj:hu", "kj:pending"]));
    expect(gh.currentBody()).toContain("MARKER_BODY_CLI_AC");
    expect(gh.currentBody()).toContain("<!-- kj:hu -->");
    expect(gh.calls.some((a) => a[0] === "issue" && a[1] === "create")).toBe(false);
    expect(writeMirror).toHaveBeenCalledWith(dir, [expect.objectContaining({ short_id: "HU-187", acceptance_criteria: criteria })], expect.objectContaining({ repo: REPO }));
  });
});
