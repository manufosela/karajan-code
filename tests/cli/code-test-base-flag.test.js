// HU-5830: the step gate's refusal names --base, so kj code and kj test take it.
import { Command } from "commander";
import { expect, it, vi } from "vitest";

vi.mock("../../src/cli/_shared.js", () => ({ withConfig: (_v, _n, _f, fn) => fn({ config: { projectDir: "." }, logger: {} }) }));
vi.mock("../../src/commands/code.js", () => ({ codeCommand: vi.fn() }));
vi.mock("../../src/commands/test-author.js", () => ({ testAuthorCommand: vi.fn() }));
const { registerPipeline } = await import("../../src/cli/register-pipeline.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");

it.each([["code", codeCommand], ["test", testAuthorCommand]])("kj %s --card X --base trunk passes flags.base", async (name, command) => {
  const program = new Command().exitOverride();
  registerPipeline(program, { pkgVersion: "0.0.0-test" });
  await program.parseAsync(["node", "kj", name, "--card", "X", "--base", "trunk"]);
  expect(command.mock.calls.at(-1)[0].flags.base).toBe("trunk");
});
