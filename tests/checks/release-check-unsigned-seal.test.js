// HU-6308 — kj release check judges an unsigned critical seal against the last version tag.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReleaseCheck } from "../../src/checks/release-check.js";
import { renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { canonicalPayload } from "../../src/harden/phone-sign.js";
import { SECURITY_LEVEL_FILE, signedFilesOf } from "../../src/harden/security-level.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { liftSealedSupervisorViolations } from "../../src/policy/supervisor-verify.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/policy/supervisor-verify.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, liftSealedSupervisorViolations: vi.fn(real.liftSealedSupervisorViolations) };
});

const HOOK = ".karajan/hooks/pre-commit";
const POLICY = ".karajan/policy.yml";
const WF_VERDICTS = ".github/workflows/kj-verdicts.yml";
const WF_RELEASE = ".github/workflows/release.yml";
const SIGNERS = ".karajan/supervisor-signers.json";
const GEN = { profile: "standard", cmds: {}, baseBranch: "main", globalHooksDir: "$HOME/.git-hooks" };
const PKG_VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

const wfVerdicts = (v) => `name: kj\non: pull_request_target\njobs:\n  v:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx -y karajan-code@${v} review --check\n`;
const wfRelease = (v) => `name: release\non: push\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx -y @karajan-family/code@${v} release check\n`;
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

let dir;
let phone;
let savedGitEnv;
const GIT_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];

const git = (...args) =>
  execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });

const put = (rel, text) => {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
};

const commitFiles = (msg, files) => {
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  git("add", ...Object.keys(files));
  git("commit", "-qm", msg);
};

const makePhone = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKey,
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
  };
};

const signFiles = (files, kjVersion = PKG_VERSION) => {
  const challenge = { cid: "c1", nonce: "n1", project: "demo", v: 2, kjVersion, issuedMs: 1, expiresMs: 2 };
  const signature = sign(null, Buffer.from(canonicalPayload({ ...challenge, files })), phone.privateKey).toString("base64");
  return { ...challenge, signer: phone.publicKey, signature };
};

const buildProvenance = ({ files, kjVersion = PKG_VERSION, signed = false }) =>
  JSON.stringify({ kj_version: kjVersion, generation: GEN, files, ...(signed ? { signature: signFiles(files, kjVersion) } : {}) });

const seedRepo = ({ tag = "v1.0.0" } = {}) => {
  const secRec = { level: "critical", since: "2026-10-10T00:00:00.000Z" };
  const signedSec = { ...secRec, signature: signFiles(signedFilesOf(secRec)) };
  const baseHook = "#!/bin/sh\n# old\n";
  const basePolicy = "version: 1\n";
  const baseWfVerdicts = wfVerdicts("5.29.0");
  const baseWfRelease = wfRelease("5.29.0");
  const baseProvFiles = [
    { file: HOOK, sha256: sha(baseHook) },
    { file: POLICY, sha256: sha(basePolicy) },
    { file: WF_VERDICTS, sha256: sha(baseWfVerdicts) },
    { file: WF_RELEASE, sha256: sha(baseWfRelease) },
  ];
  commitFiles("chore(kj): setup", {
    "package.json": JSON.stringify({ name: "demo", version: "1.1.0", private: true }),
    "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-29\n\n- release\n",
    [SIGNERS]: JSON.stringify({ signers: [{ publicKey: phone.publicKey }] }),
    [SECURITY_LEVEL_FILE]: `${JSON.stringify(signedSec, null, 2)}\n`,
    [HOOK]: baseHook,
    [POLICY]: basePolicy,
    [WF_VERDICTS]: baseWfVerdicts,
    [WF_RELEASE]: baseWfRelease,
    [PROVENANCE_FILE]: buildProvenance({ files: baseProvFiles, signed: true }),
  });
  if (tag) git("tag", tag);
};

const commitSeal = ({
  hookText = renderCanonicalHook("pre-commit", GEN),
  policyText = "version: 1\n",
  verdictsText = wfVerdicts("5.30.0"),
  releaseText = wfRelease("5.30.0"),
  signed = false,
  signatureOverride,
  kjVersion = PKG_VERSION,
} = {}) => {
  const provFiles = [
    { file: HOOK, sha256: sha(hookText) },
    { file: POLICY, sha256: sha(policyText) },
    { file: WF_VERDICTS, sha256: sha(verdictsText) },
    { file: WF_RELEASE, sha256: sha(releaseText) },
  ];
  const provenance = signatureOverride
    ? JSON.stringify({ kj_version: kjVersion, generation: GEN, files: provFiles, signature: signatureOverride })
    : buildProvenance({ files: provFiles, kjVersion, signed });
  commitFiles("chore(harden): seal", {
    [HOOK]: hookText,
    [POLICY]: policyText,
    [WF_VERDICTS]: verdictsText,
    [WF_RELEASE]: releaseText,
    [PROVENANCE_FILE]: provenance,
  });
};

