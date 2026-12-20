// HU-5911: kj harden branch protection requires PR branches to be up to date with base by default, with harden.strict_status_checks opt-out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { DEFAULTS } from "../../src/config/defaults.js";
import { safeParseConfig } from "../../src/config/schema.js";
import { adviseBranchProtection, protectionAdvice } from "../../src/harden/branch-protection.js";

const ROOT = new URL("../../", import.meta.url);
const REPO = { owner: "acme", repo: "app", branch: "main" };
const NO_CLASSIC = { exitCode: 1, stdout: "", stderr: "gh: Branch not protected (HTTP 404)" };
const rulesOf = (rules) => ({ exitCode: 0, stdout: JSON.stringify(rules) });
const byPath = ({ classic, rules }) => async (_cmd, args) => (args?.[1]?.includes("/rules/branches/") ? rules : classic);
const classicBody = (statusChecks, extra = {}) => ({
  exitCode: 0,
  stdout: JSON.stringify({
    required_pull_request_reviews: { required_approving_review_count: 1 },
    restrictions: { users: [], teams: [] },
    enforce_admins: { enabled: true },
    required_status_checks: statusChecks,
    ...extra,
  }),
});
const rulesetWith = (contexts, strictPolicy) => rulesOf([
  { type: "pull_request" },
  {
    type: "required_status_checks",
    parameters: {
      ...(strictPolicy === undefined ? {} : { strict_required_status_checks_policy: strictPolicy }),
      required_status_checks: contexts.map((context) => ({ context })),
    },
  },
]);

function hardenDocWindow(relPath) {
  const lines = fs.readFileSync(new URL(relPath, ROOT), "utf8").split(/\r?\n/);
  const idx = lines.findIndex((line) => /\bstrict_status_checks\b/.test(line));
  return idx === -1 ? "" : lines.slice(Math.max(0, idx - 15), idx + 16).join("\n");
}

describe("protectionAdvice — strict status checks by default (HU-5911)", () => {
  it("sets required_status_checks strict=true in the PUT command for an unprotected base", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesOf([]) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice.status).toBe("unprotected");
    expect(advice.command).toMatch(/gh api -X PUT repos\/acme\/app\/branches\/main\/protection/);
    expect(advice.command).toMatch(/required_status_checks\[strict\]=true/);
    expect(advice.command).not.toMatch(/required_status_checks\[strict\]=false/);
  });

  it("gives the additive PATCH command when classic protection requires the kj checks with strict=false", async () => {
    const run = byPath({ classic: classicBody({ strict: false, contexts: ["policy-check"] }), rules: rulesOf([]) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice.status).not.toBe("ok");
    expect(advice.status).not.toBe("unprotected");
    expect(advice.command).toMatch(/gh api -X PATCH repos\/acme\/app\/branches\/main\/protection\/required_status_checks\b/);
    expect(advice.command).toMatch(/-F\s+['"]?strict=true['"]?/);
    expect(advice.command).not.toMatch(/-X PUT/);
    expect(advice.command).not.toMatch(/required_pull_request_reviews|restrictions/);
    expect(advice.settings).toBeUndefined();
  });

  it("gives the additive PATCH command when classic protection omits strict and encodes a slash branch", async () => {
    const run = byPath({ classic: classicBody({ contexts: ["policy-check"] }), rules: rulesOf([]) });
    const advice = await protectionAdvice({ owner: "acme", repo: "app", branch: "release/1.0", checks: ["policy-check"], run });
    expect(advice.status).not.toBe("ok");
    expect(advice.command).toMatch(/gh api -X PATCH repos\/acme\/app\/branches\/release%2F1\.0\/protection\/required_status_checks\b/);
    expect(advice.command).toMatch(/-F\s+['"]?strict=true['"]?/);
    expect(advice.command).not.toMatch(/-X PUT/);
  });

  it("returns ok when classic protection requires the kj checks with strict=true and admins bound", async () => {
    const run = byPath({ classic: classicBody({ strict: true, contexts: ["policy-check"] }), rules: rulesOf([]) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice).toEqual({ status: "ok" });
  });

  it("advises the rulesets settings page when a ruleset requires the checks with strict policy false", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], false) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice.status).not.toBe("ok");
    expect(advice.settings).toBe("https://github.com/acme/app/settings/rules");
    expect(advice.command).toBeUndefined();
  });

  it("advises the rulesets settings page when a ruleset omits strict_required_status_checks_policy", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], undefined) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice.status).not.toBe("ok");
    expect(advice.settings).toBe("https://github.com/acme/app/settings/rules");
    expect(advice.command).toBeUndefined();
  });

  it("returns ok via ruleset when the ruleset requires the checks with strict policy true", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], true) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], run });
    expect(advice).toEqual({ status: "ok", via: "ruleset" });
    expect(advice.command).toBeUndefined();
    expect(advice.settings).toBeUndefined();
  });
});

