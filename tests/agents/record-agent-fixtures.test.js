// HU-5229: the recorder must not copy the recording user's SessionStart hook text
// (private instructions) into the fixtures; only the fixture's own hook output survives.
import { describe, it, expect } from "vitest";
import { trimInitEvents } from "../../scripts/record-agent-fixtures.mjs";

const PRIVATE_TEXT = "PRIVATE: always answer in a private style";
const hookEvent = (subtype, extra) => ({
  type: "system",
  subtype,
  hook_id: "redacted-id",
  hook_name: "SessionStart:startup",
  hook_event: "SessionStart",
  uuid: "redacted-id",
  session_id: "redacted-id",
  ...extra,
});
const ndjson = (events) => events.map((event) => JSON.stringify(event)).join("\n");

describe("trimInitEvents keeps only the fixture's own hook output (NDJSON)", () => {
  it("a foreign hook_response output does not survive", () => {
    const stdout = ndjson([hookEvent("hook_response", { output: PRIVATE_TEXT, stdout: PRIVATE_TEXT, stderr: "", exit_code: 0, outcome: "success" })]);
    const trimmed = trimInitEvents(stdout);
    expect(trimmed).not.toContain(PRIVATE_TEXT);
    expect(JSON.parse(trimmed)).toMatchObject({ output: "", stdout: "", stderr: "", exit_code: 0, outcome: "success" });
  });

  it("the fixture's own hook output survives, trimmed", () => {
    const stdout = ndjson([hookEvent("hook_response", { output: "kj-fixture-hook\n", stdout: "kj-fixture-hook\n", stderr: "" })]);
    expect(JSON.parse(trimInitEvents(stdout))).toMatchObject({ output: "kj-fixture-hook", stdout: "kj-fixture-hook" });
  });

  it("a hook_started that carries foreign text loses it", () => {
    const stdout = ndjson([hookEvent("hook_started", { output: PRIVATE_TEXT })]);
    expect(JSON.parse(trimInitEvents(stdout)).output).toBe("");
  });

  it("extra keys that carry the hook text elsewhere are dropped", () => {
    const stdout = ndjson([hookEvent("hook_response", { additionalContext: PRIVATE_TEXT, message: PRIVATE_TEXT })]);
    const trimmed = trimInitEvents(stdout);
    expect(trimmed).not.toContain(PRIVATE_TEXT);
    expect(JSON.parse(trimmed)).not.toHaveProperty("additionalContext");
    expect(JSON.parse(trimmed)).not.toHaveProperty("message");
  });
});

describe("trimInitEvents leaves non-hook events untouched", () => {
  it("a system event that is not a hook keeps every key", () => {
    const status = { type: "system", subtype: "status", status: "compacting", session_id: "redacted-id" };
    expect(JSON.parse(trimInitEvents(ndjson([status])))).toEqual(status);
  });
});

describe("trimInitEvents keeps only the fixture's own hook output (JSON array)", () => {
  it("a foreign hook output does not survive and the own one does", () => {
    const array = JSON.stringify([
      hookEvent("hook_response", { output: PRIVATE_TEXT }),
      hookEvent("hook_response", { output: "kj-fixture-hook\n" }),
    ]);
    const trimmed = trimInitEvents(array);
    expect(trimmed).not.toContain(PRIVATE_TEXT);
    const [foreign, own] = JSON.parse(trimmed);
    expect(foreign.output).toBe("");
    expect(own.output).toBe("kj-fixture-hook");
  });
});
