// HU-5961, HU-5992: single source of the kj cutover date and install notice shared by pre-commit and verify-pr.
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { hookBody } from "../../src/harden/hook-templates.js";
import { KJ_INSTALL, KJ_REQUIRED_FROM } from "../../src/harden/kj-required.js";

describe("kj-required shared constants (HU-5961, HU-5992)", () => {
  it("exports KJ_REQUIRED_FROM as the 2027-01-11 UTC midnight cutover date", () => {
    expect(KJ_REQUIRED_FROM).toBe("2027-01-11");
    expect(new Date(Date.parse(KJ_REQUIRED_FROM)).toISOString()).toBe("2027-01-11T00:00:00.000Z");
  });

  it("exports KJ_INSTALL pointing to the install guide without naming npm", () => {
    expect(KJ_INSTALL).toContain("karajancode.com/docs/getting-started/installation");
    expect(KJ_INSTALL).not.toMatch(/\bnpm\b/i);
  });

  it("wires KJ_REQUIRED_FROM and KJ_INSTALL into the pre-commit hook and CLI help", () => {
    const body = hookBody("pre-commit");
    expect(body).toContain(KJ_REQUIRED_FROM);
    expect(body).toContain(KJ_REQUIRED_FROM.replaceAll("-", ""));
    expect(body).toContain(KJ_INSTALL);

    const program = new Command();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const reviewCmd = program.commands.find((c) => c.name() === "review");
    const autoOpt = reviewCmd.options.find((o) => o.long === "--automatic-review");
    expect(autoOpt.description).toContain(KJ_REQUIRED_FROM);
  });
});
