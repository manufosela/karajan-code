// KJC-TSK-1651 (ADR 0059): the turn does not end while the session's cards wait, unless the stop is one kj can check.
import { describe, expect, it } from "vitest";
import { judgeStop, runningBackground, sessionCards, settleWithBoard } from "../../src/continuation/gate.js";

const out = (text) => ({ kind: "output", text });
const user = (text) => ({ kind: "user", text });
const assistant = (text) => ({ kind: "assistant", text });
const from = (tool, command, text) => ({ ...out(text), tool, command });

describe("sessionCards", () => {
  it("follows the cards the session created and moved, to their last status", () => {
    const texts = [
      out("✓ HU created: HU-10 (pending) in the shared board, issue #10"),
      out("✓ HU created: HU-11 (pending) in the shared board, issue #11"),
      out("✓ HU-10 → running"),
      out("✓ HU-10 → done"),
      out("✓ HU-12 → running"),
    ];
    expect(sessionCards(texts)).toEqual(new Map([["HU-10", "done"], ["HU-11", "pending"], ["HU-12", "running"]]));
  });
  it("leaves out cards the session only read", () => {
    expect(sessionCards([out("HU-20 pending - someone else's card")])).toEqual(new Map());
  });
  // KJC-BUG-0680: a test run prints kj's lines from its fixtures; only kj hu speaks for the session.
  it.each([
    ["a test run", "Bash", "npx vitest run"],
    ["a file read", "Read", undefined],
    ["a word that only ends in kj", "Bash", "okj hu list"],
    ["a test run after an echo of the words", "Bash", "echo 'kj hu ' && npx vitest run"],
    ["a search for the words", "Bash", 'grep -rn "kj hu add" tests'],
    ["another kj command quoting them", "Bash", 'kj rag query "kj hu add"'],
    ["an assignment with no command word", "Bash", "HU=HU-7"],
    ["a test run chained after kj hu", "Bash", "kj hu list && npx vitest run"],
    ["a test run chained before kj hu", "Bash", "npx vitest run; kj hu list"],
    ["a filter reading a file after kj hu", "Bash", "kj hu list && tail -1 tests/fixture.txt"],
    ["a filter fed a file after kj hu", "Bash", "kj hu list && tail -1 < tests/fixture.txt"],
  ])("leaves out the lines printed by %s", (_name, tool, command) => {
    expect(sessionCards([from(tool, command, "✓ HU created: HU-7 (pending)")])).toEqual(new Map());
  });
  it("does not let a test run beside kj hu settle a card of the session", () => {
    const texts = [
      from("Bash", 'kj hu add "x" --ref Y', "✓ HU created: HU-4978 (pending) in the shared board"),
      from("Bash", "kj hu list && npx vitest run", "HU-4978 pending x\n✓ HU-4978 → done"),
    ];
    expect(sessionCards(texts)).toEqual(new Map([["HU-4978", "pending"]]));
  });
  it("takes the lines kj hu prints, also behind a cd, a pipe, an assignment or a path", () => {
    const texts = [
      from("Bash", 'kj hu add "x" --ref Y', "✓ HU created: HU-4978 (pending) in the shared board"),
      from("Bash", "cd lane && kj hu move HU-4978 done 2>&1 | tail -1", "✓ HU-4978 → done"),
      from("Bash", "KARAJAN_HOME=k ~/.local/bin/kj hu add y", "✓ HU created: HU-4979 (pending)"),
      from("Bash", "kj hu add z && kj hu move HU-4980 running 2>&1 | head -n 5", "✓ HU created: HU-4980 (pending)\n✓ HU-4980 → running"),
    ];
    expect(sessionCards(texts)).toEqual(new Map([["HU-4978", "done"], ["HU-4979", "pending"], ["HU-4980", "running"]]));
  });
});

