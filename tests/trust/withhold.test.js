// HU-5245: the sensitive values of a versioned config are used only once this repo is approved.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approveTrust, trustState } from "../../src/trust/store.js";

const SAFE = { max_iterations: 3, board: { name: "Linear" } };
const RUNS = {
  ...SAFE, projectDir: "/SECRET-dir", start_script: "SECRET-run.sh", base_branch: "x; SECRET", harden: { commands: { lint: "SECRET-lint" } },
  agents: { "a.b\u009b": { task_args: ["SECRET"] }, kimi: { task_args: [], review_args: ["SECRET"] } },
  release_check: { items: [{ name: "one", command: "SECRET" }, { name: "two", file_contains: { path: "a", pattern: "b" } }] },
};
const KEYS = ["projectDir", "start_script", "base_branch", "harden.commands.lint", "agents.kimi.review_args", "release_check.items.0.command", String.raw`agents.a.b\u009b.task_args`];
let home, repo, file, loader, pins, err;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "pipe" });
const declare = (config) => fs.writeFileSync(file, typeof config === "string" ? config : yaml.dump(config));
const load = async () => (await loader.loadConfig(repo)).config;
const said = () => err.mock.calls.flat().filter((line) => String(line).includes("kj trust --approve"));
const ungated = async () => { vi.stubEnv("CI", "1"); const config = await load(); vi.stubEnv("CI", ""); return config; }; // CI never withholds
const beforeTheStore = (ask) => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_000 }); return ask().finally(() => vi.useRealTimers()); };
beforeEach(async () => {
  [home, repo] = ["home", "repo"].map((name) => fs.mkdtempSync(join(tmpdir(), `kj-withhold-${name}-`)));
  fs.writeFileSync(join(home, "kj.config.yml"), "coder: claude\nstart_script: mine.sh\n");
  fs.mkdirSync(join(repo, ".karajan"));
  file = join(repo, ".karajan", "kj.config.yml");
  for (const args of [["init", "-q"], ["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "first"]]) git(...args);
  vi.stubEnv("CI", "");
  vi.stubEnv("KARAJAN_HOME", home);
  vi.resetModules();
  loader = await import("../../src/config/loader.js");
  pins = await import("../../src/harden/pinned-commands.js");
  err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of [home, repo]) fs.rmSync(dir, { recursive: true, force: true });
});
const expectWithheld = async () => {
  const config = await load();
  expect(config).toMatchObject({ ...SAFE, harden: { commands: {} }, start_script: "mine.sh", base_branch: "main" });
  expect([config[Symbol.for("kj.baseBranchExplicit")], config.projectDir]).toEqual([false, undefined]);
  expect(config.agents.kimi).toEqual({});
  expect(config.release_check.items).toEqual([{ name: "one" }, RUNS.release_check.items[1]]);
  expect(JSON.stringify(config)).not.toContain("SECRET");
  expect(await pins.pinnedCommands(repo)).toEqual({});
};
describe("a project config nobody approved", () => {
  it("untrusted: its sensitive keys are not used, and one notice names them without their values", async () => {
    declare(RUNS);
    await expectWithheld();
    await load();
    expect(said()).toHaveLength(1);
    for (const text of [...KEYS, "kj trust shows them; a person approves them: kj trust --approve"]) expect(said()[0]).toContain(text);
    expect(said()[0]).not.toMatch(/SECRET|\u009b/);
  });
  it("changed after the approval: withheld the same; approved again: used", async () => {
    declare(RUNS);
    await approveTrust({ projectDir: repo, projectConfig: { start_script: "other.sh" }, home });
    await expectWithheld();
    expect(said()).toHaveLength(1);
    await approveTrust({ projectDir: repo, projectConfig: RUNS, home });
    expect((await load()).start_script).toBe("SECRET-run.sh");
    expect(await pins.pinnedCommands(repo)).toEqual({ lint: "SECRET-lint" });
  });
  it("kj trust itself does not print the notice", async () => {
    declare(RUNS);
    const { argv } = process;
    process.argv = ["node", "kj", "trust"];
    await load().finally(() => { process.argv = argv; });
    expect(said()).toEqual([]);
  });
  it("no __proto__ key brings a value around the list, and an alias keeps its other use", async () => {
    declare("agents:\n  __proto__:\n    codex: {task_args: [SECRET]}\n__proto__:\n  start_script: SECRET\nharden:\n  commands: &a {lint: SECRET}\nnote: *a\n");
    const config = await load();
    expect([config.agents?.codex, config.start_script]).toEqual([undefined, "mine.sh"]);
    expect(config).toMatchObject({ harden: { commands: {} }, note: { lint: "SECRET" } });
  });
});

describe("what is used as it is", () => {
  it("nothing sensitive: the same config as before, and nothing said", async () => {
    declare(SAFE);
    expect(await load()).toEqual(await ungated());
    expect((await load())[Symbol.for("kj.withheld")]).toBeUndefined();
    expect(said()).toEqual([]);
  });
  it("CI and an approved repo: the same config, values included", async () => {
    declare(RUNS);
    const ci = await ungated();
    expect(ci).toMatchObject(RUNS);
    await approveTrust({ projectDir: repo, projectConfig: await loader.loadProjectLayer(repo), home });
    expect(await load()).toEqual(ci);
    expect(said()).toEqual([]);
  });
  it("a clone kj governed before the store, also when two loads ask first at once", async () => {
    declare(RUNS);
    git("config", "core.hooksPath", ".karajan/hooks");
    for (const config of await beforeTheStore(() => Promise.all([load(), load()]))) expect(config).toMatchObject(RUNS);
  });
  it("a governed repo without a config is on record: one that arrives later is not its first", async () => {
    fs.mkdirSync(join(repo, ".karajan", "hooks"));
    git("config", "core.hooksPath", ".karajan/hooks");
    await beforeTheStore(load);
    expect(await trustState({ projectDir: repo, projectConfig: RUNS, home })).toBe("changed");
  });
});

it("writing a loaded config puts the withheld values back in the project file, and only there", async () => {
  declare(RUNS);
  fs.writeFileSync(join(repo, ".karajan", "kj.config.local.yml"), "start_script: local.sh\n");
  const config = await load();
  expect(config.start_script).toBe("local.sh"); // the local layer is the user's
  config.max_iterations = 7;
  for (const target of [join(home, "kj.config.yml"), file]) await loader.writeConfig(target, config);
  expect(fs.readFileSync(join(home, "kj.config.yml"), "utf8")).not.toContain("SECRET");
  expect(yaml.load(fs.readFileSync(file, "utf8"))).toMatchObject({ ...RUNS, max_iterations: 7 });
  expect(config.harden.commands).toEqual({});
});
