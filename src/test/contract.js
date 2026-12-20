// HU-5339: the tester's recorded tests (kj test --card) are the coder's contract. Reads it and says which files drifted.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
/** A contract path kj can trust: a non-empty relative path that stays inside the project. */
export const insideProject = (path) => typeof path === "string" && path !== "" && !isAbsolute(path) && !normalize(path).startsWith("..");

/** The card's contract as kj test wrote it; null when there is none. A contract kj cannot read throws. */
export function readContract(projectDir, cardId) {
  if (!/^[\w-]+$/.test(cardId ?? "")) return null;
  const file = contractFile(projectDir, cardId);
  if (!fs.existsSync(file)) return null;
  const contract = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(contract?.files)) throw new Error(`the test contract of ${cardId} has no files list: run kj test --card ${cardId} again`);
  return contract;
}

/** The contract's paths that are missing, outside the project or no longer hold their recorded hash. */
export function contractDrift(projectDir, contract) {
  return contract.files.filter(({ path, sha256 }) => {
    if (!insideProject(path)) return true;
    const file = join(projectDir, path);
    if (!fs.existsSync(file)) return true;
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== sha256;
  }).map((f) => String(f.path));
}

/** The coder prompt's section naming the tests it must make pass and never touch. */
export function contractSection(contract) {
  const provider = contract.ranBy ?? contract.tester?.provider ?? "unknown";
  const listed = contract.files.map((f) => `- ${f.path}`).join("\n");
  return `## Tester's tests\nThe tester (${provider}) wrote these tests; they are the contract: make them pass; never edit, move or delete them.\n${listed}`;
}
