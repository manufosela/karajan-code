import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { deriveCardState } from "../../src/hu/card-flow.js";
import { contractDrift } from "../../src/test/contract.js";

let dir;
const OLD = "tests/old.test.js";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-retired-contract-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("treats a retired test deletion as the tester's work, not code", () => {
  const contract = { red: "verified", files: [], retired: [OLD] };
  expect(deriveCardState({ contract, changedFiles: [OLD] })).toBe("red_checked");
});

it("reports a retired file recreated after recording as contract drift", () => {
  const contract = { files: [], retired: [OLD] };
  expect(contractDrift(dir, contract)).toEqual([]);
  fs.mkdirSync(path.join(dir, "tests")); fs.writeFileSync(path.join(dir, OLD), "MARKER_RECREATED");
  expect(contractDrift(dir, contract)).toEqual([OLD]);
});
