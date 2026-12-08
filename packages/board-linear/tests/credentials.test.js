// HU-5617 (ADR 0079): the Linear sign-in stored in the kj home as the connector uses it: writes that overlap
// never undo each other, and a manager that stays up reads the token before each request.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManager, deleteLinearCredentials, writeLinearCredentials } from "../src/index.js";

// A fixed name makes a write ask for a temp that already exists; null keeps the real randomUUID.
const uuid = vi.hoisted(() => ({ fixed: null }));
vi.mock("node:crypto", async (orig) => ((real) => ({ ...real, randomUUID: () => uuid.fixed ?? real.randomUUID() }))(await orig()));

const config = { team: "TRI", states: { pending: "Todo", running: "In Progress", done: "Done", failed: "Canceled", skipped: "Backlog" } };
const noIssues = () => new Response(JSON.stringify({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }));

let home, env, file;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kj-linear-store-"));
  env = { KARAJAN_HOME: home };
  file = join(home, "linear-credentials.json");
});
afterEach(() => {
  uuid.fixed = null;
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("writeLinearCredentials, overlapping", () => {
  it("writes started in the same millisecond all land, each through a temp of its own", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const tokens = ["t1", "t2", "t3", "t4"];
    await Promise.all(tokens.map((access_token) => writeLinearCredentials({ access_token }, { env })));
    expect(tokens).toContain(JSON.parse(readFileSync(file, "utf8")).access_token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(home)).toEqual(["linear-credentials.json"]);
  });

  it("a write that finds its temp taken fails and leaves that temp to the write that made it", async () => {
    uuid.fixed = "taken";
    writeFileSync(`${file}.taken.tmp`, "another write", { mode: 0o600 });
    await expect(writeLinearCredentials({ access_token: "t" }, { env })).rejects.toMatchObject({ code: "EEXIST" });
    expect(readFileSync(`${file}.taken.tmp`, "utf8")).toBe("another write");
  });
});

describe("a Linear manager that stays up", () => {
  const recording = () => {
    const sent = [];
    return { sent, fetch: async (_url, init) => { sent.push(init.headers.authorization); return noIssues(); } };
  };

  it("reads the stored token before each request, so a token rewritten in the kj home is the one sent", async () => {
    await writeLinearCredentials({ access_token: "first" }, { env });
    const { sent, fetch } = recording();
    const manager = createManager({ config, env, fetch });
    await manager.list();
    await writeLinearCredentials({ access_token: "second" }, { env });
    await manager.list();
    expect(sent).toEqual(["Bearer first", "Bearer second"]);
  });

  it("after logout its next request is refused with how to sign in, and no token goes out", async () => {
    await writeLinearCredentials({ access_token: "first" }, { env });
    const { sent, fetch } = recording();
    const manager = createManager({ config, env, fetch });
    await deleteLinearCredentials({ env });
    await expect(manager.list()).rejects.toMatchObject({ code: "MISSING_CREDENTIALS", message: expect.stringMatching(/kj login linear/) });
    expect(sent).toEqual([]);
  });
});
