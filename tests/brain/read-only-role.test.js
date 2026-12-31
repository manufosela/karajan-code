import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { createAgent } from "../../src/agents/index.js";
import { readOnlyRoleRunner } from "../../src/brain/read-only-role.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(createAgent).mockReset();
});

describe("readOnlyRoleRunner", () => {
  it("throws naming the role when no agent resolves for it", () => {
    expect(() => readOnlyRoleRunner({}, "commiter")).toThrow(/commiter/);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("runs the role's own agent, or falls back to the panel's coder", async () => {
    const own = { reviewTask: vi.fn(async () => ({ ok: true, output: "MARKER_OWN_OUT" })) };
    const coder = { reviewTask: vi.fn(async () => ({ ok: true, output: "MARKER_CODER_OUT", model: "MARKER_CODER_MODEL" })) };
    vi.mocked(createAgent).mockImplementation((p) => (p === "codex" ? own : coder));

    const ownRes = await readOnlyRoleRunner({
      roles: { coder: { provider: "claude" }, commiter: { provider: "codex", model: "MARKER_OWN_MODEL" } },
    }, "commiter")({ prompt: "MARKER_PROMPT_1" });
    expect(own.reviewTask).toHaveBeenCalledWith({ prompt: "MARKER_PROMPT_1", role: "commiter", silenceTimeoutMs: 1200000, timeoutMs: 1800000 });
    expect(ownRes).toEqual({ output: "MARKER_OWN_OUT", provider: "codex", model: "MARKER_OWN_MODEL" });

    const coderRes = await readOnlyRoleRunner({ roles: { coder: { provider: "claude" } } }, "card-writer")({ prompt: "MARKER_PROMPT_2" });
    expect(coder.reviewTask).toHaveBeenCalledWith({ prompt: "MARKER_PROMPT_2", role: "card-writer", silenceTimeoutMs: 1200000, timeoutMs: 1800000 });
    expect(coderRes).toEqual({ output: "MARKER_CODER_OUT", provider: "claude", model: "MARKER_CODER_MODEL" });
  });

  it("switches to the backup on an exhausted or out-of-quota agent and returns its name and model", async () => {
    const primary = { reviewTask: vi.fn(async () => { throw new AccountsExhaustedError("MARKER_EXHAUSTED"); }) };
    const backup1 = { reviewTask: vi.fn(async () => ({ ok: false, error: "You've hit your usage limit" })) };
    const backup2 = { reviewTask: vi.fn(async () => ({ ok: true, output: "MARKER_BACKUP_OUT" })) };
    vi.mocked(createAgent).mockImplementation((p) => ({ claude: primary, codex: backup1, agy: backup2 }[p]));

    const run = readOnlyRoleRunner({
      roles: {
        coder: { provider: "claude" },
        commiter: { fallback: { provider: "codex", fallback: { provider: "agy", model: "MARKER_BACKUP_MODEL" } } },
      },
    }, "commiter");
    const res = await run({ prompt: "MARKER_PROMPT" });
    expect(primary.reviewTask).toHaveBeenCalledTimes(1);
    expect(backup1.reviewTask).toHaveBeenCalledTimes(1);
    expect(backup2.reviewTask).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ output: "MARKER_BACKUP_OUT", provider: "agy", model: "MARKER_BACKUP_MODEL" });
  });

  it("throws naming the role on any non-quota failure without trying backups", async () => {
    const primary = { reviewTask: vi.fn(async () => ({ ok: false, error: "MARKER_OTHER_ERROR" })) };
    const backup = { reviewTask: vi.fn(async () => ({ ok: true, output: "UNUSED" })) };
    vi.mocked(createAgent).mockImplementation((p) => (p === "claude" ? primary : backup));

    const run = readOnlyRoleRunner({
      roles: { coder: { provider: "claude" }, commiter: { fallback: { provider: "codex" } } },
    }, "commiter");
    await expect(run({ prompt: "MARKER_PROMPT" })).rejects.toThrow(/commiter[\s\S]*MARKER_OTHER_ERROR/);
    expect(backup.reviewTask).not.toHaveBeenCalled();
  });
});
