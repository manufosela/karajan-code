// HU-5339: the tester's recorded tests are read back and checked against their recorded hashes.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contractDrift, contractSection, readContract } from "../../src/test/contract.js";

let dir;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const writeContract = (card, body) => {
  mkdirSync(join(dir, ".karajan/harness/test-contract"), { recursive: true });
  writeFileSync(join(dir, `.karajan/harness/test-contract/${card}.json`), JSON.stringify(body));
};
const contract = () => ({ card: "HU-1", ranBy: "codex", red: "verified", files: [{ path: "tests/a.test.js", sha256: sha("a") }] });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-contract-"));
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests/a.test.js"), "a");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readContract", () => {
  it("returns the recorded contract, null without one or with a card id that cannot name a file", () => {
    expect(readContract(dir, "HU-1")).toBeNull();
    writeContract("HU-1", contract());
    expect(readContract(dir, "HU-1")).toEqual(contract());
    expect(readContract(dir, "../x")).toBeNull();
    writeContract("HU-1", { card: "HU-1" });
    expect(() => readContract(dir, "HU-1")).toThrow(/run kj test --card HU-1 again/);
  });
});

describe("contractDrift", () => {
  it("is empty while every file holds its recorded hash", () => expect(contractDrift(dir, contract())).toEqual([]));
  it.each([["changed", () => writeFileSync(join(dir, "tests/a.test.js"), "b")], ["missing", () => unlinkSync(join(dir, "tests/a.test.js"))]])("names a %s file", (_, act) => {
    act();
    expect(contractDrift(dir, contract())).toEqual(["tests/a.test.js"]);
  });
  it("names a path outside the project", () => {
    expect(contractDrift(dir, { files: [{ path: "../a.test.js", sha256: sha("a") }, { path: "/etc/hosts", sha256: "x" }] })).toEqual(["../a.test.js", "/etc/hosts"]);
  });
});

it("contractSection names the tester and every contract file", () => {
  expect(contractSection(contract())).toBe("## Tester's tests\nThe tester (codex) wrote these tests; they are the contract: make them pass; never edit, move or delete them.\nTests are the tester's: write no new test file; a behaviour they leave uncovered reaches the tester with kj test --card HU-1 --retry.\n- tests/a.test.js");
});
