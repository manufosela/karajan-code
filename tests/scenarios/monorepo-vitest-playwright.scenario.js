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

async function reviewStaged(staged) {
  p = await makeSonarProject({ files: FILES, staged, tools: ["npx"] });
  const r = await p.review();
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
    expect(run?.argv).toEqual(["vitest", "run", "test/sum.test.js"]);
    expect(run.cwd.endsWith("packages/a"), run.cwd).toBe(true);
  });

  it("a staged Playwright spec is not run by vitest and does not block", async () => {
    await reviewStaged({
      "packages/web/e2e/login.spec.js": 'import { test } from "@playwright/test";\ntest("login", async () => {});\n',
    });
    expect(npxCalls()).toEqual([]);
  });
});
