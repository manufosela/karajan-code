// HU-5667 (PR #5693 review): the next steps of `kj init --scaffold-ci` say what the scaffolded
// CI gateway really does: it publishes, as the kj-reviewer App, the comments and reviews sent to
// it as repository_dispatch events; it never reviews a pull request by itself.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __test__ } from "../../src/commands/init.js";

let dir;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "kj-ci-gateway-steps-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Whole tokens of a text, so that kj-review never matches inside kj-reviewer. */
const tokens = (text) => text.split(/[^\w-]+/);

/** Scaffolds the gateway into the temp repo: its next steps and the workflow it wrote. */
async function scaffold() {
  const lines = [];
  const logger = { debug: () => {}, info: (line) => lines.push(String(line)), warn: (line) => lines.push(String(line)), error: () => {} };
  await __test__.scaffoldCiGateway({}, { scaffoldCi: true }, logger);
  const start = lines.findIndex((line) => /Next steps/.test(line));
  expect(start).toBeGreaterThanOrEqual(0);
  const workflow = yaml.load(readFileSync(path.join(dir, ".github", "workflows", "kj-ci-gateway.yml"), "utf8"));
  return { steps: lines.slice(start).join("\n"), workflow };
}

describe("kj init --scaffold-ci next steps (HU-5667)", () => {
  it("describe the dispatch-based publishing flow of the workflow they scaffold", async () => {
    const { steps, workflow } = await scaffold();
    expect(tokens(steps)).toEqual(expect.arrayContaining(["repository_dispatch", ...workflow.on.repository_dispatch.types]));
    expect(steps).toMatch(/\bpublishes\b/);
    expect(steps).toMatch(/\bkj-reviewer App\b/);
  });

  it("never promise an automatic review: the workflow has no pull request trigger", async () => {
    const { steps, workflow } = await scaffold();
    expect(Object.keys(workflow.on)).toEqual(["repository_dispatch"]);
    expect(steps).not.toMatch(/reviews every pull request/i);
    expect(steps).toMatch(/never reviews a pull request itself/);
  });
});
