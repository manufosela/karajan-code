// HU-5150 (KJC-TSK-1855): an npm workspaces monorepo with vitest in one package and Playwright in
// another. kj review --staged runs the diff's vitest tests and never hands a Playwright spec to vitest.
import { afterEach, describe, expect, it } from "vitest";
import { makeSonarProject } from "./helpers/sonar-project.js";

const pkg = (name, devDependencies) => `${JSON.stringify({ name, devDependencies })}\n`;
const FILES = {
  "package.json": '{"name":"scn","private":true,"workspaces":["packages/*"],"scripts":{"test":"true"}}\n',
  "sonar-project.properties": "sonar.projectKey=scn\nsonar.sources=packages\n",
  "packages/a/package.json": pkg("a", { vitest: "^3.0.0" }),
  "packages/web/package.json": pkg("web", { "@playwright/test": "^1.0.0" }),
  "packages/web/playwright.config.js": 'export default { testDir: "e2e" };\n',
};
let p;
afterEach(() => p?.cleanup());

async function stageAndReview(staged) {
  p = await makeSonarProject({ files: FILES, staged, tools: ["npx"] });
  return p.review();
}

async function reviewStaged(staged) {
  const r = await stageAndReview(staged);
  expect(r.status, r.output).toBe(0);
  expect(p.reviewerCalled(), r.output).toBe(true);
}

const npxCalls = () => p.calls().filter(({ name }) => name === "npx");

describe("scenario: a monorepo with vitest and Playwright", () => {
  it("a vitest test and its source run from their package and reach the reviewer", async () => {
    await reviewStaged({
      "packages/a/src/sum.js": "export const sum = (a, b) => a + b;\n",
      "packages/a/test/sum.test.js": 'import { sum } from "../src/sum.js";\nit("adds", () => expect(sum(1, 2)).toBe(3));\n',
    });
    const run = npxCalls().find(({ argv }) => argv[1] === "run");
    const report = expect.stringMatching(/^--outputFile\.json=/);
    expect(run?.argv).toEqual(["vitest", "run", "--reporter=default", "--reporter=json", report, "test/sum.test.js"]);
    expect(run.cwd.endsWith("packages/a"), run.cwd).toBe(true);
  });

  // HU-5803: vitest exits 0 on a file whose only test is skipped; its report proves no test ran.
  it("a vitest test that only skips exits 0 and is refused for insufficient evidence, the reviewer never called", async () => {
    const r = await stageAndReview({ "packages/a/test/skip.test.js": 'it.skip("adds", () => {});\n' });
    expect(npxCalls().some(({ argv }) => argv[1] === "run"), r.output).toBe(true);
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain("without evidence of passing");
    expect(r.output).toMatch(/packages\/a\/test\/skip\.test\.js: insufficient evidence/);
    expect(p.reviewerCalled(), r.output).toBe(false);
  });

  it("a staged Playwright spec is not run by vitest and does not block", async () => {
    await reviewStaged({
      "packages/web/e2e/login.spec.js": 'import { test } from "@playwright/test";\ntest("login", async () => {});\n',
    });
    expect(npxCalls()).toEqual([]);
  });
});
