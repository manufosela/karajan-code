// HU-5720: removeCardNotebook removes one card's notebook and says why when it cannot.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeCardNotebook } from "../../src/notebook/close-notebook.js";

let repo;
const dir = () => join(repo, ".karajan", "notebooks");
const plant = (name, text = "x\n") => { mkdirSync(dir(), { recursive: true }); writeFileSync(join(dir(), name), text); };

beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-close-nb-"))); });
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("removeCardNotebook", () => {
  it("removes the card's notebook, leaves the others and frees its lock", () => {
    plant("HU-1.md");
    plant("HU-2.md");
    expect(removeCardNotebook(repo, "HU-1")).toBeNull();
    expect(readdirSync(dir())).toEqual(["HU-2.md"]);
  });

  it("is silent and creates nothing when there is no notebooks directory", () => {
    expect(removeCardNotebook(repo, "HU-1")).toBeNull();
    expect(existsSync(join(repo, ".karajan"))).toBe(false);
  });

  it("keeps the notebook and says why when the card lock is held", () => {
    plant("HU-1.md");
    plant("HU-1.lock", "4242\n");
    expect(removeCardNotebook(repo, "HU-1")).toMatch(/not removed.*lock/);
    expect(readdirSync(dir()).sort()).toEqual(["HU-1.lock", "HU-1.md"]);
  });

  it("ignores an id that is not a plain name", () => {
    plant("HU-1.md");
    expect(removeCardNotebook(repo, "../HU-1")).toBeNull();
    expect(readdirSync(dir())).toEqual(["HU-1.md"]);
  });
});