describe("protectionAdvice — opt-out with strict: false (HU-5911)", () => {
  it("carries strict=false in the PUT command for an unprotected base", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesOf([]) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], strict: false, run });
    expect(advice.status).toBe("unprotected");
    expect(advice.command).toMatch(/gh api -X PUT repos\/acme\/app\/branches\/main\/protection/);
    expect(advice.command).toMatch(/required_status_checks\[strict\]=false/);
    expect(advice.command).not.toMatch(/required_status_checks\[strict\]=true/);
  });

  it("treats classic protection without strict as ok, with no PATCH command", async () => {
    const run = byPath({ classic: classicBody({ strict: false, contexts: ["policy-check"] }), rules: rulesOf([]) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], strict: false, run });
    expect(advice).toEqual({ status: "ok" });
    expect(advice.command).toBeUndefined();
    expect(advice.settings).toBeUndefined();
  });

  it("treats a ruleset without strict policy as ok, with no settings page and no command", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], false) });
    const advice = await protectionAdvice({ ...REPO, checks: ["policy-check"], strict: false, run });
    expect(advice).toEqual({ status: "ok", via: "ruleset" });
    expect(advice.command).toBeUndefined();
    expect(advice.settings).toBeUndefined();
  });
});

describe("adviseBranchProtection — harden.strict_status_checks config (HU-5911)", () => {
  let tmp, home, dir;
  const withRemote = (ghRun, calls = []) => async (cmd, args) => {
    calls.push([cmd, ...(args ?? [])].join(" "));
    if (cmd === "git") return { exitCode: 0, stdout: "git@github.com:acme/app.git\n" };
    return ghRun(cmd, args);
  };
  const writeProjectCfg = (yaml) => {
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "kj.config.yml"), yaml);
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-strict-prot-"));
    home = path.join(tmp, "home");
    dir = path.join(tmp, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\n");
    fs.writeFileSync(path.join(dir, ".github", "workflows", "kj-policy.yml"), "name: Policy\non:\n  pull_request:\njobs:\n  policy-check:\n    runs-on: ubuntu-latest\n");
    vi.stubEnv("KARAJAN_HOME", home);
    vi.stubEnv("KJ_HOME", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("defaults to strict=true when unset: warns with strict=true PUT, PATCH for classic, and settings/rules for ruleset", async () => {
    const putOut = [];
    const putCalls = [];
    const putAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => putOut.push(l), info: (l) => putOut.push(l) },
      run: withRemote(byPath({ classic: NO_CLASSIC, rules: rulesOf([]) }), putCalls),
      identity: () => {},
    });
    expect(putAdvice.status).toBe("unprotected");
    expect(putOut.join("\n")).toMatch(/required_status_checks\[strict\]=true/);
    expect(putOut.join("\n")).not.toContain("undefined");
    expect(putCalls.some((c) => c.includes("-X PUT"))).toBe(false);

    const patchOut = [];
    const patchCalls = [];
    const patchAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => patchOut.push(l), info: (l) => patchOut.push(l) },
      run: withRemote(byPath({ classic: classicBody({ strict: false, contexts: ["policy-check"] }), rules: rulesOf([]) }), patchCalls),
      identity: () => {},
    });
    expect(patchAdvice.status).not.toBe("ok");
    expect(patchOut.join("\n")).toMatch(/gh api -X PATCH repos\/acme\/app\/branches\/main\/protection\/required_status_checks\b/);
    expect(patchOut.join("\n")).toMatch(/-F\s+['"]?strict=true['"]?/);
    expect(patchOut.join("\n")).not.toContain("undefined");
    expect(patchCalls.some((c) => c.includes("-X PATCH"))).toBe(false);

    const rulesOut = [];
    const rulesAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => rulesOut.push(l), info: (l) => rulesOut.push(l) },
      run: withRemote(byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], false) })),
      identity: () => {},
    });
    expect(rulesAdvice.status).not.toBe("ok");
    expect(rulesOut.join("\n")).toContain("https://github.com/acme/app/settings/rules");
    expect(rulesOut.join("\n")).not.toMatch(/-X (PUT|PATCH)/);
    expect(rulesOut.join("\n")).not.toContain("undefined");
  });

  it("with harden.strict_status_checks false in project config, PUT carries strict=false and non-strict classic or ruleset is ok", async () => {
    writeProjectCfg("harden:\n  strict_status_checks: false\n");

    const putOut = [];
    const putAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => putOut.push(l), info: (l) => putOut.push(l) },
      run: withRemote(byPath({ classic: NO_CLASSIC, rules: rulesOf([]) })),
      identity: () => {},
    });
    expect(putAdvice.status).toBe("unprotected");
    expect(putOut.join("\n")).toMatch(/required_status_checks\[strict\]=false/);
    expect(putOut.join("\n")).not.toMatch(/required_status_checks\[strict\]=true/);

    const classicWarns = [];
    const classicAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => classicWarns.push(l), info: () => {} },
      run: withRemote(byPath({ classic: classicBody({ strict: false, contexts: ["policy-check"] }), rules: rulesOf([]) })),
      identity: () => {},
    });
    expect(classicAdvice).toEqual({ status: "ok" });
    expect(classicWarns).toEqual([]);

    const rulesWarns = [];
    const rulesAdvice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => rulesWarns.push(l), info: () => {} },
      run: withRemote(byPath({ classic: NO_CLASSIC, rules: rulesetWith(["policy-check"], false) })),
      identity: () => {},
    });
    expect(rulesAdvice).toEqual({ status: "ok", via: "ruleset" });
    expect(rulesWarns).toEqual([]);
  });

  it("with harden.strict_status_checks false in global config, opt-out applies when project config does not override it", async () => {
    fs.writeFileSync(path.join(home, "kj.config.yml"), "harden:\n  strict_status_checks: false\n");
    const warns = [];
    const advice = await adviseBranchProtection({
      projectDir: dir,
      branch: "main",
      logger: { warn: (l) => warns.push(l), info: () => {} },
      run: withRemote(byPath({ classic: classicBody({ strict: false, contexts: ["policy-check"] }), rules: rulesOf([]) })),
      identity: () => {},
    });
    expect(advice).toEqual({ status: "ok" });
    expect(warns).toEqual([]);
  });

  it("DEFAULTS.harden.strict_status_checks is true and loadConfig resolves true when unset or false when opted out", async () => {
    expect(DEFAULTS.harden.strict_status_checks).toBe(true);
    const defaultLoaded = await loadConfig(dir);
    expect(defaultLoaded.config.harden.strict_status_checks).toBe(true);

    writeProjectCfg("harden:\n  strict_status_checks: false\n");
    const optOutLoaded = await loadConfig(dir);
    expect(optOutLoaded.config.harden.strict_status_checks).toBe(false);
  });

  it("loadConfig rejects non-boolean harden.strict_status_checks", async () => {
    writeProjectCfg("harden:\n  strict_status_checks: \"no\"\n");
    await expect(loadConfig(dir)).rejects.toThrow(/harden\.strict_status_checks/);
  });
});