describe("runningBackground", () => {
  it("names the background tasks started without their completion notice", () => {
    const texts = [
      out("Command running in background with ID: aaa111. Output is being written to: /x"),
      out("Command running in background with ID: bbb222. Output is being written to: /y"),
      user("<task-notification>\n<task-id>aaa111</task-id>\n<status>completed</status>"),
    ];
    expect(runningBackground(texts)).toEqual(["bbb222"]);
  });
  it("counts a background subagent, a timed-out command, and a monitor until their completion notice arrives", () => {
    const started = [
      from("Agent", undefined, "Async agent launched successfully. (This tool result is internal metadata)\nagentId: aaabbb111 (internal ID - do not mention to user)\nThe agent is working in the background."),
      from("Task", undefined, "Async agent launched successfully. (This tool result is internal metadata)\nagentId: cccddd222 (internal ID - do not mention to user)\nThe agent is working in the background."),
      from("Bash", "npm test", "Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /tmp/out"),
      from("Monitor", undefined, "Monitor started (task bqm000222, expires in 30m unless the source ends first)"),
    ];
    expect(runningBackground(started)).toEqual(["aaabbb111", "cccddd222", "b4d000111", "bqm000222"]);

    const partial = [
      ...started,
      user("<task-notification>\n<task-id>aaabbb111</task-id>\n<status>completed</status>\n</task-notification>"),
      user("<task-notification>\n<task-id>b4d000111</task-id>\n<status>completed</status>\n</task-notification>"),
    ];
    expect(runningBackground(partial)).toEqual(["cccddd222", "bqm000222"]);

    const allDone = [
      ...partial,
      user("<task-notification>\n<task-id>cccddd222</task-id>\n<status>completed</status>\n</task-notification>"),
      user("<task-notification>\n<task-id>bqm000222</task-id>\n<status>completed</status>\n</task-notification>"),
    ];
    expect(runningBackground(allDone)).toEqual([]);
  });
  it("keeps counting an output with no known tool for every background start form", () => {
    const texts = [
      out("Async agent launched successfully.\nagentId: aaabbb111\nThe agent is working in the background."),
      out("Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /tmp/out"),
      out("Monitor started (task bqm000222, expires in 30m unless the source ends first)"),
    ];
    expect(runningBackground(texts)).toEqual(["aaabbb111", "b4d000111", "bqm000222"]);
  });
  it("does not end a running task on a notice without <status>", () => {
    const texts = [
      from("Monitor", undefined, "Monitor started (task bqm000222, expires in 30m unless the source ends first)"),
      user("<task-notification>\n<task-id>bqm000222</task-id>\n<summary>Monitor event: build finished</summary>\n</task-notification>"),
    ];
    expect(runningBackground(texts)).toEqual(["bqm000222"]);

    const ended = [
      ...texts,
      user("<task-notification>\n<task-id>bqm000222</task-id>\n<status>completed</status>\n</task-notification>"),
    ];
    expect(runningBackground(ended)).toEqual([]);
  });
  it("stops counting a background task that was stopped by hand without a completion notice", () => {
    const texts = [
      from("Bash", "kj test", "Command running in background with ID: b2q000333. Output is being written to: /x"),
      from("Bash", "npm test", "Command running in background with ID: b2q000444. Output is being written to: /y"),
      from("Bash", "node server.js", "Command running in background with ID: b2q000555. Output is being written to: /z"),
      out('{"message":"Successfully stopped task: b2q000333 (kj test)","task_id":"b2q000333","task_type":"local_bash"}'),
      from("TaskStop", undefined, '{"message":"Successfully stopped task: b2q000444 (npm test)","task_id":"b2q000444","task_type":"local_bash"}'),
    ];
    expect(runningBackground(texts)).toEqual(["b2q000555"]);
  });
  it.each([
    ["a grep of a transcript for a background command", "Bash", 'grep "Command running in background" transcript.jsonl', "Command running in background with ID: aaa111. Output is being written to: /x", { background: false }],
    ["a cat of a transcript for a timed-out command", "Bash", "cat transcript.jsonl", "line 1\nCommand did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x\nline 2", { background: false }],
    ["a grep of a transcript for a subagent", "Bash", "grep agentId transcript.jsonl", "Async agent launched successfully.\nagentId: aaabbb111\nThe agent is working in the background.", { background: false }],
    ["a cat of a transcript for a monitor", "Bash", "cat transcript.jsonl", "Monitor started (task bqm000222, expires in 30m unless the source ends first)", { background: false }],
    ["a Read tool call", "Read", undefined, "Command running in background with ID: aaa111\nAsync agent launched successfully.\nagentId: aaabbb111\nMonitor started (task bqm000222, expires in 30m)", {}],
    ["a Monitor output quoting an agent launch", "Monitor", undefined, "Async agent launched successfully.\nagentId: aaabbb111\nThe agent is working in the background.", {}],
    ["an Agent output quoting a monitor start", "Agent", undefined, "Monitor started (task bqm000222, expires in 30m unless the source ends first)", {}],
  ])("ignores background start texts printed by %s", (_name, tool, command, text, extra) => {
    expect(runningBackground([{ ...from(tool, command, text), ...extra }])).toEqual([]);
  });
  it("ignores background start texts quoted by the user or the assistant", () => {
    const quoted = [
      "Command running in background with ID: aaa111. Output is being written to: /x",
      "Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /y",
      "Async agent launched successfully.\nagentId: aaabbb111\nThe agent is working in the background.",
      "Monitor started (task bqm000222, expires in 30m unless the source ends first)",
    ].join("\n");
    expect(runningBackground([user(quoted), assistant(quoted)])).toEqual([]);
  });
  it("ignores background start texts printed inside a git diff", () => {
    const diff = [
      '@@ -60,2 +60,4 @@ describe("runningBackground", () => {',
      '+      out("Command running in background with ID: aaa111. Output is being written to: /x"),',
      '+      out("Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x"),',
    ].join("\n");
    expect(runningBackground([from("Bash", "git diff", diff)])).toEqual([]);
  });
  it("ignores background start texts printed by a test run", () => {
    expect(runningBackground([
      from("Bash", "npx vitest run", "  ✓ counts Command running in background with ID: aaa111"),
    ])).toEqual([]);
  });
  it("counts a command moved to the background at the start of a line after its own output", () => {
    const output = [
      "running suite 1",
      "3 passed",
      "waiting on integration...",
      "Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x",
    ].join("\n");
    expect(runningBackground([from("Bash", "kj test --all | tail -5", output)])).toEqual(["b4d000111"]);
  });
  it("still clears a line-started background task on TaskStop or a completion notice", () => {
    const output = [
      "line 1",
      "line 2",
      "line 3",
      "Command did not complete within its 600s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x",
    ].join("\n");
    const started = from("Bash", "kj test --all | tail -5", output);
    expect(runningBackground([
      started,
      from("TaskStop", undefined, '{"message":"Successfully stopped task: b4d000111 (kj test)","task_id":"b4d000111","task_type":"local_bash"}'),
    ])).toEqual([]);
    expect(runningBackground([
      started,
      user("<task-notification>\n<task-id>b4d000111</task-id>\n<status>completed</status>\n</task-notification>"),
    ])).toEqual([]);
  });
  it("counts Command running in background only when launched in background or without background metadata, never when background: false", () => {
    const text = "Command running in background with ID: aaa111. Output is being written to: /x";
    expect(runningBackground([{ ...from("Bash", "tail -f app.log", text), background: true }])).toEqual(["aaa111"]);
    expect(runningBackground([{ ...from("Bash", "cat notes.txt", text), background: false }])).toEqual([]);
    expect(runningBackground([{ ...from("Bash", "cd /x && cat notes.txt", text), background: false }])).toEqual([]);
    expect(runningBackground([from("Bash", "tail -f app.log", text)])).toEqual(["aaa111"]);
  });
  it("counts a command moved to the background at the end of its output (even before Session cwd remains), and ignores it in the middle", () => {
    const timedOut = "Command did not complete within its 120s timeout and was moved to the background (ID: b4d000111). Output is being written to: /x";
    const cwdNote = "Session cwd remains /x; directory changes made by the backgrounded command do not apply to subsequent commands.";
    expect(runningBackground([from("Bash", "grep -r x /", `match 1\n${timedOut}`)])).toEqual(["b4d000111"]);
    expect(runningBackground([{ ...from("Bash", "cd /x && npm test", `running\n${timedOut}\n${cwdNote}\n`), background: false }])).toEqual(["b4d000111"]);
    expect(runningBackground([{ ...from("Bash", "cat notes.txt", `line 1\n${timedOut}\n${cwdNote}`), background: false }])).toEqual(["b4d000111"]);
    expect(runningBackground([from("Bash", "cat notes.txt", `header\n${timedOut}\nmore notes`)])).toEqual([]);
    expect(runningBackground([{ ...from("Bash", "cd /x && cat notes.txt", `header\n${timedOut}\nmore notes`), background: false }])).toEqual([]);
    expect(runningBackground([{ ...from("Bash", "cat notes.txt", `header\n${timedOut}\n${cwdNote}\nmore notes`), background: false }])).toEqual([]);
  });
});

