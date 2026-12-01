// HU-5235 (ADR 0071): in Bash the lane guard denies a literal path into a lane another live session holds; what
// it cannot read is denied while any other lane is held, and passes, warned once per session and recorded, when none is.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { declareTestIdentity } from "./_test-identity.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";

pinSentinelLanguage("en");
let dir, lanes, pre, idEnv, n = 0;
const hook = (session_id, tool_name, tool_input, cwd, role = "") => spawnSync("node", [pre], { input: JSON.stringify({ session_id, tool_name, tool_input, cwd }), encoding: "utf8", cwd,
  env: { ...process.env, ...idEnv, KJ_POLICY_ROLE: role,KJ_SENTINEL_OFF: "" } });
const bash = (command, session = `s${++n}`, cwd = dir) => hook(session, "Bash", { command }, cwd);
const told = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "");
const traced = (name, session) => {
  const file = path.join(dir, ".karajan", "traces", name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.sid === session) : [];
};

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-lane-warns-")));
  lanes = path.join(dir, ".kj", "worktrees");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "a.js"), "x\n");
  execSync("git init -q -b main && git add src && git -c user.name=t -c user.email=t@example.invalid commit -q -m init", { cwd: dir });
  for (const lane of ["held", "mine", "held two"]) execSync(`git worktree add -q --detach ".kj/worktrees/${lane}"`, { cwd: dir });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  pre = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
  // Three other sessions hold two lanes and the main checkout; m1 works in "mine".
  for (const [session, top] of [["h1", path.join(lanes, "held")], ["h2", path.join(lanes, "held two")], ["h3", dir], ["m1", path.join(lanes, "mine")]]) hook(session, "Edit", { file_path: path.join(top, "notes.md") }, top);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a literal path into a held lane is denied wherever it is", () => {
  it.each([
    "cd /tmp && rm <L>/held/src/a.js", "cd nowhere; rm .kj/worktrees/held/src/a.js", "cd $X && rm .kj/worktrees/held/src/a.js",
    "echo $(rm <L>/held/src/a.js)",
    "rm $VAR <L>/held/src/a.js", "rm <L>/held/$VAR", "for f in a b; do rm <L>/held/$f; done",
    "cd .kj/worktrees/held && rm src/a.js", "cd src/a.js; rm .kj/worktrees/held/src/a.js", "cd src > .kj/worktrees/held/out",
  ])("%s", (command) => {
    const r = bash(command.replaceAll("<L>", lanes));
    expect(r.stderr).toContain("lives in another lane");
    expect([r.status, r.stdout, traced("warnings.jsonl", `s${n}`)]).toEqual([2, "", []]);
  });

  it.each([["cd ../../../src && rm a.js", true], ["cd src; cd nowhere; rm a.js ./b.js", false], ["cd ../held && git log -1", false]])("from a lane, %s: %s", (command, seen) => {
    expect(bash(command, "m1", path.join(lanes, "mine")).stderr.includes("lives in another lane")).toBe(seen);
  });
});

// What a cd, a substitution, a loop or a nested shell would do in a held lane: never followed, so never read.
const INTO_HELD = ["cd .kj/worktrees/held && rm x", "cd \".kj/worktrees/held two\" && rm x", "cd .kj/worktrees && rm -rf held", "echo $(cd .kj && rm -rf held)", "echo `<L>/held/run.sh`",
  "for d in held; do cd .kj; rm -rf $d; done", "sh -c 'cd .kj/worktrees/held && rm x'", "sh -c 'cd .kj; rm -rf held'", "(cd .kj); rm -rf held", "rm \"<L>/held two/src/a.js\"", "rm <L>/held\\ two/src/a.js"];

const UNREAD = [
  ["shell_expansion_tool", "for f in src/a.js; do node $f; done", "shell expansion"], ["shell_expansion_tool", "sed '$p' src/a.js", "shell expansion"],
  ["cd_mutator", "cd src && pnpm test", "cd/pushd in a mutating command"], ["redirect_variable", "echo 'a >$b' | tee /tmp/z; true", "redirection with a target after a variable"],
  ...["git commit -m \"release $(date +%F)\"", "rsync -n \"/a dir/x y\" /tmp/z"].map((c) => ["command_substitution", c, "command substitution or a quoted path with spaces"]),
];
// HU-5241: the same shapes, proven to only read, are not judged at all.
const PROVEN = ["for f in src/a.js; do cat $f; done", "sed -n '$p' src/a.js", "echo 'a >$b' | wc -c; true", "cd src && cat $F"];
const store = () => path.join(dir, ".git", "kj-lanes");
const freeLanes = () => fs.rmSync(store(), { recursive: true, force: true });
const otherMark = (text) => { freeLanes(); fs.mkdirSync(store()); fs.writeFileSync(path.join(store(), "session-other.json"), text); };

