// HU-5906: kj hu adopt accepts repeatable --ac on the CLI and forwards it to huCommand.
import { Command } from "commander";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _n, _f, fn) => fn({ config: { projectDir: "." }, logger: {} }),
}));
vi.mock("../../src/commands/hu.js", () => ({
  huCommand: vi.fn(),
  HU_STATUSES: ["pending", "running", "done", "failed", "skipped"],
}));

const { registerMeta } = await import("../../src/cli/register-meta.js");
const { huCommand } = await import("../../src/commands/hu.js");

const makeProgram = () => {
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerMeta(program, { pkgVersion: "0.0.0-test" });
  return program;
};

beforeEach(() => {
  huCommand.mockClear();
});

it("kj hu adopt <number> accepts repeatable --ac and passes flags.ac to huCommand", async () => {
  const program = makeProgram();
  const parseError = await program
    .parseAsync(["node", "kj", "hu", "adopt", "187", "--ac", "Given a, then b", "--ac", "Given c, then d"])
    .then(() => null, (err) => err);
  expect(parseError).toBeNull();
  expect(huCommand).toHaveBeenCalledWith(expect.objectContaining({
    action: "adopt",
    args: ["187"],
    flags: expect.objectContaining({ ac: ["Given a, then b", "Given c, then d"] }),
  }));
});

it("kj hu adopt <number> without --ac still invokes huCommand", async () => {
  const program = makeProgram();
  const parseError = await program
    .parseAsync(["node", "kj", "hu", "adopt", "187"])
    .then(() => null, (err) => err);
  expect(parseError).toBeNull();
  expect(huCommand).toHaveBeenCalledWith(expect.objectContaining({
    action: "adopt",
    args: ["187"],
  }));
});
