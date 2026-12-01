// AB-F (KJC-TSK-0655): self-healing by issues. The brain diagnoses; kj
// composes a SANITIZED report (public output is a privacy boundary: no
// home paths, no usernames, no emails, never project code) and dedups
// against the public repo before anything is published.
import { afterEach, describe, it, expect, vi } from "vitest";
import os from "node:os";
import { composeIssue, sanitize, findSimilarIssues, newIssueUrl } from "../../src/environment/issue-report.js";

describe("sanitize", () => {
  it("redacts home paths, usernames and emails", () => {
    const dirty = [
      "Error at /home/manu/ws_npm-packages/karajan-code/src/x.js",
      "mac path /Users/jcasar/.nvm/versions/node",
      "contact: someone@example.com",
    ].join("\n");
    const clean = sanitize(dirty);
    expect(clean).not.toMatch(/\/home\/manu|jcasar|someone@example\.com/);
    expect(clean).toMatch(/~\/ws_npm-packages\/karajan-code\/src\/x\.js/);
    expect(clean).toMatch(/~\/\.nvm\/versions\/node/);
    expect(clean).toMatch(/\[redacted-email\]/);
  });

  it("leaves normal technical content untouched", () => {
    const text = "better-sqlite3 native addon failed: exit code 1";
    expect(sanitize(text)).toBe(text);
  });
});

describe("sanitize beyond home paths and emails (HU-5205)", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [String.raw`at C:\Users\jdoe\app\x.js`, String.raw`at ~\app\x.js`],
    [String.raw`at c:\\Users\\jdoe\\app`, String.raw`at ~\\app`],
    [String.raw`C:\Users\Jane Doe`, "~"],
    [String.raw`C:\Users\Jane Doe\x`, String.raw`~\x`],
    [String.raw`"C:\Users\Jane Doe" failed`, '"~" failed'],
    [String.raw`C:\Users\Jane O'Neil`, "~"],
    [String.raw`C:\Users\Jane Doe, C:\Users\Bob`, "~~"],
    ["C:/Users/jane/x failed", "~/x failed"],
    ["at file:///home/jdoe/app/x.js:3", "at ~/app/x.js:3"],
    ["at file:///C:/Users/jdoe/app", "at ~/app"],
    [["git clone https://bob", ":pw1@git.corp.io/r"].join(""), "git clone https://git.corp.io/r"],
    [["https://bob", ":p@w1@git.corp.io/r"].join(""), "https://git.corp.io/r"],
    ["GET https://api.corp.io/v1?key=abc&x=1 failed", "GET https://api.corp.io/v1 failed"],
    ["https://app.corp.io:8443?key=abc", "https://app.corp.io:8443"],
    ["https://app.corp.io/cb#token=abc", "https://app.corp.io/cb"],
    ["https://github.com/o/r/issues?q=kj#c1 failed", "https://github.com/o/r/issues failed"],
    ["https://karajancode.com/docs#a?x=1", "https://karajancode.com/docs"],
  ])("%j", (dirty, clean) => expect(sanitize(dirty)).toBe(clean));

  it.each([
    ["jdoe", "jdoe-box.corp.lan", "JDOE, jdoe-box.corp.lan, jdoe-box", "[redacted-name], [redacted-name], [redacted-name]"],
    ["jdoe", "box", "jdoes xjdoe jdoe_1 inbox", "jdoes xjdoe jdoe_1 inbox"],
    ["root", "pc", "root on pc", "root on pc"],
    ["runner", "localhost", "runner, localhost", "runner, localhost"],
    [null, "devbox", "on devbox", "on [redacted-name]"], // a uid with no user entry
  ])("user %j on host %j: %j", (username, hostname, dirty, clean) => {
    vi.spyOn(os, "userInfo").mockImplementation(() => { if (!username) throw new Error("ENOENT"); return { username }; });
    vi.spyOn(os, "hostname").mockReturnValue(hostname);
    expect(sanitize(dirty)).toBe(clean);
  });
});

describe("composeIssue", () => {
  it("builds a body with environment metadata and sanitized sections", () => {
    const { title, body } = composeIssue({
      title: "MCP fails from SEA binary",
      command: "kj doctor",
      error: "better-sqlite3 missing at /home/manu/.local/bin/kj",
      description: "Installed via curl; doctor FAILs on karajan-mcp.",
      env: { kjVersion: "4.0.1", nodeVersion: "22.12.0", platform: "darwin-arm64" },
    });
    expect(title).toBe("MCP fails from SEA binary");
    expect(body).toMatch(/kj 4\.0\.1/);
    expect(body).toMatch(/node 22\.12\.0/);
    expect(body).toMatch(/darwin-arm64/);
    expect(body).toMatch(/kj doctor/);
    expect(body).not.toMatch(/\/home\/manu/);
    expect(body).toMatch(/reported via `kj report-issue`/i);
    expect(body).not.toMatch(/no project code|personal data/); // HU-5205: only what kj checks
  });
});

describe("findSimilarIssues", () => {
  const issues = [
    { number: 12, title: "SEA binary breaks karajan-mcp (better-sqlite3 missing)", html_url: "https://github.com/manufosela/karajan-code/issues/12" },
    { number: 9, title: "kj harden overwrites global hooks", html_url: "u9" },
  ];

  it("matches open issues sharing meaningful title words", async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => issues });
    const hits = await findSimilarIssues("MCP fails: better-sqlite3 missing from SEA binary", { fetchFn });
    expect(hits.map((h) => h.number)).toEqual([12]);
    expect(fetchFn.mock.calls[0][0]).toMatch(/repos\/manufosela\/karajan-code\/issues/);
  });

  it("API failure degrades to empty (reporting must not depend on the dedup)", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await findSimilarIssues("anything", { fetchFn })).toEqual([]);
  });
});

describe("newIssueUrl", () => {
  it("prefills title and body, URL-encoded", () => {
    const url = newIssueUrl({ title: "A & B", body: "line\nline2" });
    expect(url).toMatch(/^https:\/\/github\.com\/manufosela\/karajan-code\/issues\/new\?/);
    expect(url).toMatch(/title=A%20%26%20B/);
    expect(url).toMatch(/body=line%0Aline2/);
  });
});
