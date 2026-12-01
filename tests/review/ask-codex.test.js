// HU-5247: when Codex's footprint is of an earlier commit, publishing asks it once for the head.
import { describe, it, expect } from "vitest";
import { askCodex } from "../../src/review/ask-codex.js";

const HEAD = "b".repeat(40);
const OLD = "a".repeat(40);
const info = { headRefOid: HEAD };
const BOT = { __typename: "Bot", login: "chatgpt-codex-connector" };
const footprint = (sha, status = "completed") => ({
  author: BOT,
  editor: null,
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status, has_unresolved_findings: false } })} -->`,
});
const bodyFor = (sha) => `@codex review\n\n<!-- kj-head: ${sha} -->`;
const request = (body) => ({ author: { __typename: "User", login: "someone" }, editor: null, body });

function fakeRun(comments, { asked = [], fail = "" } = {}) {
  return async (cmd, args, opts) => {
    const step = args[0] === "api" ? "read" : "ask";
    if (fail === step) return { exitCode: 1, stdout: "", stderr: "HTTP 502\nbad gateway" };
    if (step === "ask") asked.push({ cmd, args, cwd: opts?.cwd });
    return { exitCode: 0, stdout: comments.map((c) => JSON.stringify(c)).join("\n") };
  };
}

const ask = async (comments, opts) => {
  const asked = [];
  const result = await askCodex({ projectDir: "/repo", pr: 42, info, run: fakeRun(comments, { asked, ...opts }) });
  return { result, asked };
};

describe("askCodex", () => {
  it("its last review is of an earlier commit: asks once, in the project dir", async () => {
    const { result, asked } = await ask([footprint(OLD)]);
    expect(result).toEqual({ asked: "bbbbbbb" });
    expect(asked).toEqual([{ cmd: "gh", args: ["pr", "comment", "42", "--body", bodyFor(HEAD)], cwd: "/repo" }]);
  });

  it("a request for another head, or without the marker, does not count: asks", async () => {
    const { asked } = await ask([footprint(OLD), request(bodyFor(OLD)), request("@codex review")]);
    expect(asked).toHaveLength(1);
  });

  it("a comment of any author with the marker of this head: does not ask again", async () => {
    expect(await ask([footprint(OLD), request(bodyFor(HEAD))])).toEqual({ result: {}, asked: [] });
  });

  it.each([
    ["absent", []],
    ["reviewed", [footprint(HEAD)]],
    ["in progress", [footprint(OLD, "in_progress")]],
    ["unreadable", [footprint("nope")]],
  ])("footprint %s: does not ask", async (_state, comments) => {
    expect(await ask(comments)).toEqual({ result: {}, asked: [] });
  });

  it.each(["read", "ask"])("gh failing to %s: one warning line, no error", async (fail) => {
    const { result, asked } = await ask([footprint(OLD)], { fail });
    expect(asked).toEqual([]);
    expect(result.warning).toMatch(/^Codex was not asked to review bbbbbbb: .*HTTP 502 bad gateway$/);
  });
});
