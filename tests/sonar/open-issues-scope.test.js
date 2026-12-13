import { describe, it, expect, vi } from "vitest";

// KJC-BUG-0339 (#2099): kj audit --security listed SonarQube issues of other
// projects on the same server: the query's projectKeys filter is ignored by
// current SonarQube, which then answers with every project's issues. The query
// names the project in `components` and the answer is filtered by its key too.
const urls = [];
vi.mock("../../src/sonar/http.js", () => ({
  sonarGet: vi.fn(async (url) => {
    urls.push(url);
    const issues = [
      { key: "1", project: "mine", component: "mine:src/a.js", rule: "s1", severity: "MAJOR" },
      { key: "2", project: "other-repo", component: "other-repo:src/secret/path.js", rule: "s2", severity: "CRITICAL" },
      { key: "3", component: "mine:src/b.js", rule: "s3", severity: "MINOR" },
    ];
    return { status: 200, body: JSON.stringify({ issues }) };
  }),
}));
vi.mock("../../src/sonar/project-key.js", () => ({
  resolveSonarqubeProjectKey: vi.fn(async () => "mine"),
  canResolveSonarqubeProjectKey: vi.fn(async () => true),
}));

const { getOpenIssues } = await import("../../src/sonar/api.js");

describe("getOpenIssues keeps to the current project", () => {
  it("asks for the project's components and drops issues of any other project", async () => {
    const r = await getOpenIssues({ projectDir: "/p", sonarqube: { host: "http://sonar.test", token: "t" } });
    expect(urls.at(-1)).toContain("components=mine");
    expect(r.issues.map((i) => i.key)).toEqual(["1", "3"]);
    expect(r.total).toBe(2);
  });

  it("a project key with colons (Maven-style) keeps its components without a project field", async () => {
    const { resolveSonarqubeProjectKey } = await import("../../src/sonar/project-key.js");
    const { sonarGet } = await import("../../src/sonar/http.js");
    resolveSonarqubeProjectKey.mockResolvedValueOnce("org.acme:app");
    sonarGet.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ issues: [{ key: "a", component: "org.acme:app:src/A.java" }, { key: "b", component: "org.acme:other:src/B.java" }] }),
    });
    const r = await getOpenIssues({ projectDir: "/p", sonarqube: { host: "http://sonar.test", token: "t" } });
    expect(r.issues.map((i) => i.key)).toEqual(["a"]);
  });
});
