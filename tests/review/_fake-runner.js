// HU-5084: diffTestsGate asks the runner which files it includes before running them.
// This fake answers both commands.
import { vi } from "vitest";

export const isListing = ([tool, action]) => (tool === "vitest" && action === "list") || (tool === "jest" && action === "--listTests");

const listedFiles = (args) => args.slice(args[0] === "vitest" ? 3 : 2);

const includesAll = (args) => ({ exitCode: 0, stdout: listedFiles(args).join("\n"), stderr: "" });

/** A run() whose listing includes every file asked for; `result` answers the test run. */
export function fakeRunner(result = { exitCode: 0, stdout: "passed", stderr: "" }, listing = includesAll) {
  return vi.fn(async (command, args, options) => {
    if (isListing(args)) return listing(args, options);
    return typeof result === "function" ? result(command, args, options) : result;
  });
}

/** The calls that ran tests, without the listings. */
export const testRuns = (run) => run.mock.calls.filter(([, args]) => !isListing(args));
