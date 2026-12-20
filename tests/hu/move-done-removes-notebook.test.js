// HU-5720: kj hu move <id> done removes .karajan/notebooks/<id>.md from inside checked dirs (inPlainDir)
// under the card lock, keeps it when held and says why, stays silent when absent, and never follows links outside.
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backlogPlan, huCommand } from "../../src/commands/hu.js";
import { savePlan } from "../../src/plan/plan-store.js";

const ORIG_CWD = process.cwd();
const CARD_FILE_RE = /(^|[/\\])HU-7\.(md|lock(\.[^/\\]+)*)$/;
let startDir, repo, outside, backup, moveSeq, logs, warns, errors;

const notebooks = (name = "") => join(repo, ".karajan", "notebooks", name);
const plant = (root, rel, content) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), content); };
const isBareStep = (arg, name) => arg === name || arg === `./${name}`;
const isBareName = (p) => typeof p === "string" && p.length > 0 && p !== "." && p !== ".." && !/[/\\]/.test(p);
const isBareCardOp = (o, dir) => o.cwd === dir && isBareName(o.path) && (o.to === undefined || isBareName(o.to));
const isUnder = (dir, root) => dir === root || dir.startsWith(`${root}/`);
const swapWithLink = (targetPath, linkTarget) => { renameSync(targetPath, join(backup, `moved-${moveSeq++}`)); symlinkSync(linkTarget, targetPath); };
const lockFreedByBareNames = (ops) => {
  const renamed = new Set(ops.filter((o) => o.kind === "rename" && o.path === "HU-7.lock" && isBareName(o.to)).map((o) => o.to));
  return ops.some((o) => o.kind === "remove" && (o.path === "HU-7.lock" || renamed.has(o.path)));
};
const clearOutput = () => { logs.length = 0; warns.length = 0; errors.length = 0; };
const extraOutputFor = (id) => [
  ...warns, ...errors,
  ...logs.flatMap((line) => line.split("\n")).filter((line) => line.trim() && line.trim() !== `✓ ${id} → done`),
].join("\n");

const localDeps = (overrides = {}) => ({ boardConfig: async () => ({ backend: "local" }), who: "dev", skills: async () => ({ skills: [] }), ...overrides });
const sharedDeps = ({ status = "running", id = "HU-7", claimedBy = "dev" } = {}) => ({
  boardConfig: async () => ({ backend: "github", repo: "acme/app" }), who: "dev", pinGhIdentity: () => {}, writeMirror: async () => {},
  listTeamHus: async () => [{ short_id: id, number: 7, title: "MARKER_SHARED_CARD", status, claimed_by: claimedBy, ref: null }],
  claimTeamHu: async () => {}, assertNotHeld: async () => {}, setTeamStatus: async () => {},
});
const move = (id, status, { flags = {}, deps = localDeps() } = {}) =>
  huCommand({ config: { projectDir: repo }, action: "move", args: [id, status], flags, deps });
const moveSettled = (id, status, opts) =>
  move(id, status, opts).then((result) => ({ threw: false, result }), (err) => ({ threw: true, error: err.message }));

async function seedLocalCard(id = "HU-7", status = "running") {
  await huCommand({ config: { projectDir: repo }, action: "add", args: [`MARKER_CARD_${id}`], flags: { id, json: true, ac: ["it works"] }, deps: localDeps() });
  if (status !== "pending") await move(id, status, { flags: { json: true } });
  clearOutput();
}

// HU-5771: kj hu add refuses these ids now; a plan file can still carry one.
async function seedHostileCard(id) {
  const plan = await backlogPlan(repo);
  plan.hus.push({ id: `hu_hostile_${plan.hus.length}`, short_id: id, title: `MARKER_CARD_${id}`, status: "running" });
  await savePlan(repo, plan);
}

