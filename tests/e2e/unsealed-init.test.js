// HU-6213: end-to-end test — a new project runs kj init (non-interactive, offline, no container) with no seal,
// then kj next --card names kj test --card, the step gate accepts "test", and kj test --card is not refused.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { assertStep } from "../../src/hu/step-gate.js";
import { removeFolder } from "../_helpers/remove-folder.js";
import { makeStackProject } from "../scenarios/helpers/stack-project.js";

let p, fixtureDir;

beforeAll(() => {
  p = makeStackProject({
    files: { "package.json": `${JSON.stringify({ name: "scn-unsealed-hu6213", private: true, scripts: { test: "true" } }, null, 2)}\n` },
  });
  p.env.HOME = p.root;
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6213-fixture-"));
  p.git("checkout", "-qb", "chore/kj-setup");
  const init = p.kj("init", "--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync");
  if (init.status !== 0) throw new Error(`kj init failed: ${(init.stderr || init.stdout).slice(-1200)}`);
  p.git("branch", "-f", "main", "HEAD");
  p.git("checkout", "-qb", "feat/HU-1-marker");
  const added = p.kj("hu", "add", "MARKER_UNSEALED_E2E", "--id", "HU-1", "--ac", "Given MARKER_E2E_AC", "--tier", "trivial");
  if (added.status !== 0) throw new Error(`kj hu add failed: ${(added.stderr || added.stdout).slice(-800)}`);
  const cfgPath = path.join(p.kjHome, "kj.config.yml");
  const cfg = yaml.load(fs.readFileSync(cfgPath, "utf8")) || {};
  cfg.roles = { ...(cfg.roles ?? {}), tester: { ...(cfg.roles?.tester ?? {}), provider: "fake" } };
  fs.writeFileSync(cfgPath, yaml.dump(cfg));
}, 300_000);

afterAll(() => {
  p?.cleanup();
  if (fixtureDir) removeFolder(fixtureDir);
});

describe("HU-6213 e2e: unsealed kj init lets a card start", () => {
  it("kj next --card names kj test --card, step gate accepts test, and kj test --card reaches the tester", async () => {
    const nextJsonRes = p.kj("next", "--card", "HU-1", "--base", "main", "--json");
    expect(nextJsonRes.status, nextJsonRes.stderr).toBe(0);
    expect(JSON.parse(nextJsonRes.stdout)).toMatchObject({ state: "new", next: "test", command: "kj test --card HU-1" });

    const nextTextRes = p.kj("next", "--card", "HU-1", "--base", "main");
    expect(nextTextRes.status, nextTextRes.stderr).toBe(0);
    expect(nextTextRes.stdout).toContain("kj test --card HU-1");
    expect(nextTextRes.stdout).toContain("kj harden --commit");

    const gate = await assertStep({ projectDir: p.dir, cardId: "HU-1", step: "test", base: "main" });
    expect(gate).toMatchObject({ legal: true, state: "new", step: "test" });

    const testRes = p.kjFake(fixtureDir, "test", "--card", "HU-1", "--base", "main");
    const out = `${testRes.stdout}\n${testRes.stderr}`;
    expect(out).not.toContain("test is not legal from code_written");
    expect(out).not.toContain("kj test needs a clean tree");
    expect(out).toContain("kj harden --commit");
    expect(fs.existsSync(path.join(fixtureDir, "fake-calls.log"))).toBe(true);
  });
});
