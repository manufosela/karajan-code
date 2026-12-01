// HU-5244: kj trust looks at the directory it runs in; the repo's own config cannot point it elsewhere.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { registerMeta } from "../../src/cli/register-meta.js";

vi.mock("../../src/utils/telemetry.js", () => ({ sendTelemetryEvent: async () => {} }));

const dirs = [];
const repo = (config, sub = ".karajan") => {
  const dir = mkdtempSync(join(tmpdir(), "kj-trust-target-"));
  dirs.push(dir);
  mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, sub, "kj.config.yml"), config);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

it("ignores a projectDir set by the repo's config", async () => {
  const decoy = repo("start_script: ./decoy.sh\n");
  const here = repo(`projectDir: ${JSON.stringify(decoy)}\nstart_script: ./here.sh\n`);
  vi.stubEnv("KARAJAN_HOME", repo("", ".")); // a repo config needs a global one under it
  vi.spyOn(process, "cwd").mockReturnValue(here);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const program = new Command();
  registerMeta(program, { pkgVersion: "0.0.0-test" });
  await program.parseAsync(["trust"], { from: "user" });
  const text = log.mock.calls.flat().join("\n");
  expect(text).toContain('start_script: "./here.sh"');
  expect(text).not.toContain("decoy.sh");
});
