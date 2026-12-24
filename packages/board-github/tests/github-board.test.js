// KJC-TSK-1162 (TEAM-GH-A, ADR 0025): the shared HU Board lives in GitHub Issues. Each HU is
// an issue (its number is the id), its state a kj:<status> label; gh is faked here.
import { describe, it, expect } from "vitest";
import { createHu, listHus, setStatus, claim, assertNotHeld, BoardOfflineError, BoardRejectedError, HuClaimedError } from "../src/github-board.js";

const REPO = "acme/app";

function fakeGh(responses) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    const key = args.slice(0, 2).join(" ");
    const r = responses[key] ?? { exitCode: 0, stdout: "" };
    return typeof r === "function" ? r(args) : r;
  };
  return { run, calls };
}

const LABELLED = { exitCode: 0, stdout: JSON.stringify({ labels: [{ name: "kj:hu" }, { name: "kj:pending" }] }) };

describe("createHu", () => {
  // KJC-BUG-0395 (HU-2408): gh issue create answered with the URL and the issue had no labels.
  it("puts the labels back when GitHub created the issue without them, and refuses to announce an HU it cannot label", async () => {
    let edited = false;
    const { run, calls } = fakeGh({
      "label list": { exitCode: 0, stdout: JSON.stringify([{ name: "kj:hu" }, { name: "kj:pending" }]) },
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/7\n" },
      "issue view": () => (edited ? LABELLED : { exitCode: 0, stdout: JSON.stringify({ labels: [] }) }),
      "issue edit": () => { edited = true; return { exitCode: 0, stdout: "" }; },
    });
    expect(await createHu({ repo: REPO, title: "t", run })).toMatchObject({ short_id: "HU-7" });
    const edit = calls.find((a) => a[0] === "issue" && a[1] === "edit");
    expect(edit).toEqual(expect.arrayContaining(["7", "--add-label", "kj:hu", "--add-label", "kj:pending"]));
    const stubborn = fakeGh({
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/8\n" },
      "issue view": { exitCode: 0, stdout: JSON.stringify({ labels: [{ name: "kj:hu" }] }) },
    });
    await expect(createHu({ repo: REPO, title: "t", run: stubborn.run })).rejects.toThrow(/issue #8 was created without kj:pending/);
  });

  it("creates the missing kj labels, then the issue, and names the HU after its number", async () => {
    const { run, calls } = fakeGh({
      "label list": { exitCode: 0, stdout: JSON.stringify([{ name: "kj:hu" }]) },
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/42\n" },
      "issue view": LABELLED,
    });
    const hu = await createHu({ repo: REPO, title: "Login with SSO", acceptanceCriteria: ["redirects"], tests: ["e2e login"], ref: "KJC-TSK-9", run });
    expect(hu).toEqual({ short_id: "HU-42", number: 42, status: "pending", title: "Login with SSO" });
    expect(calls.some((a) => a[0] === "issue" && a[1] === "edit")).toBe(false); // labelled at birth: nothing to put back
    const created = calls.filter((a) => a[0] === "label" && a[1] === "create").map((a) => a[2]);
    expect(created).toContain("kj:pending");
    expect(created).not.toContain("kj:hu");
    const issue = calls.find((a) => a[1] === "create" && a[0] === "issue");
    expect(issue).toEqual(expect.arrayContaining(["-R", REPO, "--label", "kj:hu", "--label", "kj:pending"]));
    const body = issue[issue.indexOf("--body") + 1];
    expect(body).toMatch(/- redirects[\s\S]*- e2e login[\s\S]*KJC-TSK-9/);
  });

  // KJC-BUG-0393: gh prints NOTHING (not "[]") when a --json listing matches nothing.
  it("works in a repo with no kj labels yet, where gh label list prints nothing", async () => {
    const { run, calls } = fakeGh({
      "label list": { exitCode: 0, stdout: "" },
      "issue view": LABELLED,
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/3\n" },
    });
    expect(await createHu({ repo: REPO, title: "First", run })).toMatchObject({ short_id: "HU-3" });
    expect(calls.filter((a) => a[1] === "create" && a[0] === "label")).toHaveLength(9);
    expect(await listHus({ repo: REPO, run: fakeGh({ "issue list": { exitCode: 0, stdout: "" } }).run })).toEqual([]);
  });

  // HU-3533: the tier is a label a person can change on the board, and its reason a line of the body.
  it("labels the issue with its tier and writes the reason in the body", async () => {
    const { run, calls } = fakeGh({
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/5\n" },
      "issue view": { exitCode: 0, stdout: JSON.stringify({ labels: [{ name: "kj:hu" }, { name: "kj:pending" }, { name: "kj:tier:deep" }] }) },
    });
    await createHu({ repo: REPO, title: "Rotate keys", tier: { level: "deep", reason: "secrets" }, run });
    const issue = calls.find((a) => a[1] === "create" && a[0] === "issue");
    expect(issue).toEqual(expect.arrayContaining(["--label", "kj:tier:deep"]));
    expect(issue[issue.indexOf("--body") + 1]).toMatch(/^Tier: deep - secrets$/m);
    expect(calls.some((a) => a[0] === "issue" && a[1] === "edit")).toBe(false);
    await expect(createHu({ repo: REPO, title: "x", tier: { level: "huge" }, run })).rejects.toThrow(/tier "huge"/);
  });

  it("tells no network apart from GitHub saying no, and never invents an id", async () => {
    const offline = fakeGh({ "label list": { exitCode: 1, stderr: "error connecting to api.github.com: dial tcp: lookup api.github.com: no such host" } });
    await expect(createHu({ repo: REPO, title: "x", run: offline.run })).rejects.toBeInstanceOf(BoardOfflineError);
    const rejected = fakeGh({ "label list": { exitCode: 0, stdout: "[]" }, "issue create": { exitCode: 1, stderr: "HTTP 403: Resource not accessible by integration" } });
    await expect(createHu({ repo: REPO, title: "x", run: rejected.run })).rejects.toBeInstanceOf(BoardRejectedError);
  });
});

describe("listHus", () => {
  it("reads every kj:hu issue with its status label and who holds it", async () => {
    const issues = [
      { number: 7, title: "A", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:running" }], assignees: [{ login: "jorgecasar" }] },
      { number: 8, title: "B", state: "CLOSED", labels: [{ name: "kj:hu" }, { name: "kj:done" }], assignees: [], body: "## Tests\n\n- t\n\nRef: KJC-TSK-0042\n\n<!-- kj:hu -->" },
    ];
    const { run, calls } = fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify(issues) } });
    // KJC-BUG-0443: the tracker reference kj hu add --ref wrote in the body comes back.
    expect(await listHus({ repo: REPO, run })).toEqual([
      { short_id: "HU-7", number: 7, title: "A", status: "running", claimed_by: "jorgecasar", ref: null, tier: null, task_type: null, acceptance_criteria: [], acceptance_tests: [] },
      { short_id: "HU-8", number: 8, title: "B", status: "done", claimed_by: null, ref: "KJC-TSK-0042", tier: null, task_type: null, acceptance_criteria: [], acceptance_tests: ["t"] },
    ]);
    expect(calls[0]).toEqual(expect.arrayContaining(["--label", "kj:hu", "--state", "all"]));
  });

  // HU-3533: the label wins; the body's reason only stays when it speaks of the same level.
  it("reads the tier from its label, with the body's reason while the level is the one written", async () => {
    const hu = (number, tierLabels, body) => ({ number, title: "T", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }, ...tierLabels.map((name) => ({ name }))], assignees: [], body });
    const listing = (issues) => listHus({ repo: REPO, run: fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify(issues) } }).run });
    const tiers = (await listing([hu(1, ["kj:tier:deep"], "Tier: deep - secrets\n"), hu(2, ["kj:tier:standard"], "Tier: trivial - one line\n")])).map((h) => h.tier);
    expect(tiers).toEqual([{ level: "deep", reason: "secrets" }, { level: "standard", reason: null }]);
    await expect(listing([hu(3, ["kj:tier:deep", "kj:tier:trivial"], "")])).rejects.toThrow(/HU-3.*tier label/);
  });

  // HU-5419: kj test and kj code read the criteria createHu wrote in the body.
  it("reads the acceptance criteria createHu wrote, stopping at the next section", async () => {
    const hu = (body) => ({ number: 1, title: "T", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }], assignees: [], body });
    const criteria = async (body) => (await listHus({ repo: REPO, run: fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify([hu(body)]) } }).run }))[0].acceptance_criteria;
    expect(await criteria("## Acceptance criteria\n- Given a\n- Then b\n\nRef: KJC-TSK-0042\n\nTier: deep - secrets\n\n<!-- kj:hu -->")).toEqual(["Given a", "Then b"]);
    expect(await criteria("Ref: KJC-TSK-0042\n\n<!-- kj:hu -->")).toEqual([]);
    expect(await criteria("## Acceptance criteria\n- a\n\n## Tests\n- t\n\n<!-- kj:hu -->")).toEqual(["a"]);
    expect(await criteria(undefined)).toEqual([]);
  });

  // HU-5531: what createHu wrote for kj hu add --ac / --tests is what the card read from the board carries.
  it("reads back the criteria and the tests createHu wrote in the body", async () => {
    const created = fakeGh({
      "label list": { exitCode: 0, stdout: "[]" },
      "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/5\n" },
      "issue view": LABELLED,
    });
    const tests = ["npm test", "npx vitest run tests/a.test.js"];
    await createHu({ repo: REPO, title: "T", acceptanceCriteria: ["Given a"], tests, ref: "KJC-TSK-0042", run: created.run });
    const create = created.calls.find((a) => a[0] === "issue" && a[1] === "create");
    const body = create[create.indexOf("--body") + 1];
    const issue = { number: 5, title: "T", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }], assignees: [], body };
    const listed = fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify([issue]) } });
    const [hu] = await listHus({ repo: REPO, run: listed.run });
    expect(hu.acceptance_criteria).toEqual(["Given a"]);
    expect(hu.acceptance_tests).toEqual(tests);
  });

  it("fails loudly on an issue with no status label or two of them", async () => {
    const issues = [{ number: 9, title: "C", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:done" }, { name: "kj:running" }], assignees: [] }];
    const { run } = fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify(issues) } });
    await expect(listHus({ repo: REPO, run })).rejects.toThrow(/HU-9.*status label/);
  });
});

