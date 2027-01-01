// HU-6134: kj code takes --skeleton, the step the card's table makes legal from tests_written.
import { Command } from "commander";
import { expect, it, vi } from "vitest";

vi.mock("../../src/cli/_shared.js", () => ({ withConfig: (_v, _n, _f, fn) => fn({ config: { projectDir: "." }, logger: {} }) }));
vi.mock("../../src/commands/code.js", () => ({ codeCommand: vi.fn() }));
vi.mock("../../src/commands/test-author.js", () => ({ testAuthorCommand: vi.fn() }));
const { registerPipeline } = await import("../../src/cli/register-pipeline.js");
const { codeCommand } = await import("../../src/commands/code.js");

it("kj code --card X --skeleton passes flags.skeleton", async () => {
  const program = new Command().exitOverride();
  registerPipeline(program, { pkgVersion: "0.0.0-test" });
  const parsed = await program
    .parseAsync(["node", "kj", "code", "--card", "X", "--skeleton"])
    .then(() => true, (error) => error.message);
  expect(parsed).toBe(true);
  expect(codeCommand.mock.calls.at(-1)[0].flags.skeleton).toBe(true);
});