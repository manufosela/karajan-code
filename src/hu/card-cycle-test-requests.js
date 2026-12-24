// HU-6026: in a card cycle the coder never edits a test. What it changed in an existing test, helper or fixture outside the tester's
// contract is held back (put back as it was before the coder ran) and, with the reason the coder gave, goes to the tester, who decides it.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { join, relative, sep } from "node:path";
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { readContract, testFiles, workingTreeFiles } from "../test/contract.js";
import { atHead, contractPaths, CYCLE_COMMANDS } from "./card-cycle.js";
import { readCardEvents } from "./card-events.js";

const MAX_DIFF = 20000;
const git = (projectDir, ...args) => execFileSync("git", ["--literal-pathspecs", ...args], { cwd: projectDir, encoding: "utf8", stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
const text = (value) => (typeof value === "string" ? value.trim() : "");

/** The tests the coder asks to change in its answer, `{"tests":[{"file","why"}]}`: an entry with no file or no reason is no request. */
export function testRequestsIn(output) {
  const answer = agentAnswerText(String(output ?? ""));
  if (typeof answer !== "string") return [];
  for (let at = answer.lastIndexOf("{"); at >= 0; at = at > 0 ? answer.lastIndexOf("{", at - 1) : -1) {
    const asked = completeRequests(parseMaybeJsonString(answer.slice(at))?.tests);
    if (asked.length) return asked;
  }
  return [];
}

const completeRequests = (tests) => (Array.isArray(tests) ? tests.map((t) => ({ file: text(t?.file), why: text(t?.why) })).filter((t) => t.file && t.why) : []);

/** The changed files that already exist at HEAD, are tests by the rule kj code's checks use (src/test/ stays production code) and are not the tester's contract: the coder's edits to them are held back. */
function heldBack(projectDir, changed, cardId) {
  const contract = new Set(contractPaths(projectDir, cardId));
  const tests = new Set(testFiles([...workingTreeFiles(projectDir), ...changed], readContract(projectDir, cardId)));
  return changed.filter((p) => tests.has(p) && !contract.has(p) && atHead(projectDir, p) !== null);
}

/** Writes the whole change to those files (binary ones too) as one patch in kj's state folder, under a name no other round uses; returns its path from the project, or throws. */
function keepPatch(projectDir, cardId, files) {
  const patch = git(projectDir, "diff", "--binary", "HEAD", "--", ...files);
  if (!patch.trim()) throw new Error("the patch of the coder's test changes is empty");
  const folder = join(projectDir, ".karajan", "traces", "card-test-patches", cardId);
  const file = join(folder, `${Date.now()}-${randomUUID().slice(0, 8)}.patch`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, patch, { flag: "wx" });
  return relative(projectDir, file).split(sep).join("/");
}

/** The diff of one file as the findings show it: cut at MAX_DIFF, and saying so when it is cut. */
const shownDiff = (diff) => (diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[diff cut here: the whole change is in the patch]` : diff);

/**
 * Takes the coder's changes to those files out of the tree and the index, both put back as HEAD has them, and returns what they were: each file's diff from HEAD
 * and the patch that holds them whole. If the patch cannot be kept nothing is undone and `{ failed }` says why.
 */
function holdBack(projectDir, cardId, files) {
  if (!files.length) return { files: [] };
  let patch;
  try { patch = keepPatch(projectDir, cardId, files); } catch (err) { return { failed: `kj could not keep the patch of the coder's test changes, and undid nothing: ${err.message}` }; }
  const diffs = files.map((file) => ({ file, diff: shownDiff(git(projectDir, "diff", "HEAD", "--", file)) }));
  git(projectDir, "restore", "--source=HEAD", "--staged", "--worktree", "--", ...files);
  return { files: diffs, patch };
}

/**
 * What the coder asks of the tester (its edits to existing tests, put back to HEAD, and the requests in its answer), or null when it asks none; `kept` are the changes
 * that stay the coder's. `dirty` are the paths that had changes before the coder ran: if it touched one of those tests nothing is undone and `{ dirty }` names them.
 */
export function takeTestRequests({ projectDir, cardId, changed, output, dirty = new Set() }) {
  const held = heldBack(projectDir, changed, cardId);
  const unsafe = held.filter((p) => dirty.has(p));
  if (unsafe.length) return { dirty: unsafe };
  const { files, patch, failed } = holdBack(projectDir, cardId, held);
  if (failed) return { failed };
  const asked = testRequestsIn(output);
  if (!files.length && !asked.length) return null;
  return { kept: changed.filter((p) => !held.includes(p)), request: { files, asked, ...(patch && { patch }) } };
}

const section = ({ files, asked, patch }) => [
  "## The coder needs these tests changed: you decide the change",
  ...(patch ? [`The whole change is kept in the patch ${patch} (run: git apply ${patch} ) and git apply brings it back.`] : []),
  ...files.map((f) => `The coder changed ${f.file}; kj undid it. Its diff:\n${f.diff}`),
  ...asked.map((a) => `The coder asks for ${a.file}: ${a.why}`),
].join("\n");

/** A tester's retry that ran to its end: the coder's request was among its findings, and it decided it. */
const decides = (cardId) => (e) => !e.start && e.command === CYCLE_COMMANDS.test_retry(cardId) && e.outcome !== "failed";

/** The coder's last test request while no tester's retry has decided it since, whatever events (a failed retry, a stop) came between; null when none waits. */
function pendingRequest(projectDir, cardId) {
  const events = readCardEvents(projectDir, cardId);
  const at = events.findLastIndex((e) => e.testRequest);
  return at >= 0 && !events.slice(at + 1).some(decides(cardId)) ? events[at].testRequest : null;
}

/** HU-6029: the tests the coder's pending request names (what it changed and what it asked for): the tester may delete them without --retire. */
export function requestedFiles(projectDir, cardId) {
  const request = pendingRequest(projectDir, cardId);
  return request ? [...new Set([...request.files.map((f) => f.file), ...request.asked.map((a) => a.file)])] : [];
}

/** The coder's test request for the tester, as findings, or null: the one that waits for a tester to decide it. */
export function requestNote(projectDir, cardId) {
  const request = pendingRequest(projectDir, cardId);
  return request ? section(request) : null;
}
