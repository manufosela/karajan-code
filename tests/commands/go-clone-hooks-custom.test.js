// HU-5412: kj go never replaces an existing hooks path, local or global.
import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { goCommand } from "../../src/commands/go.js";

const dirs = [];
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode: 0o755 }); };
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })); });

// Clones a team repo, lets `setup` shape the clone, runs kj go in it.
const goInClone = async (setup) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-go-custom-"));
  const [upstream, clone] = [path.join(root, "up"), path.join(root, "repo")];
  dirs.push(root);
  put(path.join(upstream, ".karajan", "review-gate"), "enabled\n");
  put(path.join(upstream, ".karajan", "hooks", "pre-commit"), "#!/bin/sh\n");
  git(upstream, ["init", "-q", "-b", "main"]);
  git(upstream, ["add", "--", ".karajan"]);
  git(upstream, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--no-verify", "-m", "chore: team contract"]);
  git(root, ["clone", "-q", upstream, clone]);
  const hooks = setup(clone);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const deps = { detect: async () => [{ name: "claude", label: "Claude Code", installed: true, authenticated: true }], board: vi.fn(async () => {}), launch: vi.fn(async () => 0) };
  expect(await goCommand({ config: { projectDir: clone }, logger, flags: {}, deps })).toBe(0);
  return { hooks, warn: logger.warn, local: git(clone, ["config", "--local", "--default", "", "core.hooksPath"]) };
};
const globalHooks = (clone) => {
  const hooks = path.join(path.dirname(clone), "global-hooks");
  put(path.join(hooks, "pre-commit"), "#!/bin/sh\n");
  put(`${hooks}.gitconfig`, `[core]\n\thooksPath = ${hooks}\n`);
  vi.stubEnv("GIT_CONFIG_GLOBAL", `${hooks}.gitconfig`);
  return hooks;
};

describe("kj go in a clone with a hooks path of its own (HU-5412)", () => {
  it("keeps the clone's local .husky and warns that the team's hooks are not connected", async () => {
    const { warn, local } = await goInClone((clone) => git(clone, ["config", "--local", "core.hooksPath", ".husky"]));
    expect(local).toBe(".husky");
    expect(warn).toHaveBeenCalledWith("Git ya usa .husky como hooks: no conecto los del equipo (.karajan/hooks), para no dejar de ejecutar los tuyos. Si quieres conectarlos, kj harden.");
  });
  it("keeps a global hooks path: the local one stays unset and the warning names that dir", async () => {
    const { hooks, warn, local } = await goInClone(globalHooks);
    expect(local).toBe("");
    expect(warn).toHaveBeenCalledWith(`Git ya usa ${hooks} como hooks: no conecto los del equipo (.karajan/hooks), para no dejar de ejecutar los tuyos. Si quieres conectarlos, kj harden.`);
  });
  it("keeps an executable hook in .git/hooks: not wired, and the warning names it", async () => {
    const { warn, local } = await goInClone((clone) => { vi.stubEnv("GIT_CONFIG_GLOBAL", `${clone}.none`); put(path.join(clone, ".git", "hooks", "pre-commit"), "#!/bin/sh\n"); });
    expect(local).toBe("");
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^Este clon tiene hooks propios en .*\.git[/\\]hooks \(pre-commit\): no conecto los del equipo \(\.karajan\/hooks\), para no dejar de ejecutarlos\. Si quieres conectarlos, kj harden\.$/));
  });
  it("counts a dangling hook link as the clone's own: kj go warns instead of crashing", async () => {
    const { warn, local } = await goInClone((clone) => { vi.stubEnv("GIT_CONFIG_GLOBAL", `${clone}.none`); fs.symlinkSync(path.join(clone, "gone"), path.join(clone, ".git", "hooks", "pre-push")); });
    expect([local, warn.mock.calls[0]?.[0]]).toEqual(["", expect.stringContaining("(pre-push)")]);
  });
});
