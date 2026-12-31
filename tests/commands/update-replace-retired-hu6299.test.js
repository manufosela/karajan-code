import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Command } from "commander";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerMeta } from "../../src/cli/register-meta.js";
import { changeOf, replacePins } from "../../src/models/replace-pin.js";
import { warnRetiredModels, replaceRetiredAction } from "../../src/commands/retired-models.js";
import { confirmViaTty } from "../../src/utils/confirm-tty.js";

let root, home, codex, file, stderr, stdout, cwd, exitCode, stdinDescriptor, ttyDescriptor;
const version = "99.99.99";
const before = "# Keep this comment\nzebra: true\nroles:\n  reviewer:\n    provider: codex\n    model: gpt-5.6-terra # keep this too\nalpha: last\n";
const after = before.replace("gpt-5.6-terra", "gpt-6.1-terra");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6299-"));
  home = path.join(root, "home"); codex = path.join(root, "codex");
  const project = path.join(root, "project");
  for (const dir of [home, codex, project]) fs.mkdirSync(dir, { recursive: true });
  file = path.join(home, "kj.config.yml"); cwd = process.cwd(); exitCode = process.exitCode;
  stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  ttyDescriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  process.chdir(project); process.exitCode = 0;
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", home); vi.stubEnv("CODEX_HOME", codex); vi.stubEnv("HOME", root);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ version }) })));
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  fs.writeFileSync(file, before);
  fs.writeFileSync(path.join(codex, "config.toml"), '[notice.model_migrations]\n"gpt-5.6-terra" = "gpt-6.1-terra"\n');
});
afterEach(() => {
  Object.defineProperty(process, "stdin", stdinDescriptor);
  if (ttyDescriptor) Object.defineProperty(process.stderr, "isTTY", ttyDescriptor);
  else delete process.stderr.isTTY;
  process.chdir(cwd); process.exitCode = exitCode;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
const terminal = (enabled, answer = "") => {
  const input = new PassThrough(); input.isTTY = enabled;
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: enabled });
  input.end(`${answer}\n`);
};
const run = async (...args) => {
  const program = new Command(); program.exitOverride();
  program.configureOutput({ writeErr: (text) => process.stderr.write(text) });
  registerMeta(program, { pkgVersion: version });
  try { await program.parseAsync(args, { from: "user" }); } catch (error) { return error; }
};
const output = () => `${stderr.mock.calls.flat().join("")} ${stdout.mock.calls.flat().join(" ")}`;

it.each(["migrate", "update"])("%s without a terminal preserves the file and prints the replacement command", async (command) => {
  terminal(false); const error = await run(command);
  expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  expect(stderr.mock.calls.flat().join("")).toContain("kj models replace-retired");
});

it.each(["migrate", "update"])("%s replaces only the pin when answered y", async (command) => {
  terminal(true, "y"); const error = await run(command);
  expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
  expect(fs.readFileSync(file, "utf8")).toBe(after);
});

it.each(["migrate", "update"].flatMap((command) => ["n", ""].map((answer) => [command, answer])))
  ("%s preserves the file when answered %j", async (command, answer) => {
    terminal(true, answer); const error = await run(command);
    expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

it.each(["migrate", "update"].flatMap((command) => [true, false].map((tty) => [command, tty])))
  ("%s with tty=%s does not offer a circular migration", async (command, tty) => {
    fs.writeFileSync(path.join(codex, "config.toml"), '[notice.model_migrations]\n"gpt-5.6-terra" = "gpt-5.6-terra"\n');
    terminal(tty, "y"); const error = await run(command);
    expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(output()).toContain("no replacement is known");
    expect(output()).not.toMatch(/kj models replace-retired|\?/);
  });

it("models replace-retired replaces only the pin and identifies the change", async () => {
  terminal(false); const error = await run("models", "replace-retired");
  expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
  expect(fs.readFileSync(file, "utf8")).toBe(after);
  for (const value of ["roles.reviewer.model", file, "gpt-5.6-terra", "gpt-6.1-terra"]) expect(output()).toContain(value);
});

it("models replace-retired succeeds without changes when there is no replacement", async () => {
  fs.writeFileSync(file, after); terminal(false);
  const error = await run("models", "replace-retired");
  expect(error).toBeUndefined(); expect(process.exitCode).toBe(0);
  expect(fs.readFileSync(file, "utf8")).toBe(after);
});

it("models replace-retired refuses a value shared through a YAML anchor", async () => {
  const anchored = "shared: &model gpt-5.6-terra\nroles:\n  reviewer:\n    provider: codex\n    model: *model\n";
  fs.writeFileSync(file, anchored); terminal(false);
  const error = await run("models", "replace-retired");
  expect(error).toBeUndefined(); expect(process.exitCode).toBe(1);
  expect(fs.readFileSync(file, "utf8")).toBe(anchored);
});

it("changeOf identifies the exact pin and replacement", () => {
  expect(changeOf({ key: "roles.reviewer.model", file, model: "gpt-5.6-terra", replacement: "gpt-6.1-terra" }))
    .toBe(`roles.reviewer.model in ${file} from gpt-5.6-terra to gpt-6.1-terra`);
});

it("replacePins changes only the identified value and reports it", async () => {
  const pin = { file, key: "roles.reviewer.model", path: ["roles", "reviewer", "model"], model: "gpt-5.6-terra", replacement: "gpt-6.1-terra" };
  const result = await replacePins([pin]);
  expect(fs.readFileSync(file, "utf8")).toBe(after);
  expect(result.refused).toEqual([]);
  expect(result.done).toEqual([`replaced roles.reviewer.model in ${file} from gpt-5.6-terra to gpt-6.1-terra`]);
});

it("warnRetiredModels prints the command without a terminal and leaves the file alone", async () => {
  terminal(false);
  await warnRetiredModels();
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  expect(output()).toContain("kj models replace-retired");
});

it("replaceRetiredAction performs the printed command without asking", async () => {
  terminal(false);
  await replaceRetiredAction();
  expect(fs.readFileSync(file, "utf8")).toBe(after);
  expect(output()).toContain("roles.reviewer.model");
  expect(process.exitCode).toBe(0);
});

it.each([["yes", true], ["n", false], ["", false]])("confirmViaTty treats %j as %s", async (answer, expected) => {
  terminal(true, answer);
  const result = await confirmViaTty("Replace?", process.stderr);
  expect(result).toBe(expected);
});

it("confirmViaTty declines without a terminal", async () => {
  terminal(false);
  expect(await confirmViaTty("Replace?", process.stderr)).toBe(false);
});