describe("what it cannot read is denied while another live session holds another lane", () => {
  it.each(UNREAD)("%s: %s", (kind, command, says) => {
    const r = bash(command, `d${++n}`);
    expect([r.status, r.stdout, traced("warnings.jsonl", `d${n}`)]).toEqual([2, "", []]);
    expect(r.stderr).toMatch(new RegExp(`${says}[^]*another lane of this repo: /.+, /.+ \\(\\+1\\) \\(ADR 0071\\)`));
    expect(traced("denials.jsonl", `d${n}`)).toMatchObject([{ input: { command }, why: expect.stringContaining(says) }]);
    const marks = fs.readdirSync(store()).map((f) => JSON.parse(fs.readFileSync(path.join(store(), f), "utf8")));
    expect(marks.find((m) => m.sid === `d${n}`)).toMatchObject({ lane: dir, held: {} });
  });

  it.each(INTO_HELD)("into the held lane: %s", (command) => {
    expect(bash(command.replaceAll("<L>", lanes))).toMatchObject({ status: 2, stdout: "", stderr: expect.stringMatching(/lives in another lane|\(ADR 0071\)/) });
  });

  it.each(PROVEN)("proven to only read, it passes silently with lanes held: %s", (command) => {
    expect(bash(command)).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  const now = Date.now();
  it.each([
    ["it is in it", { lane: "/l", at: now }, 2], ["it wrote there", { lane: "<own>", at: now, held: { "/l": now } }, 2],
    ["its marks expired", { lane: "/l", at: 0, held: { "/l": 0 } }, 0], ["it shares the session's own lane", { lane: "<own>", at: now, held: { "<own>": now } }, 0],
  ])("held means what holdLane says: %s", (_, mark, code) => {
    otherMark(JSON.stringify({ sid: "other", ...mark }).replaceAll("<own>", dir));
    for (const role of ["", "coder"]) {
      const r = hook(`s${++n}`, "Bash", { command: "cd src && pnpm test" }, dir, role);
      expect([r.status, r.stderr.includes("of this repo: /l (ADR 0071)")]).toEqual([code, code === 2]);
    }
  });

  it.each([["a mark that does not parse", () => otherMark("{")], ["a store that is no folder", () => { freeLanes(); fs.writeFileSync(store(), ""); }]])("lanes it cannot read deny: %s", (_, breakStore) => {
    breakStore();
    for (const [, command] of UNREAD) expect(bash(command), command).toMatchObject({ status: 2, stderr: expect.stringContaining("cannot be known which lanes") });
  });

  it("a runner's subprocess writes no mark: with no store yet, none is held", () => {
    freeLanes();
    expect([hook("r1", "Bash", { command: "cd src && pnpm test" }, dir, "coder").status, fs.existsSync(store())]).toEqual([0, false]);
  });
});

describe("with no other lane held, what it cannot read passes with a warning said once per session", () => {
  beforeEach(freeLanes);
  it.each(UNREAD)("%s: %s", (kind, command, says) => {
    const first = bash(command, `w${++n}`);
    expect([first.status, Object.keys(JSON.parse(first.stdout).hookSpecificOutput)]).toEqual([0, ["hookEventName", "additionalContext"]]);
    expect(told(first)).toMatch(new RegExp(`${says}[^]*let it through[^]*#cross-lane`));
    expect(bash(command, `w${n}`)).toMatchObject({ status: 0, stdout: "" });
    const entry = { at: expect.any(String), sid: `w${n}`, tool: "Bash", kind, sha: createHash("sha256").update(command).digest("hex").slice(0, 12) };
    expect(traced("warnings.jsonl", `w${n}`)).toEqual([entry, entry]);
    expect(traced("denials.jsonl", `w${n}`)).toEqual([]);
  });

  it("the record keeps no text of the command, so no secret in it", () => {
    expect(bash("cd src && API_TOKEN=tok-not-real pnpm test --key=val-not-real", "t1").status).toBe(0);
    expect(traced("warnings.jsonl", "t1")).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, ".karajan", "traces", "warnings.jsonl"), "utf8")).not.toMatch(/not-real|API_TOKEN|pnpm|src/);
  });

  it.each(INTO_HELD)("with the lane free: %s", (command) => {
    const r = bash(command.replaceAll("<L>", lanes));
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(told(r)).toContain("let it through");
  });

  it("several kinds go in one JSON, once each, and another session is told again", () => {
    for (const session of ["x1", "x2"]) expect(told(bash("cd src && node $F", session))).toMatch(/cd\/pushd[\s\S]*shell expansion/);
  });

  it("a later gate's deny neither says the warning nor spends it", () => {
    expect(bash("cd src && git add -A", "y1").stdout).toBe("");
    expect(traced("warnings.jsonl", "y1")).toEqual([]);
    expect(told(bash("cd src && pnpm test", "y1"))).toContain("cd/pushd");
  });
});
