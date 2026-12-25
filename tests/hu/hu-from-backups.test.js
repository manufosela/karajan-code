import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));

const [{ createAgent }, { huCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/hu.js"),
]);

let dir;
let requestFile;
let create;
let deps;
const card = {
  title: "Add a clear label",
  story: { as: "a reader", want: "a clear label", so: "I understand" },
  criteria: [{ given: "a page", when: "I read it", then: "the label is clear" }],
  tier: "standard",
  tierReason: "one view",
  taskType: "sw",
  estimate: 3,
};
const okCard = { ok: true, output: JSON.stringify({ cards: [card] }), model: "MARKER_BACKUP_MODEL" };
const config = () => ({ projectDir: dir, roles: { coder: { provider: "claude", fallback: { provider: "codex" } } } });
const add = () => huCommand({ config: config(), action: "add", args: [], flags: { from: requestFile, json: true }, deps });
const stubAgents = (claudeRun, codexRun = async () => okCard) => {
  createAgent.mockImplementation((provider) => ({
    reviewTask: vi.fn(provider === "claude" ? claudeRun : codexRun),
  }));
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-from-backups-"));
  requestFile = path.join(dir, "request.txt");
  fs.writeFileSync(requestFile, "MARKER_REQUEST");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  createAgent.mockReset();
  create = vi.fn(async ({ title }) => ({ short_id: "HU-42", title, status: "pending" }));
  deps = {
    boardConfig: async () => ({ backend: "github", repo: "example/project" }),
    manager: { capabilities: { tier: true, taskType: true, story: true }, list: async () => [], create },
    writeMirror: async () => {},
    resolveRagContext: async () => "MARKER_RAG",
    collectAcceptedAdrs: async () => "MARKER_ADR",
    pinGhIdentity: () => {},
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("kj hu add --from backups", () => {
  it("falls back to the backup when the first agent throws AccountsExhaustedError and attributes it to the backup", async () => {
    stubAgents(async () => { throw new AccountsExhaustedError("MARKER_EXHAUSTED_FIRST"); });

    const result = await add();

    expect(createAgent.mock.calls.map((c) => c[0])).toEqual(["claude", "codex"]);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Add a clear label",
      writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_BACKUP_MODEL" },
    }));
    expect(result).toMatchObject({ writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_BACKUP_MODEL" } });
  });

  it("falls back to the backup when the first agent answers out of quota", async () => {
    stubAgents(async () => ({ ok: false, error: "quota exceeded" }));

    const result = await add();

    expect(createAgent.mock.calls.map((c) => c[0])).toEqual(["claude", "codex"]);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Add a clear label",
      writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_BACKUP_MODEL" },
    }));
    expect(result).toMatchObject({ writtenBy: { role: "card-writer", agent: "codex", model: "MARKER_BACKUP_MODEL" } });
  });

  it("propagates any other error from the first agent without running the backup or creating a card", async () => {
    stubAgents(async () => { throw new Error("MARKER_AGENT_BOOM"); });

    await expect(add()).rejects.toThrow("MARKER_AGENT_BOOM");
    expect(createAgent.mock.calls.map((c) => c[0])).toEqual(["claude"]);
    expect(create).not.toHaveBeenCalled();
  });

  it("fails naming the last agent without creating a card when both agents throw AccountsExhaustedError", async () => {
    stubAgents(
      async () => { throw new AccountsExhaustedError("MARKER_EXHAUSTED_FIRST"); },
      async () => { throw new AccountsExhaustedError("MARKER_EXHAUSTED_SECOND"); },
    );

    await expect(add()).rejects.toThrow(/codex/i);
    expect(createAgent.mock.calls.map((c) => c[0])).toEqual(["claude", "codex"]);
    expect(create).not.toHaveBeenCalled();
  });
});
