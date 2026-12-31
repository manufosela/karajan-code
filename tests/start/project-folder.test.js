// HU-9: kj go prepares whatever folder it runs in. Before it writes anything, plain
// checks decide whether that folder is a project; no model judges it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { judgeProjectFolder } from "../../src/start/project-folder.js";

let home;
const at = (...parts) => path.join(home, ...parts);
const folder = (...parts) => { fs.mkdirSync(at(...parts), { recursive: true }); return at(...parts); };
const file = (...parts) => { folder(...parts.slice(0, -1)); fs.writeFileSync(at(...parts), "x\n"); };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
const repo = (...parts) => { const dir = folder(...parts); git(dir, "init", "-q"); return dir; };
const judge = (dir, opts = {}) => judgeProjectFolder(dir, { home, ...opts });

beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-folder-"))); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("a project goes on without a question", () => {
  it("a repo with files", () => {
    const dir = repo("app");
    file("app", "index.js");
    expect(judge(dir)).toEqual({ dir, stop: null });
  });

  it("files without git", () => {
    file("app", "index.js");
    expect(judge(at("app"))).toEqual({ dir: at("app"), stop: null });
  });

  it("a repo with history whose files are all dotfiles", () => {
    const dir = repo("dots");
    file("dots", ".zshrc");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "init");
    expect(judge(dir).stop).toBe(null);
  });

  it("a folder kj already started to prepare", () => {
    folder("app", ".karajan");
    expect(judge(at("app")).stop).toBe(null);
  });

  it("one that vendors a single repo", () => {
    file("app", "index.js");
    repo("app", "vendor", "lib");
    expect(judge(at("app")).stop).toBe(null);
  });
});

describe("a subfolder of a repo", () => {
  it("is prepared at the root, never as a nested repo", () => {
    const root = repo("app");
    expect(judge(folder("app", "src", "lib"))).toEqual({ dir: root, stop: null });
  });

  it("goes to the root also when it has a .karajan of its own", () => {
    const root = repo("mono");
    folder("mono", "packages", "rag", ".karajan");
    expect(judge(at("mono", "packages", "rag")).dir).toBe(root);
  });

  it("stays where it is when the repo is the home folder (dotfiles)", () => {
    git(home, "init", "-q");
    file("app", "index.js");
    expect(judge(at("app"))).toEqual({ dir: at("app"), stop: null });
  });
});

describe("an empty folder", () => {
  it.each([
    ["nothing at all", () => folder("new")],
    ["a repo with no commit", () => repo("new")],
    ["only tool settings", () => { file("new", ".claude", "settings.json"); return at("new"); }],
  ])("stops with %s, and --new starts a project there", (_, make) => {
    const dir = make();
    expect(judge(dir)).toEqual({ dir, stop: "empty" });
    expect(judge(dir, { isNew: true })).toEqual({ dir, stop: null });
  });
});

describe("a folder that is no project stops, with or without --new", () => {
  const cases = [
    ["the home folder, even as a repo with files", "personal", () => { git(home, "init", "-q"); file("notes.txt"); folder(".karajan"); return home; }],
    ["a folder above the home", "personal", () => path.dirname(home)],
    ["the root of the disk", "personal", () => path.parse(home).root],
    ["Desktop", "personal", () => { file("Desktop", "photo.png"); return at("Desktop"); }],
    ["Documents", "personal", () => folder("Documents")],
    ["Downloads", "personal", () => folder("Downloads")],
    ["one that holds several repos", "several", () => { repo("work", "shop"); repo("work", "blog"); return at("work"); }],
    ["one that holds them in groups", "several", () => { repo("work", "a", "shop"); repo("work", "b", "blog"); return at("work"); }],
  ];
  it.each(cases)("%s", (_, stop, make) => {
    const dir = make();
    expect(judge(dir)).toEqual({ dir, stop });
    expect(judge(dir, { isNew: true })).toEqual({ dir, stop });
  });

  it("a project inside Documents is still a project", () => {
    file("Documents", "app", "index.js");
    expect(judge(at("Documents", "app")).stop).toBe(null);
  });
});