describe("judgeStop", () => {
  const cards = new Map([["HU-1", "done"], ["HU-2", "pending"]]);
  const base = { cards, handoffsOpen: false, background: [] };
  it("lets the turn end when none of the session's cards is pending or running", () => {
    expect(judgeStop({ ...base, cards: new Map([["HU-1", "done"]]), text: "All done." })).toEqual({ hold: false });
  });
  it("holds a turn that stops with cards left and no stated reason, naming the next card", () => {
    const verdict = judgeStop({ ...base, text: "Llevamos mucho rato, seguimos mañana." });
    expect(verdict).toMatchObject({ hold: true, next: "HU-2" });
    expect(verdict.reason).toMatch(/HU-2.*Me paro por/s);
  });
  it("holds a stated reason kj cannot check", () => {
    expect(judgeStop({ ...base, text: "Hecho HU-1.\n\nMe paro por llevar mucho tiempo." })).toMatchObject({ hold: true, next: "HU-2" });
  });
  it.each([
    ["an open handoff", { handoffsOpen: true }, "Me paro por esperar tu sello."],
    ["a question that closes the message", {}, "¿Hacemos la HU-2 con la opción A?\n\nMe paro por esperar tu respuesta."],
    ["a background task still running", { background: ["bbb222"] }, "Stopping because the CI is still running."],
  ])("lets a stated stop end the turn with %s", (_name, extra, text) => {
    expect(judgeStop({ ...base, ...extra, text })).toEqual({ hold: false });
  });
  it("does not take a checkable fact without a stated stop", () => {
    expect(judgeStop({ ...base, handoffsOpen: true, text: "Hecho." })).toMatchObject({ hold: true });
  });
});

// KJC-BUG-0622 (#4478): the transcript remembers moves the board has since overtaken.
describe("settleWithBoard", () => {
  const cards = new Map([["HU-1", "running"], ["HU-2", "pending"], ["HU-3", "running"], ["HU-4", "pending"]]);
  const board = new Map([
    ["HU-1", { status: "done", claimed_by: null }],
    ["HU-2", { status: "running", claimed_by: "someone" }],
    ["HU-3", { status: "running", claimed_by: "me" }],
  ]);
  it("takes the board's status, drops cards someone else holds and keeps the ones it does not know", () => {
    expect(settleWithBoard(cards, board, "me")).toEqual(new Map([["HU-1", "done"], ["HU-3", "running"], ["HU-4", "pending"]]));
  });
  it("keeps a held card when kj cannot tell who works this clone", () => {
    expect(settleWithBoard(cards, board, null).get("HU-2")).toBe("running");
  });
});
