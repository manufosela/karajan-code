// HU-5178 (KJC-TSK-1859): Sonar broken in the ways the field breaks it. kj repairs it and the diff reaches
// the reviewer, or refuses it with the cause and one fix; a real finding is refused as always.
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_PASSWORD, fakeToken, makeSonarProject } from "./helpers/sonar-project.js";

const SRC = { "src/a.js": "export const a = 1;\n" };
let p;
afterEach(() => p?.cleanup());

async function expectReviewed(options, scans = 1) {
  p = await makeSonarProject({ staged: SRC, ...options });
  const r = await p.review();
  expect(r.status, r.output).toBe(0);
  expect(p.reviewerCalled(), r.output).toBe(true);
  expect(p.state.scans, r.output).toBe(scans);
  return r.output;
}

async function expectRefused(options) {
  p = await makeSonarProject({ staged: SRC, ...options });
  const r = await p.review();
  expect(r.status, r.output).toBe(1);
  expect(p.reviewerCalled(), r.output).toBe(false);
  return r.output;
}

describe("scenario: a broken Sonar that kj repairs", () => {
  it("a server still starting is waited for", async () => {
    const output = await expectReviewed({ server: { starting: 2 } });
    expect(output).toContain("SonarQube is starting");
  });

  it("a rejected token is renewed with the saved admin password, kept and never printed", async () => {
    const output = await expectReviewed({ token: fakeToken("expired"), server: { token: fakeToken("other") } });
    const { token } = p.state;
    expect(token).not.toBe("squ_other");
    expect(fs.readFileSync(path.join(p.kjHome, "sonar.token"), "utf8")).toBe(token);
    for (const secret of [token, "squ_expired", ADMIN_PASSWORD]) expect(output).not.toContain(secret);
  });

  it("a project with no source folder and no properties is analysed where its code is", async () => {
    await expectReviewed({ staged: { "index.js": "export const a = 1;\n" } });
  });

  it("a source outside sonar.sources is analysed by a second scan", async () => {
    const files = { ...SRC, "sonar-project.properties": "sonar.projectKey=scn\nsonar.sources=src\n" };
    const output = await expectReviewed({ files, staged: { "tools/gen.js": "export const g = 1;\n" } }, 2);
    expect(output).toContain("outside sonar.sources analysed too: tools/gen.js");
  });

  it("an analysis the server failed is scanned again", async () => {
    await expectReviewed({ server: { failedScans: 1 } }, 2);
  });
});

describe("scenario: a Sonar that refuses the diff", () => {
  it("with no server and no Docker it names the cause and one fix, and the commit is refused", async () => {
    const output = await expectRefused({ up: false, docker: false, gate: true });
    const refusal = output.split("\n").find((line) => line.startsWith("✗ Sonar is mandatory"));
    expect(refusal, output).toContain("docker is not installed");
    expect(refusal.match(/Fix:/g)).toHaveLength(1);
    const commit = p.commit("feat: change");
    expect(commit.status, commit.output).not.toBe(0);
    expect(commit.output).toMatch(/rejected/i);
    expect(p.git("log", "-1", "--format=%s").trim()).toBe("chore: setup");
  });

  it("a BLOCKER on an added line is refused without asking the reviewer", async () => {
    const issue = { project: "scn", component: "scn:src/a.js", line: 1, rule: "javascript:S3516", severity: "BLOCKER", message: "broken" };
    expect(await expectRefused({ server: { issues: [issue] } })).toContain("REJECTED by sonar");
    expect(p.state.scans).toBe(1);
  });
});
