import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { retiredModelPins } from "../../src/models/retired-pins.js";
import { replacePin } from "../../src/models/replace-pin.js";

let root, project, file;
const old = "gpt-5.6-terra", next = "gpt-6.1-terra";
const read = () => fs.readFileSync(file, "utf8");
const pinFor = async (key) => (await retiredModelPins(project)).pins.find((pin) => pin.key === key);
const role = (value) => `# above\nroles:\n  reviewer:\n    provider: codex\n    model: ${value} # beside\n\n    # below\n    temperature: 0\n`;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6298-"));
  const home = path.join(root, "home"), codex = path.join(root, "codex");
  project = path.join(root, "project");
  for (const dir of [home, codex, path.join(project, ".karajan")]) fs.mkdirSync(dir, { recursive: true });
  file = path.join(home, "kj.config.yml");
  vi.stubEnv("HOME", root); vi.stubEnv("KJ_HOME", home); vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("CODEX_HOME", codex);
  fs.writeFileSync(path.join(codex, "config.toml"), `[notice.model_migrations]\n"${old}" = "${next}"\n`);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it.each([old, `'${old}'`, `"${old}"`, `"codex/${old}"`])("replaces only the role value %s", async (value) => {
  const before = role(value); fs.writeFileSync(file, before);
  const pin = await pinFor("roles.reviewer.model");
  const error = await Promise.resolve().then(() => replacePin(pin)).then(() => undefined, (err) => err);
  expect(error).toBeUndefined();
  expect(read()).toBe(before.replace(old, next));
});

it.each([
  ["flow map", `# above\nroles:\n  reviewer: { provider: codex, model: ${old} } # mine\n\n# below\n`, "roles.reviewer.model"],
  ["routing", `# above\nmodel_routing:\n  by_provider:\n    codex:\n      high: '${old}' # beside\n\n# below\n`, "model_routing.by_provider.codex.high"],
  ["options", `# above\nreviewer: codex\nreviewer_options:\n  model: "${old}" # beside\n\n# below\n`, "reviewer_options.model"],
  ["fallback", `# above\nroles:\n  reviewer:\n    fallback:\n      provider: codex\n      model: ${old} # beside\n\n# below\n`, "roles.reviewer.fallback.model"],
  ["CRLF", role(old).replaceAll("\n", "\r\n"), "roles.reviewer.model"],
  ["same model elsewhere", `${role(old)}other: ${old} # untouched\n`, "roles.reviewer.model"],
])("preserves the whole file for %s", async (_label, before, key) => {
  fs.writeFileSync(file, before);
  const pin = await pinFor(key);
  const error = await Promise.resolve().then(() => replacePin(pin)).then(() => undefined, (err) => err);
  expect(error).toBeUndefined();
  expect(read()).toBe(before.replace(old, next));
});

it.each([
  ["alias", `shared: &model ${old}\nroles:\n  reviewer:\n    provider: codex\n    model: *model # beside\n`],
  ["referenced anchor", `roles:\n  reviewer:\n    provider: codex\n    model: &model ${old} # beside\nother: *model\n`],
])("refuses a %s without changing the file", async (_label, before) => {
  fs.writeFileSync(file, before);
  const pin = await pinFor("roles.reviewer.model");
  const error = await Promise.resolve().then(() => replacePin(pin)).then(() => null, (err) => err);
  expect(String(error)).toContain(file);
  expect(String(error)).toContain("roles.reviewer.model");
  expect(read()).toBe(before);
});

it("refuses a pin changed since detection", async () => {
  fs.writeFileSync(file, role(old));
  const pin = await pinFor("roles.reviewer.model");
  const edited = role("MARKER_current_model"); fs.writeFileSync(file, edited);
  const error = await Promise.resolve().then(() => replacePin(pin)).then(() => null, (err) => err);
  expect(String(error)).toContain(file);
  expect(String(error)).toContain("roles.reviewer.model");
  expect(read()).toBe(edited);
});
