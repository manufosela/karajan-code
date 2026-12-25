// HU-3334: the Linear manager against the story contract; Linear is a fake fetch (no network, no key), documents told apart by their text in Q.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLinearManager, createManager, isRefusal } from "../src/index.js";
import { Q } from "../src/queries.js";
import { runStoryContract } from "../../story-contract/src/suite.js";
import { assertManager } from "../../story-contract/src/story-contract.js";
import { loadManager } from "../../../src/hu/managers/index.js";

const KEY = "fake-key-for-tests";
const states = { pending: "Todo", running: "In Progress", done: "Done", failed: "Failed", skipped: "Canceled" };
const config = { team: "TRI", states, users: { alice: "alice@acme.test", bob: "bob@acme.test" } };
const json = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, ...init });
const nameOf = (id) => id.slice(2);
const typeOfState = { Todo: "unstarted", "In Progress": "started", Done: "completed", Failed: "canceled", Canceled: "canceled" };
const stateOf = (name) => ({ name, type: typeOfState[name] });

function fakeLinear() {
  const issues = new Map();
  const calls = [];
  const backend = { reject: false, labels: [], dropState: null, staleReads: 0, winner: null };
  const stale = new Map(); // per issue: how it looked before its last update, and how many reads still see that
  const view = (i) => ({ ...i, assignee: i.assignee === undefined ? (i.assigneeId ? { id: i.assigneeId, email: i.assigneeId.slice(2) } : null) : i.assignee, labels: { nodes: i.labels } });
  const handlers = {
    [Q.team]: () => ({ teams: { nodes: [{ id: "team-1", states: { nodes: Object.values(states).filter((n) => n !== backend.dropState).map((n) => ({ id: `s-${n}`, name: n })) } }] } }),
    [Q.labelFind]: (v) => ({ issueLabels: { nodes: backend.labels.filter((l) => l.name === v.name) } }),
    [Q.labelCreate]: (v) => { backend.labels.push({ id: `l-${v.name}`, name: v.name }); return { issueLabelCreate: { success: true, issueLabel: { id: `l-${v.name}` } } }; },
    [Q.create]: ({ input }) => {
      const identifier = `TRI-${issues.size + 1}`;
      issues.set(identifier, { identifier, title: input.title, description: input.description, url: `https://linear.app/acme/issue/${identifier}`, state: stateOf(nameOf(input.stateId)), labels: input.labelIds.map((id) => ({ name: nameOf(id) })) });
      return { issueCreate: { success: true, issue: view(issues.get(identifier)) } };
    },
    [Q.get]: (v) => {
      const old = stale.get(v.id);
      if (old?.reads > 0) { old.reads -= 1; return { issue: old.issue }; }
      return { issue: issues.has(v.id) ? view(issues.get(v.id)) : null };
    },
    [Q.update]: (v) => {
      const i = issues.get(v.id);
      stale.set(v.id, { issue: view(i), reads: backend.staleReads });
      if (backend.winner) i.assignee = backend.winner;
      if (v.input.stateId && !backend.reject) i.state = stateOf(nameOf(v.input.stateId));
      if (v.input.assigneeId) i.assigneeId = v.input.assigneeId;
      return { issueUpdate: { success: true } };
    },
    [Q.user]: (v) => ({ users: { nodes: v.email.endsWith("@acme.test") ? [{ id: `u-${v.email}`, email: v.email }] : [] } }),
    // Two per page, so any listing of three or more takes several pages.
    [Q.list]: (v) => {
      const from = Number(v.after ?? 0);
      const all = [...issues.values()];
      return { issues: { nodes: all.slice(from, from + 2).map(view), pageInfo: { hasNextPage: from + 2 < all.length, endCursor: String(from + 2) } } };
    },
  };
  const fetch = async (_url, init) => {
    await Promise.resolve(); // lets two concurrent claims interleave, as two machines would
    const { query, variables } = JSON.parse(init.body);
    calls.push({ query, variables, headers: init.headers });
    return json({ data: handlers[query](variables) });
  };
  backend.setState = (shortId, name, type) => { issues.get(shortId).state = { name, type }; };
  backend.corrupt = (shortId) => { issues.get(shortId).state = null; }; // Linear always sends a state: its absence is a malformed answer
  backend.rejectMoves = () => { backend.reject = true; };
  backend.unlabel = (shortId) => { issues.get(shortId).labels = []; };
  backend.assignTo = (shortId, assignee) => { issues.get(shortId).assignee = assignee; };
  backend.lag = (n) => { backend.staleReads = n; };
  backend.loseClaimTo = (assignee) => { backend.winner = assignee; };
  return { fetch, backend, calls };
}

