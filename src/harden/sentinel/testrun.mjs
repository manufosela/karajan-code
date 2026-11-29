#!/usr/bin/env node
// kj sentinel test-run note (KJC-TSK-1825, ADR 0048), managed by `kj harden`.
// A Bash call that runs the project's tests leaves one line in the lane's traces,
// red or green, so kj stage's TDD light follows the red-green cycle.
// Stage wiring: governs nothing, writes nothing to stdout, never fails (exit 0).
// Copied byte for byte into .karajan/harness.
import process from "node:process";
import { ROOT } from "./sentinel-lib.mjs";
import { traceTestRun } from "./sentinel-activity.mjs";

let raw = "";
process.stdin.on("data", (d) => { raw += d; });
process.stdin.on("end", () => {
  try {
    traceTestRun(ROOT, JSON.parse(raw || "{}"));
  } catch { /* the note is for the stage: it never stops a session */ }
  process.exit(0);
});
