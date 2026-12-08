// HU-5607: the reader of the JSON reporter's events, one object per line (`dart test` and `flutter test`). Pure, no dependency.
function parsed(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null; // a tool's own output may sit among the events
  }
}
const newTest = (path, name) => ({ path, name, hidden: false, result: undefined, skipped: false, errors: [], prints: [] });
const APPLY = {
  suite: ({ suite }, { suites }) => suites.set(suite.id, suite.path),
  testStart: ({ test }, { suites, tests }) => tests.set(test.id, newTest(suites.get(test.suiteID), test.name)),
  error: ({ testID, error, isFailure }, { tests }) => tests.get(testID)?.errors.push({ message: String(error), isFailure: isFailure === true }),
  print: ({ testID, message }, { tests }) => tests.get(testID)?.prints.push(String(message)),
  testDone: ({ testID, result, skipped, hidden }, { tests }) => Object.assign(tests.get(testID) ?? {}, { result, skipped, hidden }),
};
/** The report's tests as { path (its suite's), name, hidden, result, skipped, errors ({ message, isFailure }), prints }. */
export function readDartTests(report) {
  const state = { suites: new Map(), tests: new Map() };
  for (const event of report.split("\n").map(parsed)) {
    if (event && Object.hasOwn(APPLY, event.type)) APPLY[event.type](event, state);
  }
  return [...state.tests.values()];
}