const make = (fetch) => createLinearManager({ config, apiKey: KEY, fetch, sleep: async () => {} });

runStoryContract("Linear", () => {
  const { fetch, backend } = fakeLinear();
  return { manager: make(fetch), backend };
});

describe("Linear manager", () => {
  it("declares its capabilities, credentials and id format", () => {
    const manager = make(fakeLinear().fetch);
    expect(manager.capabilities).toEqual({ acceptanceCriteria: "body", dependencies: "graph", assignee: true, verdicts: "comment", offline: true, story: true });
    expect(manager.credentials).toEqual(["LINEAR_API_KEY"]);
    expect(["TRI-12", "tri-12", "HU-12", "TRI-x"].map(manager.isId)).toEqual([true, true, false, false]);
    expect(manager.canonicalId("tri-12")).toBe("TRI-12");
    expect(manager.idHint).toMatch(/TRI-123/);
  });

  it("builds the markdown body and keeps values out of the query text", async () => {
    const { fetch, calls } = fakeLinear();
    const hu = await make(fetch).create({ title: "Login with SSO", acceptanceCriteria: ["a1"], tests: ["t1"], ref: "KJC-TSK-9" });
    expect(calls.find((c) => c.query === Q.create).variables.input.description).toBe("## Acceptance criteria\n- a1\n\n## Tests\n- t1\n\nRef: KJC-TSK-9");
    expect(hu).toMatchObject({ short_id: "TRI-1", url: "https://linear.app/acme/issue/TRI-1" });
    expect(calls.every((c) => c.headers.authorization === KEY && !c.query.includes("Login"))).toBe(true);
  });

  // HU-5531: what create wrote for kj hu add --ac / --tests is what the card read from the board carries.
  it("reads back the criteria and the tests create wrote in the description", async () => {
    const manager = make(fakeLinear().fetch);
    const { short_id } = await manager.create({ title: "t", acceptanceCriteria: ["a1", "a2"], tests: ["npm test"], ref: "KJC-TSK-9" });
    const listed = (await manager.list()).find((h) => h.short_id === short_id);
    expect(listed).toMatchObject({ acceptance_criteria: ["a1", "a2"], acceptance_tests: ["npm test"] });
    expect(await manager.create({ title: "bare" })).toMatchObject({ acceptance_criteria: [], acceptance_tests: [] });
  });

  it("pages the listing and creates the label once", async () => {
    const { fetch, backend, calls } = fakeLinear();
    const manager = make(fetch);
    await Promise.all([1, 2, 3].map((n) => manager.create({ title: `t${n}` })));
    expect(backend.labels).toHaveLength(1);
    expect(await manager.list()).toHaveLength(3);
    expect(calls.filter((c) => c.query === Q.list)).toHaveLength(2);
  });

  it("builds through the registry from board.yml, passes assertManager, and the holder reclaims by email", async () => {
    vi.stubGlobal("fetch", fakeLinear().fetch);
    const manager = await loadManager({ backend: "linear", linear: config }, { env: { LINEAR_API_KEY: KEY } });
    vi.unstubAllGlobals(); // the client keeps the fetch it was built with
    expect(() => assertManager(manager)).not.toThrow();
    const { short_id } = await manager.create({ title: "t" });
    await manager.claim(short_id, "alice");
    await manager.move(short_id, "running");
    expect(await manager.claim(short_id, "alice@acme.test")).toMatchObject({ short_id: "TRI-1", claimed_by: "alice" });
  });
});