function traceDirsAndCardOps(notebooksDir) {
  const [chdirs, fileOps, realChdir] = [[], [], process.chdir.bind(process)];
  let lockHeldDuringRemove = false;
  vi.spyOn(process, "chdir").mockImplementation((target) => {
    const before = process.cwd();
    try { const out = realChdir(target); chdirs.push({ arg: target, before, after: process.cwd() }); return out; }
    catch (err) { chdirs.push({ arg: target, before, threw: true }); throw err; }
  });
  for (const [method, kind] of [["openSync", "open"], ["writeFileSync", "create"], ["rmSync", "remove"], ["unlinkSync", "remove"], ["lstatSync", "stat"], ["statSync", "stat"]]) {
    const real = fs[method].bind(fs);
    vi.spyOn(fs, method).mockImplementation((target, ...rest) => {
      if (typeof target === "string" && CARD_FILE_RE.test(target)) {
        if (kind === "remove" && /(^|[/\\])HU-7\.md$/.test(target) && existsSync(join(notebooksDir, "HU-7.lock"))) lockHeldDuringRemove = true;
        fileOps.push({ kind, method, path: target, cwd: process.cwd() });
      }
      return real(target, ...rest);
    });
  }
  for (const [method, kind] of [["renameSync", "rename"], ["linkSync", "link"]]) {
    const real = fs[method].bind(fs);
    vi.spyOn(fs, method).mockImplementation((from, to) => {
      if ((typeof from === "string" && CARD_FILE_RE.test(from)) || (typeof to === "string" && CARD_FILE_RE.test(to))) {
        fileOps.push({ kind, method, path: from, to, cwd: process.cwd() });
      }
      return real(from, to);
    });
  }
  return { chdirs, fileOps, wasLockHeldDuringRemove: () => lockHeldDuringRemove };
}

beforeEach(() => {
  [startDir, repo, outside, backup] = ["kj-nb-close-start-", "kj-nb-close-repo-", "kj-nb-close-out-", "kj-nb-close-bak-"]
    .map((p) => realpathSync(mkdtempSync(join(tmpdir(), p))));
  moveSeq = 0;
  [logs, warns, errors] = [[], [], []];
  vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.map(String).join(" ")));
  vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.map(String).join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a) => errors.push(a.map(String).join(" ")));
  process.chdir(startDir);
});

afterEach(() => {
  process.chdir(ORIG_CWD);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  for (const dir of [startDir, repo, outside, backup]) rmSync(dir, { recursive: true, force: true });
});

