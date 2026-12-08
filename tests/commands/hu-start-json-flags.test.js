// HU-5583: `kj hu start <id> --json` forwards the lane's progress to stderr, so stdout is one JSON document.
import { describe, expect, it } from "vitest";
import { startAction } from "../../src/commands/hu-start.js";

const card = { id: "HU-42", title: "Board opens a lane", status: "pending", claimed_by: null };

function recordWorktreeFlags() {
  const seen = [];
  const deps = {
    lanes: async () => [],
    findCard: async () => card,
    worktree: async ({ flags }) => { seen.push(flags); return { path: "/lanes/HU-42-x", branch: "feat/HU-42-x" }; },
  };
  return { seen, deps };
}

describe("kj hu start --json — HU-5583", () => {
  it("with json, the lane is opened with progressOnStderr", async () => {
    const { seen, deps } = recordWorktreeFlags();
    await startAction({ config: {}, args: ["HU-42", "x"], flags: { json: true }, deps, move: async () => {}, who: "me", emit: (o) => o });
    expect(seen).toEqual([{ progressOnStderr: true }]);
  });

  it("the start's one document keeps what its silenced move said: a warning or a queued move", async () => {
    const { deps } = recordWorktreeFlags();
    const start = (moved) => startAction({ config: {}, args: ["HU-42", "x"], flags: { json: true }, deps, move: async () => moved, who: "me", emit: (o) => o });
    expect(await start({ id: "HU-42", status: "running", claimed_by: null, warning: "not assigned" })).toMatchObject({ id: "HU-42", warning: "not assigned" });
    expect(await start({ id: "HU-42", status: "running", queued: true })).toMatchObject({ id: "HU-42", queued: true });
    expect(await start({ id: "HU-42", status: "running", claimed_by: "me" })).not.toHaveProperty("warning");
  });

  it("without json, the lane is opened with no extra flags", async () => {
    const { seen, deps } = recordWorktreeFlags();
    await startAction({ config: {}, args: ["HU-42", "x"], flags: {}, deps, move: async () => {}, who: "me", emit: (o) => o });
    expect(seen).toEqual([{}]);
  });
});
