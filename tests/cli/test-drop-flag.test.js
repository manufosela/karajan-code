// HU-5916: a repeated --drop reaches kj test as a list, in the order given.
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { registerPipeline } from "../../src/cli/register-pipeline.js";

describe("kj test --drop collector (HU-5916)", () => {
  it("collects every --drop given into an array", () => {
    const program = new Command();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const dropOpt = program.commands.find((c) => c.name() === "test").options.find((o) => o.long === "--drop");
    const once = dropOpt.parseArg("tests/a.test.js", undefined);
    expect(once).toEqual(["tests/a.test.js"]);
    expect(dropOpt.parseArg("tests/b.test.js", once)).toEqual(["tests/a.test.js", "tests/b.test.js"]);
  });
});