// The issue as gh issue view shows it.
const viewing = ({ status = "pending", state = "OPEN", assignees = [] } = {}) => ({
  exitCode: 0, stdout: JSON.stringify({ state, labels: [{ name: "kj:hu" }, { name: `kj:${status}` }], assignees: assignees.map((login) => ({ login })) }),
});

describe("setStatus", () => {
  // Reads before and after the edit; `after` is what the issue holds once kj wrote it.
  const moving = (before, after) => {
    let views = 0;
    return fakeGh({ "issue view": () => (views++ === 0 ? viewing(before) : viewing(after)) });
  };

  it("leaves only the new status label, closing the issue when the HU is done and reopening it otherwise", async () => {
    const done = moving({ status: "running" }, { status: "done" });
    await setStatus({ repo: REPO, number: 7, status: "done", run: done.run });
    const edit = done.calls.find((a) => a[1] === "edit");
    expect(edit).toEqual(expect.arrayContaining(["--add-label", "kj:done", "--remove-label", "kj:running", "--remove-label", "kj:failed"]));
    const removed = edit.filter((_, i) => edit[i - 1] === "--remove-label");
    expect(removed).toEqual(["kj:pending", "kj:running", "kj:failed", "kj:skipped"]);
    expect(done.calls.some((a) => a[1] === "close")).toBe(true);
    const back = moving({ status: "done", state: "CLOSED" }, { status: "pending", state: "CLOSED" });
    await setStatus({ repo: REPO, number: 7, status: "pending", run: back.run });
    expect(back.calls.some((a) => a[1] === "reopen")).toBe(true);
  });

  it("says so when someone else moved it at the same time", async () => {
    const race = moving({ status: "running" }, { status: "failed" });
    await expect(setStatus({ repo: REPO, number: 7, status: "done", run: race.run })).rejects.toThrow(/moved to failed at the same time/);
  });

  it("refuses a status that is not one of kj's", async () => {
    await expect(setStatus({ repo: REPO, number: 7, status: "doing", run: fakeGh({}).run })).rejects.toThrow(/invalid status "doing"/);
  });
});

