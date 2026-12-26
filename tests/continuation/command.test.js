// KJC-TSK-1651 (ADR 0059): kj continuation gate reads the session's transcript; the hook holds on exit 2.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { continuationGateCommand } from "../../src/commands/continuation.js";
import { savePlan } from "../../src/plan/plan-store.js";

let dir, transcript, errors;
const logger = { error: (line) => errors.push(line) };
const line = (entry) => JSON.stringify(entry);
const toolResult = (text) => ({ type: "user", message: { content: [{ type: "tool_result", content: text }] } });
// A Bash call and its result, paired by id as the transcript writes them.
const bash = (id, command, text, input = {}) => [
  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command, ...input } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } },
];
const agent = (id, text) => [
  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Agent", input: { run_in_background: true } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } },
];
const said = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const write = (...entries) => writeFileSync(transcript, entries.map(line).join("\n"));
const gate = (mode, handoffs = []) => continuationGateCommand({ flags: { transcript }, config: { projectDir: dir, method_gates: mode ? { continuation: mode } : {} }, logger, handoffsFn: () => handoffs, whoFn: () => "me" });
// The shared board's mirror, as kj hu list writes it on this machine.
const mirror = (hu) => savePlan(dir, { version: 2, planId: "plan-github-board", task: "Shared HU Board", status: "ready", hus: [{ id: "HU-7", short_id: "HU-7", title: "t", ...hu }] });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-continuation-"));
  vi.stubEnv("KJ_PLANS_DIR", join(dir, "plans"));
  transcript = join(dir, "t.jsonl");
  errors = [];
  write({ type: "user", message: { content: "haz las HUs" } }, toolResult("✓ HU created: HU-7 (pending) in the shared board"), said("Llevamos mucho, lo dejamos aquí."));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("kj continuation gate", () => {
  it("holds by default with exit 2 and names the next card", async () => {
    expect(await gate()).toBe(2);
    expect(errors.join("\n")).toMatch(/HU-7/);
  });
  it("only reports in warn mode, and is silent when off", async () => {
    expect(await gate("warn")).toBe(0);
    expect(errors).toHaveLength(1);
    errors = [];
    expect(await gate("off")).toBe(0);
    expect(errors).toEqual([]);
  });
  it("lets a stated stop end the turn while a handoff of the project is open", async () => {
    write(toolResult("✓ HU created: HU-7 (pending)"), said("Me paro por esperar tu sello."));
    expect(await gate(null, [{ status: "pending" }])).toBe(0);
    expect(await gate(null, [{ status: "done" }])).toBe(2);
  });
  // KJC-BUG-0680: the command behind each output says whether its card lines are the session's.
  it.each(["npx vitest run", "kj hu list && npx vitest run"])("does not hold for the card lines a test run prints (%s)", async (command) => {
    write(...bash("t1", command, "✓ HU created: HU-7 (pending)"), said("Hecho."));
    expect(await gate()).toBe(0);
  });
  it("holds for a card kj hu add created, until kj hu move settles it", async () => {
    const added = bash("t1", 'kj hu add "x" --ref Y', "✓ HU created: HU-4978 (pending) in the shared board");
    write(...added, said("Hecho."));
    expect(await gate()).toBe(2);
    expect(errors.join("\n")).toMatch(/HU-4978/);
    write(...added, ...bash("t2", "kj hu move HU-4978 done 2>&1 | tail -1", "✓ HU-4978 → done"), said("Hecho."));
    expect(await gate()).toBe(0);
  });
  // KJC-BUG-0677 (#4851): the hold's own feedback must not hide the stated stop.
  it("does not hold again when only the hook feedback follows the stated stop", async () => {
    const feedback = { type: "user", isMeta: true, message: { content: "Stop hook feedback:\nkj continuation: retenido" } };
    write({ type: "user", message: { content: "haz las HUs" } }, toolResult("✓ HU created: HU-7 (pending)"), said("Me paro por esperar el encargo del sello."), feedback);
    expect(await gate(null, [{ status: "pending" }])).toBe(0);
  });
  // KJC-BUG-0622 (#4478): a card the board has closed, or someone else holds, does not hold the turn.
  it("lets the turn end when the board has done the session's card", async () => {
    await mirror({ status: "done" });
    expect(await gate()).toBe(0);
  });
  it("lets the turn end when someone else holds the card, and holds it when this clone does", async () => {
    await mirror({ status: "running", claimed_by: "someone" });
    expect(await gate()).toBe(0);
    await mirror({ status: "running", claimed_by: "me" });
    expect(await gate()).toBe(2);
  });
  it("lets a stated stop end the turn while a background subagent runs, and holds once its notice arrives", async () => {
    const card = bash("c1", "kj hu move HU-7 running", "✓ HU-7 → running");
    const launched = agent("a1", "Async agent launched successfully. (This tool result is internal metadata)\nagentId: aaabbb111 (internal ID - do not mention to user)\nThe agent is working in the background.");
    const stop = said("Me paro por esperar al subagente");
    write(...card, ...launched, stop);
    expect(await gate()).toBe(0);

    const notice = { type: "user", message: { content: "<task-notification>\n<task-id>aaabbb111</task-id>\n<status>completed</status>\n</task-notification>" } };
    write(...card, ...launched, stop, notice, stop);
    expect(await gate()).toBe(2);
  });
  it("holds a stated stop when only a grep of a transcript shows a background task text", async () => {
    const card = bash("c1", "kj hu move HU-7 running", "✓ HU-7 → running");
    const grepped = bash("g1", "grep agentId transcript.jsonl", "Async agent launched successfully.\nagentId: aaabbb111\nThe agent is working in the background.");
    write(...card, ...grepped, said("Me paro por esperar al subagente"));
    expect(await gate()).toBe(2);
  });
  it("lets a stated stop end the turn while a background tail -f runs", async () => {
    const card = bash("c1", "kj hu move HU-7 running", "✓ HU-7 → running");
    const tailed = bash("t1", "tail -f app.log", "Command running in background with ID: aaa111. Output is being written to: /x", { run_in_background: true });
    write(...card, ...tailed, said("Me paro por esperar al tail"));
    expect(await gate()).toBe(0);
  });
  it("holds a stated stop when cd && cat prints a moved-to-background line in the middle of a file", async () => {
    const card = bash("c1", "kj hu move HU-7 running", "✓ HU-7 → running");
    const catted = bash("c2", "cd x && cat notes.txt", "header\nCommand did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x\nmore notes");
    write(...card, ...catted, said("Me paro por esperar al comando"));
    expect(await gate()).toBe(2);
  });
  it("gets out of the way when the transcript cannot be read", async () => {
    rmSync(transcript);
    expect(await gate()).toBe(0);
  });
});
