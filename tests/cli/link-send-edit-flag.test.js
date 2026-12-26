// HU-6148: kj link send accepts --edit <id> on the CLI and forwards it to linkCommand.
import { Command } from "commander";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _n, _f, fn) => fn({ config: { projectDir: "." }, logger: {} }),
}));
vi.mock("../../src/commands/link.js", () => ({
  linkCommand: vi.fn(),
}));

const { registerMeta } = await import("../../src/cli/register-meta.js");
const { linkCommand } = await import("../../src/commands/link.js");

const makeProgram = () => {
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerMeta(program, { pkgVersion: "0.0.0-test" });
  return program;
};

beforeEach(() => {
  linkCommand.mockClear();
});

it("kj link send accepts --edit <id> and passes flags.edit to linkCommand", async () => {
  const program = makeProgram();
  const parseError = await program
    .parseAsync(["node", "kj", "link", "send", "issue:7", "--type", "status", "--to", "all", "--text", "Working", "--edit", "42"])
    .then(() => null, (err) => err);
  expect(parseError).toBeNull();
  expect(linkCommand).toHaveBeenCalledWith(expect.objectContaining({
    action: "send",
    flags: expect.objectContaining({ thread: "issue:7", edit: "42" }),
  }));
});

it("kj link send without --edit still invokes linkCommand", async () => {
  const program = makeProgram();
  const parseError = await program
    .parseAsync(["node", "kj", "link", "send", "issue:7", "--type", "status", "--to", "all", "--text", "Working"])
    .then(() => null, (err) => err);
  expect(parseError).toBeNull();
  expect(linkCommand).toHaveBeenCalledWith(expect.objectContaining({
    action: "send",
    flags: expect.objectContaining({ thread: "issue:7" }),
  }));
});
