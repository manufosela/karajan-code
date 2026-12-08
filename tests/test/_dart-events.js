// HU-5607: the JSON reporter's events, as real Dart 3.5.3 and Flutter 3.24.3 runs write them (fields abridged).
export const suite = (id, path) => ({ suite: { id, platform: "vm", path }, type: "suite" });
export const start = (id, name, suiteID = 0) => ({ test: { id, name, suiteID, groupIDs: [] }, type: "testStart" });
export const errorOf = (testID, error, isFailure) => ({ testID, error, stackTrace: "...", isFailure, type: "error" });
export const printOf = (testID, message) => ({ testID, messageType: "print", message, type: "print" });
export const done = (testID, result, over = {}) => ({ testID, result, skipped: false, hidden: false, type: "testDone", ...over });
export const lines = (...events) => `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;
export const loaded = (path, id = 0) => [suite(id, path), start(100 + id, `loading ${path}`, id), done(100 + id, "success", { hidden: true })];
export const expectFailure = (id, suiteID = 0) => [start(id, "assertion", suiteID), errorOf(id, "Expected: <2>\n  Actual: <1>\n", true), done(id, "failure")];
