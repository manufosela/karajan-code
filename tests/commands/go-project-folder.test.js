// HU-9: the real `kj go` stops in a folder that is no project, with the exit code agents
// already wait on, and leaves the folder as it was.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enterProjectFolder } from "../../src/start/project-folder.js";

const KJ = path.resolve("bin/kj.js");
let home;
const kjGo = (cwd, ...flags) => spawnSync(process.execPath, [KJ, "go", ...flags], {
  cwd, encoding: "utf8", timeout: 60000,
  env: { ...process.env, HOME: home, USERPROFILE: home, KARAJAN_HOME: path.join(home, ".karajan") },
});

beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-go-folder-"))); });
afterEach(() => { process.exitCode = 0; fs.rmSync(home, { recursive: true, force: true }); });

describe("kj go outside a project", () => {
  it("exits 3 in an empty folder, says both ways to go on and writes nothing", () => {
    const dir = path.join(home, "empty");
    fs.mkdirSync(dir);
    const { status, stdout } = kjGo(dir);
    expect(status).toBe(3);
    expect(stdout).toContain("PENDING USER ACTION");
    expect(stdout).toContain("kj go --new");
    expect(stdout).toContain("cd <your project>");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("exits 3 in Downloads also with --new, and offers a folder of its own", () => {
    const dir = path.join(home, "Downloads");
    fs.mkdirSync(dir);
    const { status, stdout } = kjGo(dir, "--new");
    expect(status).toBe(3);
    expect(stdout).toContain("mkdir <name> && cd <name> && kj go --new");
    expect(stdout).not.toContain("start a new project here");
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe("enterProjectFolder", () => {
  const enter = (cwd, flags = {}) => {
    const deps = { cwd, home, print: vi.fn(), chdir: vi.fn() };
    return { entered: enterProjectFolder({ flags, ...deps }), ...deps };
  };

  it("moves to the root of the repo and says so", () => {
    const root = path.join(home, "app");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: root });
    const { entered, chdir, print } = enter(path.join(root, "src"));
    expect(entered).toBe(true);
    expect(chdir).toHaveBeenCalledExactlyOnceWith(root);
    expect(print.mock.calls.flat().join("\n")).toContain(root);
  });

  it("stays in the project folder", () => {
    const root = path.join(home, "app");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "index.js"), "");
    const { entered, chdir, print } = enter(root);
    expect([entered, chdir.mock.calls, print.mock.calls]).toEqual([true, [], []]);
  });

  it("starts a new project in an empty folder with --new", () => {
    const root = path.join(home, "app");
    fs.mkdirSync(root);
    expect(enter(root, { new: true }).entered).toBe(true);
  });
});
