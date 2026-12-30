import { describe, expect, it } from "vitest";
import { agentOwnError, detectRateLimit } from "../../src/utils/rate-limit-detector.js";
import { isModelUnavailableText } from "../../src/agents/model-errors.js";

const BANNER = "OpenAI Codex v0.114.0 (research preview)\n--------\nworkdir: /tmp/repo\nmodel: MARKER-model\n--------";

describe("detectRateLimit — agent's own error vs echoed prompt or files (HU-6290)", () => {
  it("ignores rate limit, 429 and throttling in codex's echoed prompt when its own error is another one", () => {
    const stderr = `${BANNER}\nuser\nCheck rate limit, HTTP 429 and throttling\nERROR: stream disconnected: invalid schema`;
    expect(detectRateLimit({ stderr, stdout: "" }).isRateLimit).toBe(false);
  });

  it("ignores limit words in files printed while codex worked", () => {
    const stderr = `${BANNER}\nuser\nInspect\ncodex\nexec\n/bin/bash -lc 'cat a.js'\n// rate limit HTTP 429 throttling\nERROR: stream disconnected: invalid schema`;
    expect(detectRateLimit({ stderr, stdout: "" }).isRateLimit).toBe(false);
  });

  it("ignores a real limit message pasted at the end of the prompt when the error is another one", () => {
    const stderr = `${BANNER}\nuser\nCard:\nYou've hit your usage limit. Try again at 2099-01-01T00:00:00Z\nERROR: stream disconnected: invalid schema`;
    expect(detectRateLimit({ stderr, stdout: "" }).isRateLimit).toBe(false);
  });

  it("ignores retired-model error even when prompt mentions rate limit", () => {
    const stderr = `${BANNER}\nuser\nrate limit\nERROR: {"error":{"message":"The 'MARKER-model' model is not supported when using Codex with a ChatGPT account."}}`;
    expect(detectRateLimit({ stderr, stdout: "" }).isRateLimit).toBe(false);
  });

  it("still detects codex usage limit after a long echoed prompt", () => {
    const stderr = `${BANNER}\nuser\n${"line\n".repeat(120)}ERROR: You've hit your usage limit. Try again at 2099-01-01T00:00:00Z`;
    const res = detectRateLimit({ stderr, stdout: "" });
    expect(res.isRateLimit).toBe(true);
    expect(res.cooldownUntil).toBe("2099-01-01T00:00:00.000Z");
  });

  it("still detects claude, agy and 429 real limit messages", () => {
    const claude = detectRateLimit({ stderr: "", stdout: "You've hit your session limit · resets 10pm (Europe/Madrid)" });
    const agy = detectRateLimit({ stderr: "RESOURCE_EXHAUSTED: quota exceeded", stdout: "" });
    const generic = detectRateLimit({ stderr: "429 Too Many Requests", stdout: "" });

    expect(claude.isRateLimit).toBe(true);
    expect(claude.agent).toBe("claude");
    expect(agy.isRateLimit).toBe(true);
    expect(agy.agent).toBe("agy");
    expect(generic.isRateLimit).toBe(true);
  });

  it.each([
    ["ERROR: 429 Too Many Requests", `${BANNER}\nuser\nERROR: 429 Too Many Requests\nERROR: 429 Too Many Requests`],
    ["429 Too Many Requests", "working\n429 Too Many Requests"],
  ])("detects a limit when the prompt holds %s and the output ends with it", (promptLine, stderr) => {
    expect(detectRateLimit({ stderr, stdout: "", input: `Prompt:\n${promptLine}` }).isRateLimit).toBe(true);
  });

  it("ignores limit text at the end of stdout when stderr already reports another ERROR:", () => {
    expect(detectRateLimit({ stderr: "ERROR: invalid schema", stdout: "cat a.js\n429 Too Many Requests" }).isRateLimit).toBe(false);
  });

  it("detects a limit in stderr when stdout holds an ERROR: printed while working", () => {
    expect(detectRateLimit({ stderr: "RESOURCE_EXHAUSTED: quota exceeded", stdout: "ERROR: request failed" }).isRateLimit).toBe(true);
  });
});

describe("agentOwnError (HU-6290)", () => {
  it("keeps from the last ERROR: line onward and drops echoed lines before it", () => {
    const stderr = `${BANNER}\nuser\nrate limit\nERROR: earlier\nnoise\nERROR: MARKER_FINAL_ERR\ndetail`;
    expect(agentOwnError({ stderr })).toBe("ERROR: MARKER_FINAL_ERR\ndetail");
  });

  it("strips lines present in input even when no ERROR: line follows", () => {
    expect(agentOwnError({ stderr: "429 from prompt\nMARKER_OWN_ERR", input: "429 from prompt" })).toBe("MARKER_OWN_ERR");
  });

  it("falls back to the last 5 non-empty lines per stream and returns empty string when empty", () => {
    const stderr = ["l1", "l2", "", "l3", "l4", "l5", "l6", "l7"].join("\n");
    expect(agentOwnError({ stderr, stdout: "out1\n\nout2" })).toBe("l3\nl4\nl5\nl6\nl7\nout1\nout2");
    expect(agentOwnError()).toBe("");
  });
});

describe("agentOwnError prompt occurrences (HU-6306)", () => {
  it("ignores an echoed invalid model error before an unprefixed failure", () => {
    const input = "ERROR: invalid model";
    const stderr = `${BANNER}\nuser\n${input}\nstream disconnected: invalid schema`;
    const own = agentOwnError({ stderr, input });

    expect(own).toContain("stream disconnected: invalid schema");
    expect(own).not.toContain(input);
    expect(isModelUnavailableText(own)).toBe(false);
    expect(detectRateLimit({ stderr, input }).isRateLimit).toBe(false);
  });

  it.each(["MARKER repeated line", "ERROR: MARKER repeated line"])(
    "drops the first two copies of %s and keeps the third",
    (line) => {
      const input = `${line}\n${line}`;
      const stderr = `${line}\n${line}\n${line}\nMARKER detail`;
      expect(agentOwnError({ stderr, input })).toBe(`${line}\nMARKER detail`);
    },
  );

  it("keeps the last output line even when it appears in the prompt", () => {
    expect(agentOwnError({ stderr: "MARKER preceding\nMARKER last", input: "MARKER last" }))
      .toBe("MARKER preceding\nMARKER last");
  });

  it.each([
    ["ERROR: 429 Too Many Requests", true, false],
    ["ERROR: invalid model", false, true],
  ])("keeps an agent's own repeated %s after its echo", (line, isLimit, isRetired) => {
    const input = line;
    const stderr = `${line}\n${line}\nMARKER detail`;
    const own = agentOwnError({ stderr, input });

    expect(own).toBe(`${line}\nMARKER detail`);
    expect(detectRateLimit({ stderr, input }).isRateLimit).toBe(isLimit);
    expect(isModelUnavailableText(own)).toBe(isRetired);
  });

  it("takes a matching non-final line as echo even when the agent echoed nothing", () => {
    expect(agentOwnError({ stderr: "MARKER shared\nMARKER failure", input: "MARKER shared" }))
      .toBe("MARKER failure");
  });

  it("returns a real ERROR line absent from the prompt and its following details", () => {
    const input = "MARKER prompt";
    const stderr = `${input}\nERROR: MARKER failure\nMARKER detail`;
    expect(agentOwnError({ stderr, input })).toBe("ERROR: MARKER failure\nMARKER detail");
  });
});