describe("kj hu move <id> done removes the card notebook (HU-5720)", () => {
  it("removes .karajan/notebooks/<id>.md from inside checked dirs while holding the card lock, leaves sibling notebooks, and restores cwd", async () => {
    await seedLocalCard("HU-7", "running");
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_NOTEBOOK_LOCAL\n");
    plant(repo, ".karajan/notebooks/HU-99.md", "MARKER_OTHER_NOTEBOOK\n");
    const [karajanDir, notebooksDir] = [join(repo, ".karajan"), notebooks()];
    const trace = traceDirsAndCardOps(notebooksDir);

    const result = await move("HU-7", "done");
    const enteredKarajan = trace.chdirs.filter((c) => c.after === karajanDir);
    const enteredNotebooks = trace.chdirs.filter((c) => c.after === notebooksDir);

    expect(result).toMatchObject({ status: "done" });
    expect(existsSync(notebooks("HU-7.md"))).toBe(false);
    expect(readdirSync(notebooksDir)).toEqual(["HU-99.md"]);
    expect(readFileSync(notebooks("HU-99.md"), "utf8")).toBe("MARKER_OTHER_NOTEBOOK\n");
    expect(enteredKarajan.length).toBeGreaterThan(0);
    expect(enteredKarajan.every((c) => c.before === repo && isBareStep(c.arg, ".karajan"))).toBe(true);
    expect(enteredNotebooks.length).toBeGreaterThan(0);
    expect(enteredNotebooks.every((c) => c.before === karajanDir && isBareStep(c.arg, "notebooks"))).toBe(true);
    expect(trace.chdirs.some((c) => typeof c.arg === "string" && /\.karajan[/\\]notebooks/.test(c.arg))).toBe(false);
    expect(trace.fileOps.some((o) => (o.kind === "open" || o.kind === "create") && o.path === "HU-7.lock")).toBe(true);
    expect(trace.fileOps.some((o) => o.kind === "remove" && o.path === "HU-7.md")).toBe(true);
    expect(trace.wasLockHeldDuringRemove()).toBe(true);
    expect(lockFreedByBareNames(trace.fileOps)).toBe(true);
    expect(trace.fileOps.every((o) => isBareCardOp(o, notebooksDir))).toBe(true);
    expect(process.cwd()).toBe(startDir);
  });

  it("removes the notebook on the shared board (by HU id or board alias) and when closing a pending card directly to done", async () => {
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_SHARED_1\n");
    expect(await move("HU-7", "done", { deps: sharedDeps() })).toMatchObject({ id: "HU-7", status: "done" });
    expect([existsSync(notebooks("HU-7.md")), readdirSync(notebooks())]).toEqual([false, []]);

    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_SHARED_ALIAS\n");
    expect(await move("#7", "done", { deps: sharedDeps() })).toMatchObject({ id: "HU-7", status: "done" });
    expect([existsSync(notebooks("HU-7.md")), readdirSync(notebooks())]).toEqual([false, []]);

    await seedLocalCard("HU-8", "pending");
    plant(repo, ".karajan/notebooks/HU-8.md", "MARKER_PENDING_TO_DONE\n");
    expect(await move("HU-8", "done")).toMatchObject({ status: "done" });
    expect([existsSync(notebooks("HU-8.md")), readdirSync(notebooks()), process.cwd()]).toEqual([false, [], startDir]);
  });

  it("keeps the notebook on non-done moves and on a refused move to done", async () => {
    await seedLocalCard("HU-7", "pending");
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_KEEP_OPEN\n");
    for (const status of ["running", "failed", "skipped", "pending", "running"]) {
      await move("HU-7", status, { flags: { json: true }, deps: localDeps({ who: "ana" }) });
    }
    await expect(move("HU-7", "done", { deps: localDeps({ who: "luis" }) })).rejects.toThrow(/reserved by ana/);
    expect([existsSync(notebooks("HU-7.md")), readFileSync(notebooks("HU-7.md"), "utf8"), readdirSync(notebooks()), process.cwd()])
      .toEqual([true, "MARKER_KEEP_OPEN\n", ["HU-7.md"], startDir]);
  });

  it("keeps the notebook and says it was not removed and why when kj notebook or kj review holds the card lock", async () => {
    await seedLocalCard("HU-7", "running");
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_HELD_NOTEBOOK\n");
    plant(repo, ".karajan/notebooks/HU-7.lock", "4242\n");

    const localResult = await move("HU-7", "done");
    const localNote = extraOutputFor("HU-7");
    expect(localResult).toMatchObject({ status: "done" });
    expect([readFileSync(notebooks("HU-7.md"), "utf8"), readFileSync(notebooks("HU-7.lock"), "utf8")]).toEqual(["MARKER_HELD_NOTEBOOK\n", "4242\n"]);
    expect(localNote).toMatch(/HU-7|notebook/i);
    expect(localNote).toMatch(/not removed|kept|left|could not|cannot/i);
    expect(localNote).toMatch(/lock|held|holds|kj notebook|kj review/i);

    clearOutput();
    const jsonResult = await move("HU-7", "done", { flags: { json: true }, deps: sharedDeps() });
    const jsonNote = [...warns, ...errors, JSON.stringify(jsonResult)].join("\n");
    expect(jsonResult).toMatchObject({ id: "HU-7", status: "done" });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0])).toMatchObject({ id: "HU-7", status: "done" });
    expect(jsonNote).toMatch(/not removed|kept|left|could not|cannot/i);
    expect(jsonNote).toMatch(/lock|held|holds|kj notebook|kj review/i);
    expect([readFileSync(notebooks("HU-7.md"), "utf8"), readFileSync(notebooks("HU-7.lock"), "utf8"), process.cwd()])
      .toEqual(["MARKER_HELD_NOTEBOOK\n", "4242\n", startDir]);
  });

  it("leaves a replacement lock untouched if another run replaces the lock while kj removes the notebook", async () => {
    await seedLocalCard("HU-7", "running");
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_REPLACE_LOCK_MD\n");
    let replaced = false;
    for (const method of ["unlinkSync", "rmSync"]) {
      const real = fs[method].bind(fs);
      vi.spyOn(fs, method).mockImplementation((target, ...rest) => {
        if (!replaced && target === "HU-7.md") {
          replaced = true;
          const out = real(target, ...rest);
          real("HU-7.lock");
          writeFileSync("HU-7.lock", "MARKER_OTHER_RUN_LOCK\n");
          return out;
        }
        return real(target, ...rest);
      });
    }

    const result = await move("HU-7", "done");
    expect(result).toMatchObject({ status: "done" });
    expect(replaced).toBe(true);
    expect([existsSync(notebooks("HU-7.md")), existsSync(notebooks("HU-7.lock")), readFileSync(notebooks("HU-7.lock"), "utf8"), process.cwd()])
      .toEqual([false, true, "MARKER_OTHER_RUN_LOCK\n", startDir]);
  });

  it("closes a card with no notebook exactly as today, with no message and without creating .karajan/notebooks", async () => {
    await seedLocalCard("HU-7", "running");
    expect(await move("HU-7", "done")).toMatchObject({ status: "done" });
    expect([logs, warns, errors, existsSync(notebooks())]).toEqual([["✓ HU-7 → done"], [], [], false]);

    clearOutput();
    expect(await move("HU-7", "done", { deps: sharedDeps() })).toMatchObject({ id: "HU-7", status: "done" });
    expect([logs, warns, errors, existsSync(notebooks())]).toEqual([["✓ HU-7 → done"], [], [], false]);

    await seedLocalCard("HU-8", "running");
    plant(repo, ".karajan/notebooks/HU-99.md", "MARKER_OTHER_CARD\n");
    expect(await move("HU-8", "done")).toMatchObject({ status: "done" });
    expect([logs, warns, errors, readdirSync(notebooks()), process.cwd()]).toEqual([["✓ HU-8 → done"], [], [], ["HU-99.md"], startDir]);
  });

  it("never follows a pre-existing symlink at .karajan or .karajan/notebooks nor touches files outside", async () => {
    await seedLocalCard("HU-7", "running");
    plant(outside, "HU-7.md", "MARKER_OUTSIDE_NOTEBOOK\n");
    const outsideBefore = readdirSync(outside, { recursive: true });
    mkdirSync(join(repo, ".karajan"), { recursive: true });
    symlinkSync(outside, notebooks());

    let enteredOutside = false;
    const realChdir = process.chdir.bind(process);
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      const out = realChdir(target);
      if (isUnder(process.cwd(), outside)) enteredOutside = true;
      return out;
    });

    const outcomeNb = await moveSettled("HU-7", "done");
    expect(enteredOutside).toBe(false);
    expect([readFileSync(join(outside, "HU-7.md"), "utf8"), readdirSync(outside, { recursive: true }), process.cwd()])
      .toEqual(["MARKER_OUTSIDE_NOTEBOOK\n", outsideBefore, startDir]);
    expect(outcomeNb.error || extraOutputFor("HU-7")).toMatch(/notebook|link|not a directory|plain/i);

    clearOutput();
    rmSync(join(repo, ".karajan"), { recursive: true, force: true });
    plant(outside, "notebooks/HU-7.md", "MARKER_OUTSIDE_UNDER_KARAJAN\n");
    symlinkSync(outside, join(repo, ".karajan"));

    const outcomeKarajan = await moveSettled("HU-7", "done", { deps: sharedDeps() });
    expect(enteredOutside).toBe(false);
    expect([readFileSync(join(outside, "notebooks", "HU-7.md"), "utf8"), readdirSync(join(outside, "notebooks")), process.cwd()])
      .toEqual(["MARKER_OUTSIDE_UNDER_KARAJAN\n", ["HU-7.md"], startDir]);
    expect(outcomeKarajan.error || extraOutputFor("HU-7")).toMatch(/notebook|link|not a directory|plain/i);
  });

  it.each([
    [".karajan", ".karajan", "notebooks"],
    [".karajan/notebooks", "notebooks", ""],
  ])("stops without touching anything outside when %s is swapped for a link right before entering it", async (linkRel, stepName, outSub) => {
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_LOCAL_BEFORE_SWAP\n");
    plant(outside, join(outSub, "HU-7.md"), "MARKER_OUTSIDE_NOTEBOOK\n");
    const outDir = join(outside, outSub);
    let swapped = false;
    const realChdir = process.chdir.bind(process);
    vi.spyOn(process, "chdir").mockImplementation((target) => {
      if (!swapped && isBareStep(target, stepName)) { swapped = true; swapWithLink(join(repo, linkRel), outside); }
      return realChdir(target);
    });

    const outcome = await moveSettled("HU-7", "done", { deps: sharedDeps() });
    expect(swapped).toBe(true);
    expect([readFileSync(join(outDir, "HU-7.md"), "utf8"), readdirSync(outDir), process.cwd()])
      .toEqual(["MARKER_OUTSIDE_NOTEBOOK\n", ["HU-7.md"], startDir]);
    expect(outcome.error || extraOutputFor("HU-7")).toMatch(/notebook|link|not a directory|plain/i);
  });

  it("never follows a symlink at the notebook file or lock file, nor removes outside when notebooks is swapped after entry", async () => {
    await seedLocalCard("HU-7", "running");
    mkdirSync(notebooks(), { recursive: true });
    plant(outside, "target.md", "MARKER_OUTSIDE_TARGET\n");
    symlinkSync(join(outside, "target.md"), notebooks("HU-7.md"));
    await move("HU-7", "done");
    expect([readFileSync(join(outside, "target.md"), "utf8"), readdirSync(outside), existsSync(notebooks("HU-7.lock"))])
      .toEqual(["MARKER_OUTSIDE_TARGET\n", ["target.md"], false]);

    clearOutput();
    rmSync(notebooks(), { recursive: true, force: true });
    plant(repo, ".karajan/notebooks/HU-8.md", "MARKER_LOCAL_LOCK_LINK\n");
    plant(outside, "target.lock", "MARKER_OUTSIDE_LOCK\n");
    symlinkSync(join(outside, "target.lock"), notebooks("HU-8.lock"));
    await seedLocalCard("HU-8", "running");
    await move("HU-8", "done");
    expect([readFileSync(join(outside, "target.lock"), "utf8"), existsSync(notebooks("HU-8.md"))]).toEqual(["MARKER_OUTSIDE_LOCK\n", true]);
    expect(extraOutputFor("HU-8")).toMatch(/lock|held|holds|not removed|kept|left/i);

    rmSync(notebooks(), { recursive: true, force: true });
    plant(repo, ".karajan/notebooks/HU-9.md", "MARKER_LOCAL_SWAP_INSIDE\n");
    plant(outside, "HU-9.md", "MARKER_OUTSIDE_SWAP_INSIDE\n");
    const realDir = join(repo, ".karajan", "real");
    let swapped = false;
    for (const method of ["unlinkSync", "rmSync"]) {
      const real = fs[method].bind(fs);
      vi.spyOn(fs, method).mockImplementation((target, ...rest) => {
        if (!swapped && target === "HU-9.md") { swapped = true; renameSync(notebooks(), realDir); symlinkSync(outside, notebooks()); }
        return real(target, ...rest);
      });
    }
    await seedLocalCard("HU-9", "running");
    await move("HU-9", "done");
    expect(swapped).toBe(true);
    expect([readFileSync(join(outside, "HU-9.md"), "utf8"), existsSync(join(realDir, "HU-9.md")), process.cwd()])
      .toEqual(["MARKER_OUTSIDE_SWAP_INSIDE\n", false, startDir]);
  });

  it("never removes or touches a file outside .karajan/notebooks when a card id carries path traversal", async () => {
    mkdirSync(notebooks(), { recursive: true });
    plant(outside, "escaped.md", "MARKER_OUTSIDE_ESCAPED\n");
    plant(repo, ".karajan/parent-escaped.md", "MARKER_PARENT_ESCAPED\n");
    const outsideId = relative(notebooks(), join(outside, "escaped"));

    await seedHostileCard(outsideId);
    await move(outsideId, "done");
    await seedHostileCard("../parent-escaped");
    await move("../parent-escaped", "done");

    expect([readFileSync(join(outside, "escaped.md"), "utf8"), readdirSync(outside), readFileSync(join(repo, ".karajan", "parent-escaped.md"), "utf8"), process.cwd()])
      .toEqual(["MARKER_OUTSIDE_ESCAPED\n", ["escaped.md"], "MARKER_PARENT_ESCAPED\n", startDir]);
  });

  it("removes the notebook when a queued move to done is replayed after coming back online, and keeps it on a conflict", async () => {
    const offline = async () => { throw Object.assign(new Error("dial tcp: no such host"), { name: "BoardOfflineError" }); };
    const board = (rows, overrides = {}) => ({ ...sharedDeps(), listTeamHus: async () => rows, ...overrides });
    const row = (number, status) => ({ short_id: `HU-${number}`, number, title: `MARKER_Q_${number}`, status, claimed_by: "dev", ref: null });
    const offlineDeps = board([], { listTeamHus: offline, claimTeamHu: offline, assertNotHeld: offline, setTeamStatus: offline });

    await huCommand({ config: { projectDir: repo }, action: "list", flags: { json: true }, deps: board([row(7, "running"), row(8, "running"), row(9, "pending")]) });
    plant(repo, ".karajan/notebooks/HU-7.md", "MARKER_QUEUED_APPLIED\n");
    plant(repo, ".karajan/notebooks/HU-8.md", "MARKER_QUEUED_CONFLICT\n");
    plant(repo, ".karajan/notebooks/HU-9.md", "MARKER_QUEUED_RUNNING\n");

    const q7 = await move("HU-7", "done", { flags: { json: true }, deps: offlineDeps });
    const q8 = await move("HU-8", "done", { flags: { json: true }, deps: offlineDeps });
    const q9 = await move("HU-9", "running", { flags: { json: true }, deps: offlineDeps });
    expect([q7.queued, q8.queued, q9.queued]).toEqual([true, true, true]);
    expect(readdirSync(notebooks()).toSorted()).toEqual(["HU-7.md", "HU-8.md", "HU-9.md"]);

    clearOutput();
    const applied = [];
    const backOnline = board([row(7, "running"), row(8, "failed"), row(9, "pending")], {
      setTeamStatus: async ({ number, status }) => applied.push(`${number}:${status}`),
    });
    await huCommand({ config: { projectDir: repo }, action: "list", flags: { json: true }, deps: backOnline });

    expect(applied).toEqual(["7:done", "9:running"]);
    expect(warns.join("\n")).toMatch(/HU-8 → done.*not applied/);
    expect(existsSync(notebooks("HU-7.md"))).toBe(false);
    expect([readFileSync(notebooks("HU-8.md"), "utf8"), readFileSync(notebooks("HU-9.md"), "utf8")]).toEqual(["MARKER_QUEUED_CONFLICT\n", "MARKER_QUEUED_RUNNING\n"]);
    expect([readdirSync(notebooks()).toSorted(), process.cwd()]).toEqual([["HU-8.md", "HU-9.md"], startDir]);
  });
});
