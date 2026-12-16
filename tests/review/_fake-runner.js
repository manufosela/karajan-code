// HU-5084: diffTestsGate asks the runner which files it includes before running them.
// This fake answers both commands.
// HU-5803: asked for a JSON report, a green fake run writes it with a passing test per file.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, vi } from "vitest";

export const isListing = ([tool, action]) => (tool === "vitest" && action === "list") || (tool === "jest" && action === "--listTests");

const listedFiles = (args) => args.slice(args[0] === "vitest" ? 3 : 2);

const includesAll = (args) => ({ exitCode: 0, stdout: listedFiles(args).join("\n"), stderr: "" });

function writeReport(args, cwd) {
  const flag = args.find((arg) => arg.startsWith("--outputFile.json="));
  if (!flag) return;
  const testResults = args.slice(2).filter((arg) => !arg.startsWith("-"))
    .map((file) => ({ name: resolve(cwd, file), status: "passed", assertionResults: [{ status: "passed" }] }));
  writeFileSync(flag.slice(flag.indexOf("=") + 1), JSON.stringify({ testResults }));
}

/** A run() whose listing includes every file asked for; `result` answers the test run. */
export function fakeRunner(result = { exitCode: 0, stdout: "passed", stderr: "" }, listing = includesAll) {
  return vi.fn(async (command, args, options) => {
    if (isListing(args)) return listing(args, options);
    const answer = typeof result === "function" ? await result(command, args, options) : result;
    if (answer.exitCode === 0) writeReport(args, options.cwd);
    return answer;
  });
}

/** The exact args of a vitest test run of these files (HU-5803: with its JSON report). */
export const vitestArgs = (...files) =>
  ["vitest", "run", "--reporter=default", "--reporter=json", expect.stringMatching(/^--outputFile\.json=.+report\.json$/), ...files];

/** The calls that ran tests, without the listings. */
export const testRuns = (run) => run.mock.calls.filter(([, args]) => !isListing(args));
