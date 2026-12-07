// HU-5521: a positional task wins over --task-file, so the ignored file is no review for --retry.
import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _name, _flags, fn) => fn({ config: { projectDir: "." }, logger: { warn: vi.fn() } }),
}));
vi.mock("../../src/commands/code.js", () => ({ codeCommand: vi.fn() }));

const { registerPipeline } = await import("../../src/cli/register-pipeline.js");
const { codeCommand } = await import("../../src/commands/code.js");

describe("kj code --retry with both a positional task and --task-file (HU-5521)", () => {
  it("drops the ignored file, so the retry still needs a rejected verdict", async () => {
    const program = new Command().exitOverride();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });

    await program.parseAsync(["node", "kj", "code", "fix it", "--retry", "--task-file", "review.md"]);

    const [{ task, flags }] = codeCommand.mock.calls.at(-1);
    expect(task).toBe("fix it");
    expect(flags.retry).toBe(true);
    expect(flags.taskFile).toBeUndefined();
  });
});
