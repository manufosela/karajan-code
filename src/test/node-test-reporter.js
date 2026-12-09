// HU-5611: the node:test reporter `kj test` runs with. Node's junit reporter names no file per testcase; this writes one
// JSON line per passed or failed test. Loaded by the project's `node`: no imports.
const RESULTS = { "test:pass": "pass", "test:fail": "fail" };
const isAssertion = (error) => error?.failureType === "testCodeFailure" && (error.cause?.code === "ERR_ASSERTION" || error.cause?.name === "AssertionError");
const firstLine = (error) => error && String(error.cause?.message ?? error.message).split("\n")[0];

function entry(result, data) {
  const error = data.details?.error;
  return { result, file: data.file, name: data.name, nesting: data.nesting, suite: data.details?.type === "suite",
    skip: Boolean(data.skip || data.todo), failureType: error?.failureType, assertion: isAssertion(error), message: firstLine(error) };
}

export default async function* reporter(source) {
  for await (const { type, data } of source) {
    if (Object.hasOwn(RESULTS, type)) yield `${JSON.stringify(entry(RESULTS[type], data))}\n`;
  }
}
