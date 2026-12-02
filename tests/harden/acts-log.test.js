// HU-5262: each run of a human act leaves one line in <home>/acts.jsonl, never the code nor what was typed.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signAct } from "../../src/harden/act-sign.js";
import { ACTS_LOG_MAX_LINES, actsLogPath, logAct, logActsEnd, oneLine, readActs } from "../../src/harden/acts-log.js";
import { humanAct } from "../../src/harden/human-act.js";
import { actsCommand } from "../../src/commands/acts.js";
const HUMAN = { env: {}, tty: true, ancestry: { readProc: () => ({ ppid: 1, cmd: "bash" }) } };
let home, repo, previous;
const lines = () => readFileSync(actsLogPath(home), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

beforeEach(() => {
  [home, repo] = ["home", "repo"].map((n) => mkdtempSync(join(tmpdir(), `kj-acts-${n}-`)));
  previous = process.env.KARAJAN_HOME;
  process.env.KARAJAN_HOME = home;
});
afterEach(() => {
  if (previous === undefined) delete process.env.KARAJAN_HOME; else process.env.KARAJAN_HOME = previous;
  for (const dir of [home, repo]) rmSync(dir, { recursive: true, force: true });
});

describe("the acts log of humanAct", () => {
  it("writes the refusal to an agent session, with its layer", () => {
    expect(() => humanAct("rules-approve", { ...HUMAN, env: { CLAUDECODE: "1" }, projectDir: repo })).toThrow();
    expect(lines()[0]).toMatchObject({ act: "rules-approve", step: "refused to an agent session", outcome: "refused", projectDir: repo });
    expect(lines()[0].reason).toMatch(/acto humano/);
  });

  it("writes a confirmation that passed", () => {
    humanAct("rules-approve", { ...HUMAN, confirm: (nonce) => nonce, projectDir: repo });
    expect(lines().at(-1)).toMatchObject({ step: "confirmation typed", outcome: "ok", reason: null, kjVersion: expect.any(String) });
  });

  it("a failed confirmation says only how the typed text differs, never the code nor the text", () => {
    let code;
    expect(() => humanAct("supervisor-seal", { ...HUMAN, confirm: (nonce) => { code = nonce; return "zz\x1b[Aqq-secret"; } })).toThrow();
    expect(lines()[0]).toMatchObject({ outcome: "failed", step: "confirmation typed", reason: "typed text differs (length 14, longer than the code, held non-printable characters)" });
    expect([code, "secret"].some((leak) => readFileSync(actsLogPath(home), "utf8").includes(leak))).toBe(false);
  });

  it("an Enter alone is length 0, and the file is mode 0600", () => {
    expect(() => humanAct("supervisor-seal", { ...HUMAN, confirm: () => "" })).toThrow();
    expect(lines()[0].reason).toBe("typed text differs (length 0)");
    expect(statSync(actsLogPath(home)).mode & 0o777).toBe(0o600);
  });
});

describe("the acts log of signAct", () => {
  const files = [{ file: "a", sha256: "ab".repeat(32) }];
  const run = (request) => signAct("phone-enroll", { projectDir: repo, home, kjVersion: "9.9.9", files, logger: {}, deps: { phone: { enrolled: () => true, request } } });

  it("writes asked and signed", async () => {
    await run(async () => ({ ok: true, block: { cid: "c", signer: "P", signature: "S" } }));
    expect(lines().map((l) => l.step)).toEqual(["signature asked", "signed"]);
  });

  it("writes a timeout and a rejection apart", async () => {
    await expect(run(async () => ({ ok: false, reason: "caducado" }))).rejects.toThrow();
    await expect(run(async () => ({ ok: false, reason: "rechazada en el móvil" }))).rejects.toThrow();
    expect(lines().filter((l) => l.outcome === "failed").map((l) => l.step)).toEqual(["signature timed out", "signature rejected"]);
  });
});

describe("the file itself", () => {
  it("keeps the last 500 lines", () => {
    for (let i = 0; i < ACTS_LOG_MAX_LINES + 5; i += 1) logAct({ act: "x", step: `s${i}`, outcome: "ok", home });
    expect(lines()).toHaveLength(ACTS_LOG_MAX_LINES);
    expect(lines().at(-1).step).toBe(`s${ACTS_LOG_MAX_LINES + 4}`);
  });

  it("cuts a secret-shaped message whole, keeps one line, and cuts any quoted 6-hex code", () => {
    expect(oneLine(`token ${"ghp_" + "A1b2".repeat(9)} fail`)).toMatch(/^\(message cut/);
    expect(oneLine("plain failure\nsecond line")).toBe("plain failure");
    expect(oneLine('failed (esperaba "a1B2c3") x "abc" "abcdefg"')).toBe('failed (esperaba "(code cut)") x "abc" "abcdefg"');
  });

  it("a home that does not exist yet is created (0700) and the line is written", () => {
    const fresh = join(home, "fresh", "kj");
    logAct({ act: "x", step: "s", outcome: "ok", home: fresh });
    expect([readActs({ home: fresh }).length, statSync(fresh).mode & 0o777]).toEqual([1, 0o700]);
  });

  it("an unwritable home does not break the act", () => {
    writeFileSync(join(home, "file"), "x");
    process.env.KARAJAN_HOME = join(home, "file", "inside");
    expect(() => humanAct("rules-approve", { ...HUMAN, confirm: (nonce) => nonce })).not.toThrow();
  });

  it("the end of a run logs a non-zero exit code without a throw as failed, a clear one as done", () => {
    [2, undefined].forEach((code) => logActsEnd(["rules-approve"], code)); expect(lines().map((l) => [l.step, l.outcome, l.reason])).toEqual([["exit", "failed", "exit code 2"], ["done", "ok", null]]);
  });
});

describe("kj acts", () => {
  it("prints the last 20, readably", () => {
    for (let i = 0; i < 25; i += 1) logAct({ act: "x", step: `s${i}`, outcome: "ok", home, projectDir: repo });
    const out = [];
    expect(actsCommand({ home, log: (l) => out.push(l) })).toBe(0);
    expect([out.length, readActs({ home }).length, out[0].includes("s5")]).toEqual([20, 20, true]);
  });
});
