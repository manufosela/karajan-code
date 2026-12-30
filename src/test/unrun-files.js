// HU-6250: a test file its runner did not run (not collected, outside its paths, no test in it) proves nothing either way:
// it is named with its reason and left out of the round's verdict, which the files that ran give. One that ran and broke is not this.

/** A file's verdict when the runner did not run it, with why; the mark is the round's alone (classifyRound), the run's verdict stays as it was. */
export const unrunVerdict = (reason, verdict = "unverified") => ({ verdict, reason, unrun: true });

/** The verdict without the mark of a file the runner did not run. */
export const withoutMark = ({ unrun, ...verdict }) => (unrun === true ? verdict : { ...verdict, ...(unrun && { unrun }) });

/** Each unrun file with its reason, as the run names them. */
export const unrunSummary = (unrun) => unrun.map(({ file, reason }) => `${file} (${reason})`).join("; ");

/** What kj says of the files the runner did not run: beside the ones it did, or every one of them. */
export const unrunNote = (unrun, noneRan = false) => (noneRan
  ? `No test ran: the runner did not run any of the tester's files: ${unrunSummary(unrun)}.`
  : `The runner did not run these test files, so they prove nothing yet: ${unrunSummary(unrun)}.`);

/** A run none of whose files ran is never a red nor a green. */
const neverPassed = (judged, unrun) => (["red", "green"].includes(judged.verdict) ? { verdict: "unverified", reason: `no test ran: ${unrunSummary(unrun)}` } : judged);

/**
 * The run judged by `judge` (judgeRun's contract) over the files the runner ran; `unrun` lists the others with their reason.
 * No file ran: the run's verdict as it was (never a red), with `noneRan` and `unrun`. `lead` keeps the run's first file for the
 * runners that read the run from it (dotnet's test project).
 */
export function withoutUnrun(judge, run) {
  if (!run.files?.length) return withoutMark(judge(run));
  const lead = run.files[0];
  const unrun = run.files.map((file) => ({ file, ...judge({ ...run, files: [file], lead }) }))
    .filter((v) => v.unrun).map(({ file, reason }) => ({ file, reason }));
  if (unrun.length === run.files.length) return { ...neverPassed(withoutMark(judge(run)), unrun), unrun, noneRan: true };
  const judged = judge({ ...run, files: run.files.filter((file) => !unrun.some((u) => u.file === file)), lead });
  if (!unrun.length) return withoutMark(judged);
  // the files that ran give the round's verdict and its reason; their green too when it may be kept (proveGreen), as kj test then tells it
  // file by file, where a file that never ran is never green. One that may not be kept leaves the run's verdict as it was.
  if (judged.verdict !== "green" || run.proveGreen) return { ...judged, unrun };
  return { ...withoutMark(judge(run)), unrun };
}
