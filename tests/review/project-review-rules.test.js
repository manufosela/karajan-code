import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { REVIEW_RULES_TEXT } from "../../src/commands/init-review-rules.js";
import { projectReviewRules } from "../../src/review/project-review-rules.js";

describe("HU-6296: project review rules from the base", () => {
  let root, repo;
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=MARKER_AUTHOR", "-c", "user.email=marker@example.test", ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
  const put = (name, value) => { const file = path.join(repo, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const commit = () => { git("add", "-A"); git("commit", "-qm", "base"); git("push", "-q", "origin", "main"); };
  const read = (config = {}, extra = {}) => projectReviewRules({ projectDir: repo, config, base: "origin/main", say: vi.fn(), ...extra });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-rules-")); repo = path.join(root, "repo");
    const origin = path.join(root, "origin.git");
    execFileSync("git", ["init", "--bare", "-q", "-b", "main", origin], { env: isolatedGitEnv() });
    execFileSync("git", ["clone", "-q", origin, repo], { env: isolatedGitEnv(), stdio: "pipe" });
    put("tracked.txt", "MARKER_BASE\n");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each(["edit", "delete", "rename", "unrelated"])("reads the base and detects a staged %s", async (change) => {
    const name = ".karajan/review-rules.md";
    put(name, "MARKER_BASE_RULE\n"); commit();
    if (change === "edit") { put(name, "MARKER_CHANGED_RULE\n"); git("add", name); }
    if (change === "delete") git("rm", "-q", name);
    if (change === "rename") git("mv", name, ".karajan/renamed.md");
    if (change === "unrelated") { put("tracked.txt", "MARKER_OTHER\n"); git("add", "tracked.txt"); }
    expect(await read()).toMatchObject({ path: expect.stringContaining("review-rules.md"), text: "MARKER_BASE_RULE\n", edited: change !== "unrelated" });
  });

  it.each(["edit", "delete", "rename", "unrelated"])("detects a %s in a range", async (change) => {
    const name = ".karajan/review-rules.md";
    put(name, "MARKER_BASE_RULE\n"); commit();
    if (change === "edit") put(name, "MARKER_CHANGED_RULE\n");
    if (change === "delete") fs.unlinkSync(path.join(repo, name));
    if (change === "rename") fs.renameSync(path.join(repo, name), path.join(repo, ".karajan/renamed.md"));
    if (change === "unrelated") put("tracked.txt", "MARKER_OTHER\n");
    git("add", "-A"); git("commit", "-qm", "change");
    expect(await read({}, { range: "origin/main..HEAD" })).toMatchObject({ text: "MARKER_BASE_RULE\n", edited: change !== "unrelated" });
  });

  it.each(["./.karajan/review-rules.md", ".karajan/review-rules.md"])("silently ignores template and missing default %s", async (name) => {
    const say = vi.fn(); put(".karajan/review-rules.md", REVIEW_RULES_TEXT); commit();
    expect(await read({ review_rules: name }, { say })).toBeNull();
    git("rm", "-q", ".karajan/review-rules.md"); git("commit", "-qm", "remove"); git("push", "-q", "origin", "main");
    expect(await read({ review_rules: name }, { say })).toBeNull();
    expect(say).not.toHaveBeenCalled();
  });

  it.each(["custom/missing.md", "outside"])("notices exactly once for missing custom path %s", async (name) => {
    commit(); const say = vi.fn(); const target = name === "outside" ? path.join(root, "missing.md") : name;
    expect(await read({ review_rules: target }, { say })).toBeNull();
    expect(say).toHaveBeenCalledTimes(1);
    expect(String(say.mock.calls[0][0])).toContain(target);
    expect(String(say.mock.calls[0][0])).toMatch(/(?:no|without).*project.*rules/i);
  });

  it.each(["relative", "absolute"])("reads a %s in-repo filename beginning with two dots from the base", async (kind) => {
    const name = "..review-rules.md";
    put(name, "MARKER_BASE_DOT_RULE\n"); commit();
    put(name, "MARKER_CHANGED_DOT_RULE\n"); git("add", name);
    const say = vi.fn();
    const target = kind === "absolute" ? path.join(repo, name) : name;
    expect(await read({ review_rules: target }, { say })).toMatchObject({ text: "MARKER_BASE_DOT_RULE\n", edited: true });
    expect(say).not.toHaveBeenCalled();
  });

  it("notices exactly once for a parent directory rules path", async () => {
    commit();
    const target = "../review-rules.md"; const say = vi.fn();
    expect(await read({ review_rules: target }, { say })).toBeNull();
    expect(say).toHaveBeenCalledTimes(1);
    expect(String(say.mock.calls[0][0])).toContain(target);
    expect(String(say.mock.calls[0][0])).toMatch(/(?:no|without).*project.*rules/i);
  });

  it.each([
    ["folder", ".karajan/review-rules.md"], ["folder", "custom/review-rules.md"],
    ["symlink", ".karajan/review-rules.md"], ["symlink", "custom/review-rules.md"],
  ])("notices a non-regular %s at base rules path %s", async (kind, name) => {
    put("target.md", "MARKER_TARGET_RULE\n");
    if (kind === "folder") put(`${name}/child.md`, "MARKER_CHILD_RULE\n");
    else { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.symlinkSync("../target.md", path.join(repo, name)); }
    commit();
    const say = vi.fn();
    expect(await read({ review_rules: name }, { say })).toBeNull();
    expect(say).toHaveBeenCalledTimes(1);
    expect(String(say.mock.calls[0][0])).toContain(name);
    expect(String(say.mock.calls[0][0])).toMatch(/(?:no|without).*project.*rules/i);
  });

  it("falls back to local main if origin/main is absent", async () => {
    put(".karajan/review-rules.md", "MARKER_LOCAL_RULE\n"); commit(); git("update-ref", "-d", "refs/remotes/origin/main");
    expect(await read()).toMatchObject({ text: "MARKER_LOCAL_RULE\n", edited: false });
  });

  it("resolves the configured path relative to a project subfolder", async () => {
    put("nested/.karajan/review-rules.md", "MARKER_NESTED_RULE\n"); commit();
    expect(await read({}, { projectDir: path.join(repo, "nested") })).toMatchObject({ text: "MARKER_NESTED_RULE\n", edited: false });
  });

  it.each(["README.md", "missing.md", null])("uses the base config when the staged config changes review_rules to %s", async (changed) => {
    put(".karajan/kj.config.yml", "review_rules: rules-a.md\n");
    put("rules-a.md", "MARKER_BASE_CONFIG_RULE\n"); put("README.md", "MARKER_OTHER_RULE\n");
    git("add", "-f", ".karajan/kj.config.yml"); commit();
    put(".karajan/kj.config.yml", changed ? `review_rules: ${changed}\n` : "{}\n");
    git("add", "-f", ".karajan/kj.config.yml");
    expect(await read({ review_rules: changed ?? ".karajan/review-rules.md" })).toMatchObject({ text: "MARKER_BASE_CONFIG_RULE\n" });
  });

  it("uses the base default when the staged config adds review_rules", async () => {
    put(".karajan/kj.config.yml", "{}\n"); put(".karajan/review-rules.md", "MARKER_DEFAULT_RULE\n");
    put("rules-a.md", "MARKER_OTHER_RULE\n"); git("add", "-f", ".karajan/kj.config.yml"); commit();
    put(".karajan/kj.config.yml", "review_rules: rules-a.md\n"); git("add", "-f", ".karajan/kj.config.yml");
    expect(await read({ review_rules: "rules-a.md" })).toMatchObject({ text: "MARKER_DEFAULT_RULE\n" });
  });

  it("keeps a personal review_rules setting distinct from the project config", async () => {
    put(".karajan/kj.config.yml", "review_rules: rules-a.md\n");
    put("rules-a.md", "MARKER_BASE_CONFIG_RULE\n"); put("personal.md", "MARKER_PERSONAL_RULE\n");
    git("add", "-f", ".karajan/kj.config.yml"); commit();
    expect(await read({ review_rules: "personal.md" })).toMatchObject({ text: "MARKER_PERSONAL_RULE\n" });
  });

  it("uses configured review_rules when the base does not track project config", async () => {
    put("personal.md", "MARKER_UNTRACKED_CONFIG_RULE\n"); commit();
    expect(await read({ review_rules: "personal.md" })).toMatchObject({ text: "MARKER_UNTRACKED_CONFIG_RULE\n" });
  });

  it.each(["staged", "committed"])("uses base default rules when a %s config is newly tracked", async (state) => {
    put(".karajan/review-rules.md", "MARKER_BASE_DEFAULT_RULE\n"); commit();
    put(".karajan/kj.config.yml", "review_rules: missing.md\n"); git("add", "-f", ".karajan/kj.config.yml");
    if (state === "committed") git("commit", "-qm", "add config");
    const say = vi.fn();
    expect(await read({ review_rules: "missing.md" }, { say })).toMatchObject({ text: "MARKER_BASE_DEFAULT_RULE\n" });
    expect(say).not.toHaveBeenCalled();
  });

  it.each(["untracked", "ignored"])("uses a %s personal config when base has no config", async (state) => {
    put(".karajan/review-rules.md", "MARKER_BASE_DEFAULT_RULE\n");
    if (state === "ignored") put(".gitignore", ".karajan/kj.config.yml\n");
    commit(); put(".karajan/kj.config.yml", "review_rules: missing.md\n");
    const say = vi.fn();
    expect(await read({ review_rules: "missing.md" }, { say })).toBeNull();
    expect(say).toHaveBeenCalledTimes(1);
    expect(String(say.mock.calls[0][0])).toContain("missing.md");
    expect(String(say.mock.calls[0][0])).toMatch(/(?:no|without).*project.*rules/i);
  });

  it.each(["tracked", "untracked"])("distinguishes a %s config behind a staged .karajan symlink", async (state) => {
    put(".karajan/review-rules.md", "MARKER_BASE_DEFAULT_RULE\n"); commit();
    put("linked/kj.config.yml", "review_rules: missing.md\n");
    fs.rmSync(path.join(repo, ".karajan"), { recursive: true });
    fs.symlinkSync("linked", path.join(repo, ".karajan"), "dir");
    git("add", "-A", ".karajan");
    if (state === "tracked") git("add", "-f", "linked/kj.config.yml");
    const say = vi.fn();
    const result = await read({ review_rules: "missing.md" }, { say });
    if (state === "tracked") {
      expect(result).toMatchObject({ text: "MARKER_BASE_DEFAULT_RULE\n" });
      expect(say).not.toHaveBeenCalled();
    } else {
      expect(result).toBeNull();
      expect(say).toHaveBeenCalledTimes(1);
      expect(String(say.mock.calls[0][0])).toContain("missing.md");
    }
  });

  it("reports invalid base config YAML with its path and base", async () => {
    put(".karajan/kj.config.yml", "review_rules: [invalid\n");
    git("add", "-f", ".karajan/kj.config.yml"); commit();
    await expect(read()).rejects.toThrow(/(?:kj\.config\.yml[\s\S]*origin\/main|origin\/main[\s\S]*kj\.config\.yml)/);
  });

  it("reads the base config belonging to a project subfolder", async () => {
    put(".karajan/kj.config.yml", "review_rules: root.md\n");
    put("nested/.karajan/kj.config.yml", "review_rules: nested.md\n");
    put("nested/nested.md", "MARKER_NESTED_CONFIG_RULE\n"); put("nested/other.md", "MARKER_OTHER_RULE\n");
    git("add", "-f", ".karajan/kj.config.yml", "nested/.karajan/kj.config.yml"); commit();
    put("nested/.karajan/kj.config.yml", "review_rules: other.md\n"); git("add", "-f", "nested/.karajan/kj.config.yml");
    expect(await read({ review_rules: "other.md" }, { projectDir: path.join(repo, "nested") })).toMatchObject({ text: "MARKER_NESTED_CONFIG_RULE\n" });
  });

  it.each(["", "nested"])("reads default rules through a symlink to the repo or subfolder %s", async (subfolder) => {
    put(path.join(subfolder, ".karajan/review-rules.md"), "MARKER_SYMLINK_RULE\n"); commit();
    const link = path.join(root, "linked-project");
    fs.symlinkSync(path.join(repo, subfolder), link, "dir");
    const say = vi.fn();
    expect(await read({}, { projectDir: link, say })).toMatchObject({ path: ".karajan/review-rules.md", text: "MARKER_SYMLINK_RULE\n", edited: false });
    expect(say).not.toHaveBeenCalled();
  });

  it.each(["file", "folder"])("reads the configured base path when its staged %s becomes a symlink", async (kind) => {
    const name = ".karajan/review-rules.md";
    const target = kind === "file" ? "other-rules.md" : "other/review-rules.md";
    put(name, "MARKER_BASE_RULE\n"); put(target, "MARKER_OTHER_RULE\n"); commit();
    if (kind === "file") {
      fs.unlinkSync(path.join(repo, name));
      fs.symlinkSync("../other-rules.md", path.join(repo, name));
    } else {
      fs.rmSync(path.join(repo, ".karajan"), { recursive: true });
      fs.symlinkSync("other", path.join(repo, ".karajan"), "dir");
    }
    git("add", "-A");
    expect(await read({ review_rules: path.join(repo, name) })).toMatchObject({ text: "MARKER_BASE_RULE\n", edited: true });
  });

  it("reads an absolute real path when projectDir is a symlink", async () => {
    const name = ".karajan/review-rules.md";
    put(name, "MARKER_BASE_RULE\n"); commit();
    const link = path.join(root, "linked-project"); fs.symlinkSync(repo, link, "dir");
    const say = vi.fn();
    expect(await read({ review_rules: path.join(fs.realpathSync(repo), name) }, { projectDir: link, say })).toMatchObject({ text: "MARKER_BASE_RULE\n", edited: false });
    expect(say).not.toHaveBeenCalled();
  });

  it("reads an absolute linked path from a real projectDir or reports it once", async () => {
    const name = ".karajan/review-rules.md";
    put(name, "MARKER_BASE_RULE\n"); commit();
    const link = path.join(root, "linked-project"); fs.symlinkSync(repo, link, "dir");
    const target = path.join(link, name); const say = vi.fn();
    const result = await read({ review_rules: target }, { say });
    if (result === null) {
      expect(say).toHaveBeenCalledTimes(1);
      expect(String(say.mock.calls[0][0])).toContain(target);
      expect(String(say.mock.calls[0][0])).toMatch(/(?:no|without).*project.*rules/i);
    } else {
      expect(result).toMatchObject({ text: "MARKER_BASE_RULE\n", edited: false });
      expect(say).not.toHaveBeenCalled();
    }
  });

  it("propagates git errors outside a repository", async () => {
    await expect(read({}, { projectDir: root })).rejects.toThrow();
  });
});
