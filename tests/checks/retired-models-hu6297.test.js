import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { getRetiredModelsChecks } from "../../src/checks/retired-models.js";
import { __test as doctor } from "../../src/commands/doctor.js";

let root, home, project, codex, file;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6297-check-")); home = path.join(root, "home"); project = path.join(root, "project"); codex = path.join(root, "codex");
  for (const dir of [home, project, codex]) fs.mkdirSync(dir, { recursive: true });
  file = path.join(home, "kj.config.yml");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", home); vi.stubEnv("CODEX_HOME", codex); vi.stubEnv("HOME", root);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
const pin = () => fs.writeFileSync(file, JSON.stringify({ roles: { reviewer: { provider: "codex", model: "gpt-5.6-terra" } } }));
const detect = () => getRetiredModelsChecks({ projectDir: project })[0].detect();
const text = (result) => JSON.stringify(result);

it("reports ok when no pins are retired", async () => {
  const checks = getRetiredModelsChecks({ projectDir: project });
  expect(checks).toHaveLength(1); expect(checks[0].name).toBe("retired-models"); expect(await checks[0].detect()).toMatchObject({ ok: true });
});
it("warns with file, key, old and replacement models", async () => {
  pin(); fs.writeFileSync(path.join(codex, "config.toml"), '[notice.model_migrations]\n"gpt-5.6-terra" = "gpt-6.1-terra"\n');
  const result = await detect();
  expect(result).toMatchObject({ ok: false, severity: "warn" });
  for (const value of [file, "roles.reviewer.model", "gpt-5.6-terra", "gpt-6.1-terra"]) expect(text(result)).toContain(value);
});
it("says when no replacement is known", async () => {
  pin(); recordDeadModel({ provider: "codex", model: "gpt-5.6-terra" });
  const result = await detect();
  expect(result).toMatchObject({ ok: false, severity: "warn" });
  expect(text(result)).toContain(file); expect(text(result)).toContain("roles.reviewer.model"); expect(text(result)).toMatch(/no (?:known )?replacement|replacement (?:is )?(?:not known|unknown)/i);
});
it("warns about an unreadable migrations file even without a pin", async () => {
  const toml = path.join(codex, "config.toml"); fs.writeFileSync(toml, "[broken\n");
  const result = await detect();
  expect(result).toMatchObject({ ok: false, severity: "warn" }); expect(text(result)).toContain(toml);
});
it("warns when pinned models cannot be checked because the kj config is invalid YAML", async () => {
  fs.writeFileSync(file, "roles: [invalid\n");
  const result = await detect();
  expect(result).toMatchObject({ ok: false, severity: "warn" });
  expect(text(result)).toMatch(/could not check (?:the )?pinned models/i);
});
it("is included in the doctor's checks", () => {
  expect(doctor.buildChecks({ projectDir: project }).map((check) => check.name)).toContain("retired-models");
});