describe("harden.strict_status_checks schema and docs (HU-5911)", () => {
  it("validates harden.strict_status_checks as an optional boolean in the config schema", () => {
    expect(safeParseConfig({ harden: { strict_status_checks: true } }).success).toBe(true);
    expect(safeParseConfig({ harden: { strict_status_checks: false } }).success).toBe(true);
    expect(safeParseConfig({ harden: { personal: false, strict_status_checks: true } }).success).toBe(true);

    const strRes = safeParseConfig({ harden: { strict_status_checks: "false" } });
    expect(strRes.success).toBe(false);
    expect(strRes.issues[0].path).toBe("harden.strict_status_checks");

    const numRes = safeParseConfig({ harden: { strict_status_checks: 1 } });
    expect(numRes.success).toBe(false);
    expect(numRes.issues[0].path).toBe("harden.strict_status_checks");
  });

  it.each([
    "apps/landing/docs/src/content/docs/reference/configuration.mdx",
    "apps/landing/docs/src/content/docs/es/reference/configuration.mdx",
  ])("documents harden.strict_status_checks next to harden.personal in %s", (docPath) => {
    const snippet = hardenDocWindow(docPath);
    expect(snippet).toMatch(/\bstrict_status_checks\b/);
    expect(snippet).toMatch(/\bpersonal\b/);
    expect(snippet).toMatch(/\btrue\b/);
  });
});
