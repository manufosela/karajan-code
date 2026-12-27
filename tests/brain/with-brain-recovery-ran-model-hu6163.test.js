// HU-6163: withBrainRecovery reports the model each attempt actually passed on (modelUsed), not a dead or foreign pin.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { withBrainRecovery } from "../../src/brain/with-brain-recovery.js";

const noSleep = () => Promise.resolve();
const PIN = "claude-sonnet-5-5";
const REPORTED_MODEL = "gemini-3-pro";

let karajanHome;

function makeFailingPrimary() {
  const at = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  return {
    provider: "claude",
    runTask: vi.fn(async () => ({ ok: false, exitCode: 1, error: `monthly usage limit, resets at ${at}` })),
  };
}

function makeBackup(provider, model, response = { ok: true, output: "done" }) {
  const agent = { provider, model, runTask: vi.fn(async () => response) };
  return { agent, fallback: { agent, provider, model, maxWaitHours: 2 } };
}

beforeEach(() => {
  karajanHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-ran-model-")));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

describe("withBrainRecovery — ranModel (HU-6163)", () => {
  it("1. backup agy pinned to an already-dead model reports provider agy and ranModel null", async () => {
    recordDeadModel({ provider: "agy", model: PIN, reason: "retired" });
    const { fallback } = makeBackup("agy", PIN);
    const r = await withBrainRecovery({ agent: makeFailingPrimary(), taskArgs: {}, role: "coder", sleepFn: noSleep, fallback });
    expect(r.ok).toBe(true);
    expect(r.provider).toBe("agy");
    expect(r.ranModel).toBeNull();
  });

  it("2. backup agy pinned to an incompatible family (haiku) reports ranModel null", async () => {
    const { fallback } = makeBackup("agy", "haiku");
    const r = await withBrainRecovery({ agent: makeFailingPrimary(), taskArgs: {}, role: "coder", sleepFn: noSleep, fallback });
    expect(r.ok).toBe(true);
    expect(r.provider).toBe("agy");
    expect(r.ranModel).toBeNull();
  });

  it("3. backup agy with an alive pin reports ranModel as that pin", async () => {
    const { fallback } = makeBackup("agy", PIN);
    const r = await withBrainRecovery({ agent: makeFailingPrimary(), taskArgs: {}, role: "coder", sleepFn: noSleep, fallback });
    expect(r.ok).toBe(true);
    expect(r.provider).toBe("agy");
    expect(r.ranModel).toBe(PIN);
  });

  it("4. backup whose pin is recorded dead while it runs still keeps the pin as ranModel", async () => {
    const backup = {
      provider: "agy",
      model: PIN,
      runTask: vi.fn(async () => {
        recordDeadModel({ provider: "agy", model: PIN, reason: "retired mid-run" });
        return { ok: true, output: "done" };
      }),
    };
    const r = await withBrainRecovery({
      agent: makeFailingPrimary(),
      taskArgs: {},
      role: "coder",
      sleepFn: noSleep,
      fallback: { agent: backup, provider: "agy", model: PIN, maxWaitHours: 2 },
    });
    expect(r.ok).toBe(true);
    expect(r.provider).toBe("agy");
    expect(r.ranModel).toBe(PIN);
  });

  it("5. dropped pin with an agent that reports result.model returns the reported model", async () => {
    const agent = {
      provider: "agy",
      model: "haiku",
      runTask: vi.fn(async () => ({ ok: true, output: "done", model: REPORTED_MODEL })),
    };
    const r = await withBrainRecovery({ agent, taskArgs: {}, role: "coder", sleepFn: noSleep });
    expect(r.ok).toBe(true);
    expect(r.provider).toBe("agy");
    expect(r.ranModel).toBe(REPORTED_MODEL);
  });
});
