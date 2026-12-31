import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerMeta } from "../../src/cli/register-meta.js";

let root, home, project, codex, file, stderr, stdout, originalCwd, originalExit;
const version = "99.99.99";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6297-command-")); home = path.join(root, "home"); project = path.join(root, "project"); codex = path.join(root, "codex");
  for (const dir of [home, project, codex]) fs.mkdirSync(dir, { recursive: true });
  file = path.join(home, "kj.config.yml"); originalCwd = process.cwd(); originalExit = process.exitCode; process.chdir(project); process.exitCode = 0;
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", home); vi.stubEnv("CODEX_HOME", codex); vi.stubEnv("HOME", root);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ version }) })));
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true); stdout = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.chdir(originalCwd); process.exitCode = originalExit; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
const run = async (command) => { const program = new Command(); registerMeta(program, { pkgVersion: version }); await program.parseAsync([command], { from: "user" }); };
const pin = () => {
  fs.writeFileSync(file, JSON.stringify({ roles: { reviewer: { provider: "codex", model: "gpt-5.6-terra" } } }));
  fs.writeFileSync(path.join(codex, "config.toml"), '[notice.model_migrations]\n"gpt-5.6-terra" = "gpt-6.1-terra"\n');
};
const output = () => stderr.mock.calls.map((args) => args.join("")).join("");

it.each(["migrate", "update"])("%s reports each retired pin on stderr", async (command) => {
  pin(); await run(command);
  const lines = output().split("\n").filter((line) => line.includes("gpt-5.6-terra"));
  expect(lines).toHaveLength(1);
  for (const value of [file, "roles.reviewer.model", "gpt-6.1-terra"]) expect(lines[0]).toContain(value);
  expect(process.exitCode).toBe(0);
});
it.each(["migrate", "update"])("%s says nothing about models when pins are current", async (command) => {
  await run(command);
  expect(`${output()} ${stdout.mock.calls.flat().join(" ")}`).not.toMatch(/retired|model/i);
  expect(process.exitCode).toBe(0);
});
it("a malformed config produces one warning without changing an already-current update result", async () => {
  fs.writeFileSync(file, "roles: [broken\n"); const before = fs.readFileSync(file, "utf8");
  await run("update");
  const lines = output().split("\n").filter(Boolean);
  expect(lines).toHaveLength(1); expect(lines[0]).toMatch(/config|yaml/i); expect(lines[0]).toContain(file);
  expect(process.exitCode).toBe(0); expect(stdout.mock.calls.flat().join(" ")).toMatch(/latest/i); expect(fs.readFileSync(file, "utf8")).toBe(before);
});