describe("Linear manager, failures", () => {
  const seeded = async () => {
    const fake = fakeLinear();
    const manager = make(fake.fetch);
    const { short_id } = await manager.create({ title: "t" });
    return { ...fake, manager, short_id };
  };

  it("without the key it fails naming LINEAR_API_KEY", () => {
    // HU-5617: a kj home with no sign-in, never the real ~/.karajan of whoever runs the suite.
    const env = { KARAJAN_HOME: join(tmpdir(), `kj-linear-no-sign-in-${process.pid}`) };
    expect(() => createManager({ config, env, fetch: fakeLinear().fetch })).toThrow(/LINEAR_API_KEY/);
  });

  it("a 403 is a refusal that does not echo the key", async () => {
    const manager = make(async () => json({}, { status: 403 }));
    const err = await manager.list().catch((e) => e);
    expect(isRefusal(err)).toBe(true);
    expect(err.message).toMatch(/HTTP 403/);
    expect(err.message).not.toContain(KEY);
  });

  it("an undeclared state is listed by its Linear type, one card per type", async () => {
    const { manager, backend } = await seeded();
    const types = { triage: "pending", backlog: "pending", unstarted: "pending", started: "running", completed: "done", canceled: "failed" };
    for (const [type] of Object.entries(types)) {
      const { short_id } = await manager.create({ title: type });
      backend.setState(short_id, `Custom ${type}`, type);
    }
    const listed = await manager.list();
    expect(listed.slice(1).map((h) => [h.title, h.status])).toEqual(Object.entries(types));
  });

  it("a declared state wins over its type", async () => {
    const { manager, backend, short_id } = await seeded();
    backend.setState(short_id, "In Progress", "completed");
    expect((await manager.list())[0].status).toBe("running");
  });

  it("a state of an unknown type is warned about, left out, and the rest is listed", async () => {
    const fake = await seeded();
    const warn = vi.fn();
    const manager = createLinearManager({ config, apiKey: KEY, fetch: fake.fetch, warn });
    const other = await manager.create({ title: "other" });
    fake.backend.setState(fake.short_id, "Weird", "mystery");
    expect((await manager.list()).map((h) => h.short_id)).toEqual([other.short_id]);
    expect(warn).toHaveBeenCalledWith('TRI-1 is in the Linear state "Weird" of type "mystery", which maps to no kj status: it is left out');
  });

  it("move and claim refuse a state of an unknown type and write nothing", async () => {
    const { manager, backend, calls, short_id } = await seeded();
    backend.setState(short_id, "Weird", "mystery");
    await expect(manager.move(short_id, "running")).rejects.toThrow(/TRI-1.*"Weird".*no kj status/);
    await expect(manager.claim(short_id, "alice")).rejects.toThrow(/TRI-1.*"Weird".*no kj status/);
    expect(calls.some((c) => c.query === Q.update)).toBe(false);
  });

  it("move and claim refuse an issue without the kj:hu label, and write nothing", async () => {
    const { manager, backend, calls, short_id } = await seeded();
    backend.unlabel(short_id);
    await expect(manager.move(short_id, "running")).rejects.toThrow(/no kj:hu label/);
    await expect(manager.claim(short_id, "alice")).rejects.toThrow(/no kj:hu label/);
    expect(calls.some((c) => c.query === Q.update)).toBe(false);
  });

  it("claims by a mapped identity or a direct email, and fails loud for an unmapped one", async () => {
    const { manager, short_id } = await seeded();
    expect((await manager.claim(short_id, "bob")).claimed_by).toBe("bob");
    expect((await manager.claim(short_id, "carol@acme.test")).claimed_by).toBe("carol@acme.test");
    // HU-3420: the error carries the line to add and a code the core tells apart.
    await expect(manager.claim(short_id, "dave")).rejects.toMatchObject({
      name: "BoardRejectedError", code: "UNMAPPED_IDENTITY",
      message: `no Linear user mapped for dave: add it to linear.users: { "dave": "<linear email>" }`,
    });
  });

  it("an email Linear does not know is a loud error", async () => {
    const { manager, short_id } = await seeded();
    await expect(manager.claim(short_id, "eve@elsewhere.test")).rejects.toMatchObject({
      code: "UNMAPPED_IDENTITY",
      message: `no Linear user with the email eve@elsewhere.test: add it to linear.users: { "eve@elsewhere.test": "<linear email>" }`,
    });
  });

  it("fails loud when the team lacks the pending state", async () => {
    const fake = fakeLinear();
    fake.backend.dropState = "Todo";
    await expect(make(fake.fetch).create({ title: "t" })).rejects.toThrow(/no state "Todo"/);
  });

  it("two statuses on one Linear state: move verifies by state name and list reads the first status", async () => {
    const fake = fakeLinear();
    const shared = createLinearManager({ config: { ...config, states: { ...states, failed: "Canceled" } }, apiKey: KEY, fetch: fake.fetch });
    const { short_id } = await shared.create({ title: "t" });
    expect((await shared.move(short_id, "skipped")).status).toBe("failed");
    expect((await shared.list())[0].status).toBe("failed");
  });

  it("a move that lands in another state is still a loud error", async () => {
    const { manager, backend, short_id } = await seeded();
    backend.rejectMoves();
    await expect(manager.move(short_id, "running")).rejects.toThrow(/TRI-1 is pending after the move to running/);
  });

  // HU-4934: Linear may answer the read right after a write with the value from before it.
  const reads = (calls) => calls.filter((c) => c.query === Q.get).length;

  it("a move and a claim that land after 2 stale reads succeed", async () => {
    const { manager, backend, short_id } = await seeded();
    backend.lag(2);
    expect((await manager.move(short_id, "running")).status).toBe("running");
    expect((await manager.claim(short_id, "alice")).claimed_by).toBe("alice");
  });

  it("waits a bounded schedule before rejecting a move that never lands", async () => {
    const fake = await seeded();
    const sleep = vi.fn(async () => {});
    fake.backend.rejectMoves();
    const manager = createLinearManager({ config, apiKey: KEY, fetch: fake.fetch, sleep });
    await expect(manager.move(fake.short_id, "running")).rejects.toThrow(/TRI-1 is pending after the move to running/);
    expect(sleep.mock.calls).toEqual([[250], [500], [1000], [2000]]);
    expect(reads(fake.calls)).toBe(6); // before the write, right after it, and one per wait
  });

  it("a claim read back with another assignee fails at once", async () => {
    const { manager, backend, calls, short_id } = await seeded();
    backend.loseClaimTo({ id: "u-bob@acme.test", email: "bob@acme.test" });
    await expect(manager.claim(short_id, "alice")).rejects.toThrow(/TRI-1 is held by bob after a concurrent claim/);
    expect(reads(calls)).toBe(2);
  });

  it("a write that changes nothing is not waited for", async () => {
    const { manager, calls, short_id } = await seeded();
    await manager.claim(short_id, "alice");
    const before = reads(calls);
    await manager.claim(short_id, "alice");
    await manager.move(short_id, "pending");
    expect(reads(calls) - before).toBe(4);
  });

  it("an assignee without an email lists as unclaimed instead of crashing", async () => {
    const { manager, backend, short_id } = await seeded();
    backend.assignTo(short_id, { id: "u-1", email: null });
    expect((await manager.list())[0].claimed_by).toBeNull();
  });
});
