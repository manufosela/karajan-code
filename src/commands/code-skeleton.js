// HU-6134: kj code --card <id> --skeleton. The tester's tests use code the card has not written yet, so they do not build
// and kj cannot see them fail. The coder writes only the declarations they use, with zero-value bodies; kj runs the tests
// again and, only when every one builds and fails on its assertions, records the red as verified and those files with
// their hashes. Anything else records nothing and puts the tree back as the coder found it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";
import { writeContract } from "../test/contract.js";
import { putBackRefused, stateOf } from "../test/refused-run.js";
import { headCommit, treeChanges } from "../usage/tree-lines.js";
import { runRecordedTests } from "./test-author.js";

/** The coder's task for the skeleton step, naming the tester's files it must never touch. */
export function skeletonTask(contract) {
  const listed = contract.files.map((f) => `- ${f.path}`).join("\n");
  return [
    "## Skeleton step",
    "Write ONLY the skeleton the tester's tests need to build: the declarations (types, functions, methods, constants, modules) those tests use, nothing else.",
    "Every body returns its zero value (0, \"\", false, nil/null, an empty collection): no logic, no behaviour, so the tests build and still fail on their assertions.",
    `Never touch the tester's files:\n${listed}`,
  ].join("\n");
}

/** The tree just before the coder writes the skeleton, put back when the skeleton does not verify the red. */
export function skeletonBaseline(projectDir) {
  const base = headCommit(projectDir);
  return { base, ...stateOf(projectDir, base) };
}

const sha256Of = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// The files the coder wrote outside the tester's contract: the tree held only the tester's files before (the step's gate).
function skeletonFiles(projectDir, contract) {
  const tests = new Set(contract.files.map((f) => f.path));
  return treeChanges(projectDir, "HEAD")
    .filter((c) => c.status !== "D" && !tests.has(c.path) && fs.lstatSync(join(projectDir, c.path)).isFile())
    .map((c) => ({ path: c.path, sha256: sha256Of(join(projectDir, c.path)) }));
}

/**
 * Runs the tester's files again over the skeleton. Verified: the contract records the red and the skeleton files.
 * Else nothing is recorded, the tree goes back as `found` had it, and the result names why.
 */
export async function verifySkeleton({ projectDir, cardId, contract, found, logger, runTests = runRecordedTests }) {
  const red = await runTests({ projectDir, paths: contract.files.map((f) => f.path), logger });
  if (red?.status !== "verified") {
    putBackRefused({ projectDir, found, cardId, logger, who: "the coder" });
    const why = red?.error ?? `the tester's tests stay ${red?.status ?? "unverified"}: each one must build and fail on its assertions`;
    return { ok: false, error: `The skeleton did not verify the red, nothing recorded: ${why}. Run kj code --card ${cardId} --skeleton again, or kj test --card ${cardId} --retry` };
  }
  const skeleton = skeletonFiles(projectDir, contract);
  const { unbuilt: _built, ...recorded } = contract;
  writeContract(projectDir, cardId, { ...recorded, red: "verified", skeleton });
  logger.info(`The red of ${cardId} is verified over the skeleton: ${skeleton.map((f) => f.path).join(", ") || "no file"}. Next: kj code --card ${cardId} --brief`);
  return { ok: true, skeleton };
}
