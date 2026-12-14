// HU-5705: kj test and kj code read a card's notebook only from the project's own .karajan/notebooks: through a linked or non-directory ancestor, no contract and nothing read or written.
import fs, { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { notebookContractSection } from "../../src/test/notebook-contract.js";

const SIGNED = ["## Contract", "- MARKER_OTHER_LANE_UC", "## Signatures", "- coder: claude", "- reviewer: codex", "- solomon: agy"].join("\n");
let repo, otherLane;
const plant = (root, rel) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), SIGNED); };
const contractOf = (logger = createNoopLoggerWithContext()) => ({ logger, section: notebookContractSection({ projectDir: repo, card: { huId: "HU-7", tier: "standard" }, logger }) });
const refusal = (ancestor) => expect.stringContaining(`${join(repo, ancestor)} is a link or a file, not a directory inside the project`);
beforeEach(() => { [repo, otherLane] = ["kj-nb-boundary-", "kj-nb-other-lane-"].map((prefix) => mkdtempSync(join(tmpdir(), prefix))); });
afterEach(() => { vi.restoreAllMocks(); for (const dir of [repo, otherLane]) rmSync(dir, { recursive: true, force: true }); });

it("the control: a signed notebook in the project's own .karajan/notebooks gives the contract", () => {
  plant(repo, ".karajan/notebooks/HU-7.md");
  expect(contractOf().section).toContain("MARKER_OTHER_LANE_UC");
});
it.each([[".karajan", "notebooks/HU-7.md"], [".karajan/notebooks", "HU-7.md"]])("%s linked to another lane holding a signed notebook: no contract, kj says why, no hint (its marker would go through the link), nothing read or written there", (ancestor, inOtherLane) => {
  plant(otherLane, inOtherLane);
  mkdirSync(join(repo, ancestor, ".."), { recursive: true });
  symlinkSync(otherLane, join(repo, ancestor));
  const [before, read] = [readdirSync(otherLane, { recursive: true }), vi.spyOn(fs, "readFileSync")];
  const { section, logger } = contractOf();
  expect([section, read.mock.calls, logger.info.mock.calls, readdirSync(otherLane, { recursive: true })]).toEqual([null, [], [], before]);
  expect(logger.warn).toHaveBeenCalledWith(refusal(ancestor));
});
it(".karajan a file: no contract, kj says why and gives no hint", () => {
  writeFileSync(join(repo, ".karajan"), "");
  const { section, logger } = contractOf();
  expect([section, logger.info.mock.calls]).toEqual([null, []]);
  expect(logger.warn).toHaveBeenCalledWith(refusal(".karajan"));
});