const runPolicyCheck = async () =>
  (await runReleaseCheck({ projectDir: dir, config: {} })).checks.find((c) => c.name === "policy");

beforeEach(() => {
  savedGitEnv = Object.fromEntries(GIT_KEYS.map((k) => [k, process.env[k]]));
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  dir = mkdtempSync(join(tmpdir(), "kj-rel-unsign-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  phone = makePhone();
  vi.mocked(liftSealedSupervisorViolations).mockClear();
});

afterEach(() => {
  for (const k of GIT_KEYS) {
    if (savedGitEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedGitEnv[k];
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("HU-6308 — release check judges unsigned critical seal against last version tag", () => {
  it("passes policy when unsigned critical seal since last tag only bumps workflow kj pins and renders canonical hooks", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({ signed: false });

    const c = await runPolicyCheck();
    expect(c.ok, c.detail).toBe(true);
    expect(c.detail).toMatch(/v1\.0\.0\.\.HEAD clean/);
    expect(vi.mocked(liftSealedSupervisorViolations)).toHaveBeenCalledWith(
      expect.objectContaining({ projectDir: dir, trackedOnly: true, base: "v1.0.0" }),
    );
  });

  it("stays RED with deny violation when a workflow changed beyond moving its kj pin up since the tag", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({
      signed: false,
      verdictsText: `${wfVerdicts("5.30.0")}      - run: echo MARKER_EXTRA_STEP\n`,
    });

    const c = await runPolicyCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("defaults.governance.write");
    expect(c.detail).toContain(WF_VERDICTS);
  });

  it("stays RED with deny violation when a governance file changed since the tag", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({
      signed: false,
      policyText: "version: 1\n# MARKER_GOV_CHANGED\n",
    });

    const c = await runPolicyCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("defaults.governance.write");
    expect(c.detail).toContain(POLICY);
  });

  it("stays RED for the hook when a hook was edited by hand since the tag", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({
      signed: false,
      hookText: `${renderCanonicalHook("pre-commit", GEN)}# MARKER_HAND_HOOK\n`,
    });

    const c = await runPolicyCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("defaults.supervisor.write");
    expect(c.detail).toContain(HOOK);
  });

  it("stays RED for the workflow when its kj pin was lowered since the tag", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({
      signed: false,
      verdictsText: wfVerdicts("5.20.0"),
    });

    const c = await runPolicyCheck();
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("defaults.governance.write");
    expect(c.detail).toContain(WF_VERDICTS);
  });

  it("behaves as today with no base passed when there is no previous version tag", async () => {
    seedRepo({ tag: null });
    const clean = await runPolicyCheck();
    const firstCall = vi.mocked(liftSealedSupervisorViolations).mock.calls.at(-1)?.[0];
    expect(clean.ok, clean.detail).toBe(true);
    expect(clean.detail).toMatch(/whole history \(no previous tag\) clean/);
    expect(firstCall?.base ?? null).toBeNull();

    vi.mocked(liftSealedSupervisorViolations).mockClear();
    commitSeal({ signed: false });
    const afterSeal = await runPolicyCheck();
    const secondCall = vi.mocked(liftSealedSupervisorViolations).mock.calls.at(-1)?.[0];
    expect(afterSeal.ok).toBe(false);
    expect(afterSeal.detail).toContain(WF_VERDICTS);
    expect(secondCall?.base ?? null).toBeNull();
  });

  it("judges a signed seal since the last tag as today (passes governance changes, fails forged signature)", async () => {
    seedRepo({ tag: "v1.0.0" });
    commitSeal({
      signed: true,
      policyText: "version: 1\n# MARKER_SIGNED_POLICY\n",
      verdictsText: `${wfVerdicts("5.30.0")}      - run: echo MARKER_SIGNED_STEP\n`,
    });

    const green = await runPolicyCheck();
    expect(green.ok, green.detail).toBe(true);
    expect(green.detail).toMatch(/v1\.0\.0\.\.HEAD clean/);

    commitSeal({
      signatureOverride: { ...signFiles([]), signature: "AAAA" },
    });
    const forged = await runPolicyCheck();
    expect(forged.ok).toBe(false);
    expect(forged.detail).toContain(HOOK);
  });
});
