// HU-5667 (#5664): no string literal in kj init's source names the retired kj run command.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { __test__ } from "../../src/commands/init.js";

const INIT_SOURCE = new URL("../../src/commands/init.js", import.meta.url);

/** Source lines without comments: code the user can read in a prompt or an output line. */
function nonCommentLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
}

describe("kj init source (HU-5667)", () => {
  it("names no retired kj run command in any prompt or output string", () => {
    const code = nonCommentLines(readFileSync(INIT_SOURCE, "utf8")).join("\n");
    expect(code).not.toMatch(/\bkj\s+run\b/i);
  });
});

/** The auto-commit question askGitAutomation puts to the user. */
async function autoCommitPrompt() {
  const prompts = [];
  const wizard = {
    confirm: async (question) => {
      prompts.push(String(question));
      return false;
    },
    ask: async () => "",
  };
  const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  await __test__.askGitAutomation(wizard, {}, logger);
  return prompts.find((question) => /auto-commit/i.test(question));
}

describe("kj init auto-commit prompt (HU-5667)", () => {
  it("never recommends auto-commit: no v5 command reads git.auto_commit", async () => {
    const prompt = await autoCommitPrompt();
    expect(prompt).toBeDefined();
    expect(prompt).not.toMatch(/recommend/i);
    expect(prompt).toMatch(/`kj code` never commits/);
    expect(prompt).toMatch(/after `kj review --staged`/);
  });
});