// KJC-BUG-0392: HU-0104 (a local id) once resolved to issue #104, which is no HU at all.
describe("an issue that is not a kj HU", () => {
  it("is never moved or claimed", async () => {
    const plain = fakeGh({ "issue view": { exitCode: 0, stdout: JSON.stringify({ state: "OPEN", labels: [{ name: "bug" }], assignees: [] }) } });
    await expect(setStatus({ repo: REPO, number: 104, status: "done", run: plain.run })).rejects.toThrow(/issue #104 is not a kj HU/);
    await expect(claim({ repo: REPO, number: 104, who: "manufosela", run: plain.run })).rejects.toThrow(/not a kj HU/);
    expect(plain.calls.some((a) => a[1] === "edit")).toBe(false);
  });
});

describe("assertNotHeld", () => {
  it("refuses only a running HU someone else holds", async () => {
    const held = fakeGh({ "issue view": viewing({ status: "running", assignees: ["jorgecasar"] }) });
    await expect(assertNotHeld({ repo: REPO, number: 7, who: "manufosela", run: held.run })).rejects.toBeInstanceOf(HuClaimedError);
    await expect(assertNotHeld({ repo: REPO, number: 7, who: "jorgecasar", run: held.run })).resolves.toBeUndefined();
    const done = fakeGh({ "issue view": viewing({ status: "done", assignees: ["jorgecasar"] }) });
    await expect(assertNotHeld({ repo: REPO, number: 7, who: "manufosela", run: done.run })).resolves.toBeUndefined();
  });
});

describe("claim", () => {
  it("assigns a free HU to whoever starts it", async () => {
    let views = 0;
    const { run, calls } = fakeGh({ "issue view": () => (views++ === 0 ? viewing() : viewing({ assignees: ["manufosela"] })) });
    expect(await claim({ repo: REPO, number: 7, who: "manufosela", run })).toEqual({ claimed_by: "manufosela" });
    expect(calls).toContainEqual(expect.arrayContaining(["edit", "7", "--add-assignee", "manufosela"]));
  });

  it("refuses a running HU someone else holds, and --release takes it over explicitly", async () => {
    const held = fakeGh({ "issue view": viewing({ status: "running", assignees: ["jorgecasar"] }) });
    await expect(claim({ repo: REPO, number: 7, who: "manufosela", run: held.run })).rejects.toBeInstanceOf(HuClaimedError);
    await expect(claim({ repo: REPO, number: 7, who: "manufosela", run: held.run })).rejects.toThrow(/HU-7 is held by jorgecasar/);
    // A release keeps it even against a rival that sorts first, and still checks it ends alone.
    const seen = [viewing({ status: "running", assignees: ["jorgecasar"] }), viewing({ status: "running", assignees: ["jorgecasar", "manufosela"] }), viewing({ status: "running", assignees: ["manufosela"] })];
    let views = 0;
    const taken = fakeGh({ "issue view": () => seen[Math.min(views++, 2)] });
    expect(await claim({ repo: REPO, number: 7, who: "manufosela", release: true, run: taken.run })).toEqual({ claimed_by: "manufosela" });
    expect(taken.calls).toContainEqual(expect.arrayContaining(["--add-assignee", "manufosela", "--remove-assignee", "jorgecasar"]));
    expect(views).toBe(3);
  });

  it("two claims at once leave one holder: the first login in order keeps it, the other backs off", async () => {
    // Both saw it free; read back, both are assigned.
    // Views in order: free, both assigned, and (for the winner) alone after removing the rival.
    const race = (final) => {
      const seen = [viewing(), viewing({ assignees: ["jorgecasar", "manufosela"] }), viewing({ assignees: final })];
      let views = 0;
      return fakeGh({ "issue view": () => seen[Math.min(views++, 2)] });
    };
    const loser = race(["jorgecasar"]);
    await expect(claim({ repo: REPO, number: 7, who: "manufosela", run: loser.run })).rejects.toThrow(/claimed at the same time by jorgecasar/);
    expect(loser.calls.at(-1)).toEqual(expect.arrayContaining(["--remove-assignee", "manufosela"]));
    const winner = race(["jorgecasar"]);
    expect(await claim({ repo: REPO, number: 7, who: "jorgecasar", run: winner.run })).toEqual({ claimed_by: "jorgecasar" });
    expect(winner.calls).toContainEqual(expect.arrayContaining(["--remove-assignee", "manufosela"]));
    await expect(claim({ repo: REPO, number: 7, who: "jorgecasar", run: race(["jorgecasar", "manufosela"]).run })).rejects.toThrow(/after a concurrent claim/);
  });
});


describe("HU-6078 task type in GitHub issues", () => {
  const issue = (body) => ({ number: 73, title: "Tests", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }], assignees: [], body });
  const listing = (body) => listHus({ repo: REPO, run: fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify([issue(body)]) } }).run });

  it("writes a type only when supplied and reads the created type back", async () => {
    const created = fakeGh({ "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/73" }, "issue view": LABELLED });
    await createHu({ repo: REPO, title: "Tests", acceptanceCriteria: ["works"], taskType: "add-tests", run: created.run });
    const args = created.calls.find((a) => a[0] === "issue" && a[1] === "create");
    const body = args[args.indexOf("--body") + 1];
    expect(body).toMatch(/^Type: add-tests$/m);
    expect((await listing(body))[0].task_type).toBe("add-tests");
    const untyped = fakeGh({ "issue create": { exitCode: 0, stdout: "https://github.com/acme/app/issues/73" }, "issue view": LABELLED });
    await createHu({ repo: REPO, title: "Tests", run: untyped.run });
    const plain = untyped.calls.find((a) => a[0] === "issue" && a[1] === "create");
    expect(plain[plain.indexOf("--body") + 1]).not.toMatch(/^Type:/m);
    expect((await listing(plain[plain.indexOf("--body") + 1]))[0].task_type).toBeNull();
  });

  it("reads a manually written type line, not text in a sentence or a criterion", async () => {
    expect((await listing(`Description

Type: add-tests

<!-- kj:hu -->`))[0].task_type).toBe("add-tests");
    expect((await listing(`Mention Type: add-tests here

## Acceptance criteria
- Type: add-tests

<!-- kj:hu -->`))[0].task_type).toBeNull();
  });

  it("lists unknown and valid types together without rejecting the board", async () => {
    const issues = [{ ...issue("Type: Bug"), number: 73 }, { ...issue("Type: add-tests"), number: 74 }];
    const run = fakeGh({ "issue list": { exitCode: 0, stdout: JSON.stringify(issues) } }).run;
    expect(await listHus({ repo: REPO, run })).toEqual([
      expect.objectContaining({ short_id: "HU-73", task_type: "Bug" }),
      expect.objectContaining({ short_id: "HU-74", task_type: "add-tests" }),
    ]);
    expect((await listing("Type:   \n"))[0].task_type).toBeNull();
  });

  it("rejects an unknown type before creating anything", async () => {
    const { run, calls } = fakeGh({});
    await expect(createHu({ repo: REPO, title: "Tests", taskType: "MARKER_INVALID", run })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
