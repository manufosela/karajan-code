import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { getRetiredModelsChecks } from "../../src/checks/retired-models.js";
import { runChecks } from "../../src/checks/runner.js";

let root, project, file;
const old = "gpt-5.6-terra", next = "gpt-6.1-terra", unknown = "MARKER_retired_model";
const base = `# above\nroles:\n  reviewer:\n    provider: codex\n    model: ${old} # beside\n\n# below\n`;
const read = () => fs.readFileSync(file, "utf8");
const run = (options) => runChecks(getRetiredModelsChecks({ projectDir: project }), { config: {} }, options);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6298-check-"));
  const home = path.join(root, "home"), codex = path.join(root, "codex"); project = path.join(root, "project");
  for (const dir of [home, codex, path.join(project, ".karajan")]) fs.mkdirSync(dir, { recursive: true });
  file = path.join(home, "kj.config.yml");
  vi.stubEnv("HOME", root); vi.stubEnv("KJ_HOME", home); vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("CODEX_HOME", codex);
  fs.writeFileSync(path.join(codex, "config.toml"), `[notice.model_migrations]\n"${old}" = "${next}"\n`);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("offers the specific replacement and reports FIXED when accepted", async () => {
  fs.writeFileSync(file, base); const onConfirm = vi.fn().mockResolvedValue(true);
  const report = await run({ mode: "fix", onConfirm });
  expect(onConfirm).toHaveBeenCalledOnce();
  for (const part of [file, "roles.reviewer.model", old, next]) expect(onConfirm.mock.calls[0][0]).toContain(part);
  expect(read()).toBe(base.replace(old, next));
  expect(report.checks[0].status).toBe("FIXED");
});

it("keeps bytes and warns when declined", async () => {
  fs.writeFileSync(file, base); const onConfirm = vi.fn().mockResolvedValue(false);
  const report = await run({ mode: "fix", onConfirm });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(read()).toBe(base);
  expect(report.checks[0].status).toBe("WARN");
});

it("does not offer or modify anything in check-only mode", async () => {
  fs.writeFileSync(file, base); const onConfirm = vi.fn().mockResolvedValue(true);
  await run({ mode: "check-only", onConfirm });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(read()).toBe(base);
});

it("does not offer a pin without a known replacement", async () => {
  const before = base.replace(old, unknown); fs.writeFileSync(file, before);
  recordDeadModel({ provider: "codex", model: unknown }); const onConfirm = vi.fn().mockResolvedValue(true);
  const report = await run({ mode: "fix", onConfirm });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(read()).toBe(before);
  expect(report.checks[0].status).toBe("WARN");
});

it("repairs a known replacement while continuing to warn about an unknown one", async () => {
  const before = `${base}  coder:\n    provider: codex\n    model: ${unknown}\n`; fs.writeFileSync(file, before);
  recordDeadModel({ provider: "codex", model: unknown }); const onConfirm = vi.fn().mockResolvedValue(true);
  const report = await run({ mode: "fix", onConfirm });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(read()).toBe(before.replace(old, next));
  expect(report.checks[0].status).toBe("WARN");
  expect(report.checks[0].detail).toContain(unknown);
});

it("repairs the safe pin and warns when another pin has a referenced anchor", async () => {
  const before = `roles:\n  reviewer:\n    provider: codex\n    model: ${old}\n  coder:\n    provider: codex\n    model: &pinned ${old}\nother: *pinned\n`;
  fs.writeFileSync(file, before); const onConfirm = vi.fn().mockResolvedValue(true);
  const report = await run({ mode: "fix", onConfirm });
  expect(read()).toBe(before.replace(old, next));
  expect(report.checks[0].status).toBe("WARN");
  expect(report.checks[0].detail).toContain("roles.coder.model");
});

it("still does not offer unrelated prompt checks that warn", async () => {
  const onConfirm = vi.fn().mockResolvedValue(true), remediate = vi.fn();
  const report = await runChecks([{ name: "MARKER_other", strategy: "prompt", detect: async () => ({ ok: false, severity: "warn" }), remediate }], { config: {} }, { mode: "fix", onConfirm });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(remediate).not.toHaveBeenCalled();
  expect(report.checks[0].status).toBe("WARN");
});
