// HU-5911: the strict PATCH joins the other additive commands, and checks only a ruleset requires get its page.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adviseBranchProtection, protectionAdvice } from "../../src/harden/branch-protection.js";

const REPO = { owner: "acme", repo: "app", branch: "main" };
const BASE = "gh api -X POST repos/acme/app/branches/main/protection";
const STRICT = "gh api -X PATCH repos/acme/app/branches/main/protection/required_status_checks -F strict=true";
const RULES_PAGE = { status: "ruleset-not-strict", settings: "https://github.com/acme/app/settings/rules" };
const NO_CLASSIC = { exitCode: 1, stdout: "", stderr: "gh: Branch not protected (HTTP 404)" };
const looseRule = (...contexts) => ({ type: "required_status_checks", parameters: { required_status_checks: contexts.map((context) => ({ context })) } });
const byPath = ({ classic, rules = [] }) => async (_cmd, args) => {
  if (args[1].includes("/rules/branches/")) return { exitCode: 0, stdout: JSON.stringify(rules) };
  return classic === NO_CLASSIC ? NO_CLASSIC : { exitCode: 0, stdout: JSON.stringify(classic) };
};

describe("protectionAdvice joins the strict PATCH (HU-5911)", () => {
  it("missing checks, admins exempt and no strict: the three commands, in order", async () => {
    const run = byPath({ classic: { required_status_checks: { contexts: [] }, enforce_admins: { enabled: false } } });
    const a = await protectionAdvice({ ...REPO, checks: ["quality"], run });
    expect(a).toEqual({ status: "missing", missing: ["quality"], command: `${BASE}/required_status_checks/contexts -f 'contexts[]=quality' && ${BASE}/enforce_admins && ${STRICT}` });
  });

  it("admins exempt and no strict: both commands", async () => {
    const run = byPath({ classic: { required_status_checks: { contexts: ["quality"] }, enforce_admins: { enabled: false } } });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toEqual({ status: "admins-exempt", command: `${BASE}/enforce_admins && ${STRICT}` });
  });

  it("the opt-out never adds the strict PATCH", async () => {
    const run = byPath({ classic: { required_status_checks: { contexts: ["quality"] }, enforce_admins: { enabled: false } } });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], strict: false, run })).toEqual({ status: "admins-exempt", command: `${BASE}/enforce_admins` });
  });

  it("classic protection without status checks, a ruleset requiring them without strict: the rulesets page", async () => {
    const run = byPath({ classic: { enforce_admins: { enabled: true } }, rules: [looseRule("quality")] });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toEqual(RULES_PAGE);
  });

  it("a strict ruleset gives strict to a classic protection without it", async () => {
    const rules = [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: "ci" }] } }];
    const run = byPath({ classic: { required_status_checks: { contexts: ["quality"] }, enforce_admins: { enabled: true } }, rules });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toEqual({ status: "ok" });
  });
});

describe("protectionAdvice never hides the strict fix behind another one (HU-5911)", () => {
  it("admins exempt, no classic status checks, a ruleset with the checks but no strict: the command and the rulesets page", async () => {
    const run = byPath({ classic: { enforce_admins: { enabled: false } }, rules: [looseRule("quality")] });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toEqual({ status: "admins-exempt", command: `${BASE}/enforce_admins`, also: RULES_PAGE });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], strict: false, run })).toEqual({ status: "admins-exempt", command: `${BASE}/enforce_admins` });
  });

  it("a check missing, no classic status checks, a ruleset without strict: the additive command and the rulesets page", async () => {
    const run = byPath({ classic: { enforce_admins: { enabled: true } }, rules: [looseRule("ci")] });
    expect(await protectionAdvice({ ...REPO, checks: ["ci", "quality"], run })).toEqual({ status: "missing", missing: ["quality"], command: `${BASE}/required_status_checks/contexts -f 'contexts[]=quality'`, also: RULES_PAGE });
  });

  it("a ruleset lacking a check and strict: both fixes, in its page", async () => {
    const run = byPath({ classic: NO_CLASSIC, rules: [looseRule("ci")] });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toEqual({ status: "ruleset-missing", missing: ["quality"], settings: RULES_PAGE.settings, also: RULES_PAGE });
  });

  it("protection without status checks: the page where strict is turned on with them", async () => {
    const run = byPath({ classic: { enforce_admins: { enabled: true } } });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], run })).toMatchObject({ status: "no-checks", strict: true });
    expect(await protectionAdvice({ ...REPO, checks: ["quality"], strict: false, run })).not.toHaveProperty("strict");
  });
});

describe("adviseBranchProtection shows every fix it returns (HU-5911)", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-strict-join-"));
    fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github", "workflows", "kj-quality.yml"), "on: pull_request\njobs:\n  quality:\n    runs-on: ubuntu-latest\n");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warnings = async (gh) => {
    const out = [];
    const run = async (cmd, args) => (cmd === "git" ? { exitCode: 0, stdout: "git@github.com:acme/app.git\n" } : gh(cmd, args));
    await adviseBranchProtection({ projectDir: dir, branch: "main", logger: { warn: (l) => out.push(l) }, run, identity: () => {}, load: async () => ({ config: { harden: { strict_status_checks: true } } }) });
    return out.join("\n");
  };

  it("the admins command, then the rulesets page where strict is turned on", async () => {
    const out = await warnings(byPath({ classic: { enforce_admins: { enabled: false } }, rules: [looseRule("quality")] }));
    expect(out).toMatch(/admins can merge without them.*\n\s+gh api -X POST repos\/acme\/app\/branches\/main\/protection\/enforce_admins\n.*up to date with main.*\n\s+https:\/\/github\.com\/acme\/app\/settings\/rules$/);
  });

  it("protection without status checks: the warning names the up-to-date setting too", async () => {
    expect(await warnings(byPath({ classic: { enforce_admins: { enabled: true } } }))).toMatch(/"Require status checks" with "Require branches to be up to date before merging" and adds quality in:/);
  });
});
