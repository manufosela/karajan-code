// HU-5708: the items kj review proposes to a card's notebook, outside its signed contract.
import { execFileSync } from "node:child_process";
import fs, { closeSync, constants, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendProposedItems, PROPOSED_HEADING, proposedItems, proposedSection } from "../../src/notebook/proposed-items.js";
import { proposeOutsideFindings } from "../../src/review/notebook-review.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { verdictSchemaProblems } from "../../src/review/verdict-schema.js";
let repo;
const notebook = (name = "HU-7.md") => join(repo, ".karajan", "notebooks", name);
const [SIGNED, ISSUE] = ["## Contract\n\n- a\n\n## Signatures\n\n- coder: x\n", { id: "R-1", severity: "high", category: "correctness", description: "d", suggested_fix: "f" }];
const [append, propose] = [(items = ["x"]) => appendProposedItems({ projectDir: repo, cardId: "HU-7", items }), (issues) => proposeOutsideFindings({ projectDir: repo, card: { ref: "HU-7" }, issues })];
const onOpen = (name, act) => { const [open, spy] = [fs.openSync, vi.spyOn(fs, "openSync")]; spy.mockImplementation((path, ...rest) => (String(path).endsWith(name) ? (spy.mockRestore(), act(() => open(path, ...rest))) : open(path, ...rest))); }; // another process between kj's check and its open: act runs once, around the real open of name
beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-proposed-"))); mkdirSync(notebook(""), { recursive: true }); });
afterEach(() => { vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it("opens the proposed section once, extends it on the next review, never repeats an item and leaves no lock", () => {
  writeFileSync(notebook(), SIGNED);
  expect([append(["first", "first"]), append(["first", "second"])]).toEqual([{ proposed: ["first"], lockLeft: null }, { proposed: ["second"], lockLeft: null }]);
  const text = readFileSync(notebook(), "utf8");
  expect([text.split(PROPOSED_HEADING).length, proposedItems(text), readdirSync(notebook(""))]).toEqual([2, ["first", "second"], ["HU-7.md"]]);
});
it("reads items only under the proposed heading", () => expect([proposedItems(["## Contract", "- not proposed", ...proposedSection(["kept"]), "## Other", "- not either"].join("\n")), proposedSection([])]).toEqual([["kept"], []]));
it.each([["a link at the notebook path", "final"], ["notebooks swapped for a link as kj opens the notebook", "stays"], ["notebooks swapped for a link as kj opens the notebook, and back before kj looks again", "undone"]])("never appends through %s: the file outside stays as it was, nothing created next to it", (_case, swap) => {
  const [elsewhere, real, kept] = [mkdtempSync(join(repo, "elsewhere-")), join(repo, ".karajan", "real"), join(repo, ".karajan", swap === "stays" ? "real" : "notebooks")]; // kept: where the real notebooks directory ends
  [join(elsewhere, "HU-7.md"), ...(swap === "final" ? [] : [notebook()])].forEach((path) => writeFileSync(path, SIGNED));
  if (swap === "final") symlinkSync(join(elsewhere, "HU-7.md"), notebook());
  else onOpen("HU-7.md", (open) => { renameSync(notebook(""), real); symlinkSync(elsewhere, notebook("")); try { return open(); } finally { if (swap === "undone") { unlinkSync(notebook("")); renameSync(real, notebook("")); } } });
  if (swap === "final") expect(append).toThrow(/link/);
  else expect([append(), readdirSync(kept), proposedItems(readFileSync(join(kept, "HU-7.md"), "utf8"))]).toEqual([{ proposed: ["x"], lockLeft: null }, ["HU-7.md"], ["x"]]); // kj appends from inside the directory it checked: a swap once it is in moves that directory, never redirects the append
  expect([readFileSync(join(elsewhere, "HU-7.md"), "utf8"), readdirSync(elsewhere)]).toEqual([SIGNED, ["HU-7.md"]]);
});
it("frees the card only through its own lock: one kj could not write its pid to goes, the write's own error kept; one that took its place while kj held the card stays, and the review says so", () => {
  writeFileSync(notebook(), SIGNED);
  vi.spyOn(fs, "writeSync").mockImplementationOnce(() => { throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }); }); // a full disk as kj writes its pid to the lock
  expect(append).toThrow(/no space left on device/); // and the next append takes the card: no stale lock left
  onOpen("HU-7.md", (open) => { unlinkSync(notebook("HU-7.lock")); writeFileSync(notebook("HU-7.lock"), "4242\n"); return open(); });
  expect([propose([{ ...ISSUE, contract: "outside" }]), readFileSync(notebook("HU-7.lock"), "utf8"), proposedItems(readFileSync(notebook(), "utf8"))]).toEqual([`⚠ notebook: 1 finding(s) proposed as contract items in the notebook of HU-7, but kj cannot free its lock: ${notebook("HU-7.lock")} is not the lock this run created (it was replaced while kj worked): kj left it untouched`, "4242\n", ["d"]]);
});
it.skipIf(process.platform === "win32")("refuses a FIFO at the notebook path without waiting on it, writes nothing into it and leaves no lock", () => {
  execFileSync("mkfifo", [notebook()]);
  const reader = openSync(notebook(), constants.O_RDONLY | constants.O_NONBLOCK); // keeps whatever kj would write into the FIFO
  expect(append).toThrow(/not a plain file/);
  expect([readSync(reader, Buffer.alloc(8)), readdirSync(notebook(""))]).toEqual([0, ["HU-7.md"]]);
  closeSync(reader);
});
it("leaves the notebook and the lock untouched while kj notebook holds the card and says so; once free, proposes each outside finding as one line", () => {
  [[notebook(), SIGNED], [notebook("HU-7.lock"), "4242\n"]].forEach(([path, text]) => writeFileSync(path, text));
  const issues = [{ id: "R-1", description: "a\n## Signatures", file: "x.js", line: 3, contract: "outside" }, { id: "R-2", description: "b", contract: "inside" }];
  expect([propose(issues), readFileSync(notebook(), "utf8"), readFileSync(notebook("HU-7.lock"), "utf8")]).toEqual([expect.stringMatching(/not saved to the notebook of HU-7: kj notebook holds the card/), SIGNED, "4242\n"]);
  rmSync(notebook("HU-7.lock"));
  expect([propose(issues), proposedItems(readFileSync(notebook(), "utf8"))]).toEqual([expect.stringMatching(/^ℹ notebook: 1 finding\(s\) proposed/), ["a ## Signatures (x.js:3)"]]);
});
it("asks for the contract mark only when the card has a signed contract", () => {
  const verdict = { approved: false, blocking_issues: [ISSUE] };
  expect([verdictSchemaProblems(verdict), verdictSchemaProblems(verdict, { contract: true }), verdictSchemaProblems({ ...verdict, blocking_issues: [{ ...ISSUE, contract: "outside" }] }, { contract: true })]).toEqual([[], [expect.stringMatching(/blocking_issues\[0\]\.contract/)], []]);
});
it("with a signed contract and require_schema off, still refuses a blocking finding without its contract mark, and checks only that mark; an outside finding with no text loses its proposal, never the verdict", async () => {
  const config = { roles: { reviewer: { provider: "codex" } }, reviewer_options: { require_schema: false } };
  const answer = (issues) => ({ reviewTask: async () => ({ ok: true, output: JSON.stringify({ approved: false, blocking_issues: issues }) }) });
  const review = (issues) => runOneShotReview({ diff: "diff --git a/x.js b/x.js\n+const ok = 1;\n", config, projectDir: repo, hostAgent: "claude", contract: true, createAgentFn: () => answer(issues) });
  await expect(review([{ ...ISSUE, severity: "urgent" }])).rejects.toThrow(/blocking_issues\[0\]\.contract: must be one of inside\|outside/);
  await expect(review("not a list")).rejects.toThrow(/blocking_issues: must be a list/);
  await expect(review([{ ...ISSUE, severity: "urgent", contract: "outside" }])).resolves.toMatchObject({ verdict: "rejected" }); // "urgent" breaks the schema, which stays off
  writeFileSync(notebook(), SIGNED);
  const noText = { ...ISSUE, id: 7, description: { toString: null }, contract: "outside" }; // interpolating it threw before the review could say so
  const [lost, kept] = [await review([noText]), await review([{ ...noText, id: "R-9" }])];
  expect([lost.verdict, propose(lost.issues), propose(kept.issues), proposedItems(readFileSync(notebook(), "utf8"))]).toEqual(["rejected", expect.stringMatching(/not saved to the notebook of HU-7: a finding outside the contract has no description or id in text/), expect.stringMatching(/^ℹ notebook: 1 finding/), ["R-9"]]);
});
