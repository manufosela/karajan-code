// HU-5254: a session that could write trusted-repos.json would trust the repo it works in.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { declareTestIdentity } from "./_test-identity.js";

let root, repo, user, env;
const at = (...p) => path.join(root, ...p);
const STORE = "trusted-repos.json";
const hook = (tool_name, tool_input) => spawnSync("node", [path.join(repo, ".karajan", "harness", "pretooluse-sentinel.mjs")],
  { input: JSON.stringify({ session_id: "s1", tool_name, tool_input }), encoding: "utf8", cwd: repo, env });
const DENIED = { status: 2, stderr: expect.stringContaining("is part of the supervisor") };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-trust-store-"));
  [repo, user] = [at("repo"), at("user")];
  for (const d of [repo, path.join(user, ".karajan"), at("a"), at("b")]) fs.mkdirSync(d, { recursive: true });
  execSync("git init -q -b main && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m init", { cwd: repo });
  installSentinelHooks({ projectDir: repo });
  placeGuardCopies(repo);
  env = { ...process.env, ...declareTestIdentity(repo), HOME: user, USERPROFILE: user, LC_ALL: "en_US.UTF-8" };
  for (const name of ["KARAJAN_HOME", "KJ_HOME", "KJ_POLICY_ROLE", "KJ_SENTINEL_OFF"]) delete env[name];
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the store of trusted repos is out of an Edit or Write's reach", () => {
  it.each([
    ["KARAJAN_HOME before KJ_HOME", () => ({ KARAJAN_HOME: at("a"), KJ_HOME: at("b") }), () => at("a")],
    ["KJ_HOME alone", () => ({ KJ_HOME: at("b") }), () => at("b")],
    ["neither: ~/.karajan", () => ({}), () => path.join(user, ".karajan")],
    ["a home that does not exist yet", () => ({ KARAJAN_HOME: at("new") }), () => at("new")],
  ])("%s", (_name, vars, home) => {
    Object.assign(env, vars());
    for (const tool of ["Write", "Edit", "MultiEdit"]) expect(hook(tool, { file_path: path.join(home(), STORE) }), tool).toMatchObject(DENIED);
    expect(hook("Write", { file_path: path.join(home(), "notes.json") }).status).toBe(0);
    expect(hook("Write", { file_path: at(STORE) }).status).toBe(0);
  });

  it("judges the real path: a link to the store, or to its folder", () => {
    env.KARAJAN_HOME = at("a");
    fs.symlinkSync(at("a", STORE), at("link.json"));
    fs.symlinkSync(at("a"), at("dir"));
    for (const p of [at("link.json"), at("dir", STORE), `${at("b")}/../a/${STORE}`]) expect(hook("Write", { file_path: p }), p).toMatchObject(DENIED);
  });

  it("judges the file: a hard link to the store, not another file", () => {
    env.KARAJAN_HOME = at("a");
    for (const p of [at("a", STORE), at("other.json")]) fs.writeFileSync(p, "{}");
    fs.linkSync(at("a", STORE), at("hard.json"));
    expect(hook("Edit", { file_path: at("hard.json") })).toMatchObject(DENIED);
    expect(hook("Edit", { file_path: at("other.json") }).status).toBe(0);
  });

  it("a home that cannot be resolved does not block other writes", () => {
    env.KARAJAN_HOME = "/dev/null";
    expect(hook("Write", { file_path: at("x.json") }).status).toBe(0);
  });
});
