// HU-6134: the skeleton step is legal only from a tests_written card whose tester contract has an
// unverified red; from any other state (or from a verified red) it is refused with the usual next step.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { cardState, CARD_STATES, CARD_STEPS, TRANSITIONS, checkTransition, nextStep } from "../../src/hu/card-flow.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { intactSkeleton } from "../../src/test/contract.js";

const CARD_ID = "HU-6134";
const BRANCH = "feat/HU-6134-skeleton-step";
const TEST_PATH = "tests/feature.test.js";
const CODE_PATH = "src/feature.js";
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_V1', () => { expect(false).toBe(true); });\n";
const TEST_V2 = "import { expect, it } from 'vitest';\nit('MARKER_V2', () => { expect(false).toBe(true); });\n";
const CODE_V1 = "export const MARKER_IMPL = 1;\n";

const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("the skeleton step in the card's table (HU-6134 AC1)", () => {
  it("is a known step, legal from tests_written", () => {
    expect(CARD_STEPS).toContain("skeleton");
    expect(TRANSITIONS.tests_written.legal).toContain("skeleton");
    expect(checkTransition("tests_written", "skeleton")).toMatchObject({ legal: true, state: "tests_written", step: "skeleton" });
  });

  it.each(CARD_STATES.filter((state) => state !== "tests_written"))(
    "is refused from %s with the usual next step",
    (state) => {
      const result = checkTransition(state, "skeleton");
      expect(result.legal).toBe(false);
      expect(result.state).toBe(state);
      expect(result.step).toBe("skeleton");
      expect(result.next).toBe(nextStep(state));
      expect(result.reason).toContain(nextStep(state) ? `the next step is ${nextStep(state)}` : "no step is left");
    },
  );
});

describe("the skeleton step at the gate (HU-6134 AC1)", () => {
  let repo;
  const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const writeContract = (red, body = TEST_V1) => {
    put(TEST_PATH, body);
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
      card: CARD_ID,
      tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
      ranBy: "agy",
      files: [{ path: TEST_PATH, sha256: sha(body) }],
      red,
      at: "2026-12-26T00:00:00.000Z",
    }));
  };
  const gate = (step = "skeleton") => assertStep({ projectDir: repo, cardId: CARD_ID, step, base: "main" });

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-skeleton-step-")));
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    put("src/base.js", "export const MARKER_BASE = 0;\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("is legal from tests_written with an unverified red", async () => {
    writeContract("unverified");
    const result = await gate();
    expect(result.legal).toBe(true);
    expect(result.state).toBe("tests_written");
    expect(result.step).toBe("skeleton");
  });

  it("is refused from a new card, naming kj test", async () => {
    const result = await gate();
    expect(result.legal).toBe(false);
    expect(result.state).toBe("new");
    expect(result.reason).toContain(`kj test --card ${CARD_ID}`);
  });

  it("is refused from red_checked, naming kj code", async () => {
    writeContract("verified");
    const result = await gate();
    expect(result.legal).toBe(false);
    expect(result.state).toBe("red_checked");
    expect(result.reason).toContain(`kj code --card ${CARD_ID}`);
  });

  it("is refused from code_written, naming kj review", async () => {
    writeContract("verified");
    put(CODE_PATH, CODE_V1);
    const result = await gate();
    expect(result.legal).toBe(false);
    expect(result.state).toBe("code_written");
    expect(result.reason).toContain("kj review --staged");
  });

  it("is refused from tests_written whose red is already verified (drifted tests), naming the retry", async () => {
    writeContract("verified");
    put(TEST_PATH, TEST_V2); // drifted: the state stays tests_written, but the red is verified
    const result = await gate();
    expect(result.legal).toBe(false);
    expect(result.state).toBe("tests_written");
    expect(result.reason).toContain(`kj test --card ${CARD_ID}`);
  });
});

// HU-6134 review finding: intactSkeleton hashed any existing path without checking it was a regular file, so a
// recorded skeleton path replaced by a directory made readFileSync throw EISDIR (breaking cardState) and a symlink
// could make the hash check read outside the project. A directory or a link is a changed skeleton entry: it counts
// as code, and the card's state is read without throwing.
describe("a recorded skeleton path that is no longer a regular file (HU-6134 review finding)", () => {
  const SKELETON_PATH = "src/skeleton.js";
  const SKELETON_BODY = "export const MARKER_SKELETON = null;\n";
  let repo, bytesDir;
  const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const recordedContract = () => ({
    files: [{ path: TEST_PATH, sha256: sha(TEST_V1) }],
    red: "verified",
    skeleton: [{ path: SKELETON_PATH, sha256: sha(SKELETON_BODY) }],
  });
  const writeContract = () => {
    put(TEST_PATH, TEST_V1);
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
      card: CARD_ID,
      tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
      ranBy: "agy",
      ...recordedContract(),
      at: "2026-12-26T00:00:00.000Z",
    }));
  };
  const replaceSkeletonWithDirectory = () => {
    rmSync(join(repo, SKELETON_PATH), { recursive: true, force: true });
    mkdirSync(join(repo, SKELETON_PATH));
  };
  const replaceSkeletonWithSymlinkToRecordedBytes = () => {
    writeFileSync(join(bytesDir, "recorded-bytes.js"), SKELETON_BODY);
    rmSync(join(repo, SKELETON_PATH), { recursive: true, force: true });
    symlinkSync(join(bytesDir, "recorded-bytes.js"), join(repo, SKELETON_PATH));
  };
  const replaceSkeletonDirWithSymlinkToRecordedBytes = () => {
    writeFileSync(join(bytesDir, "skeleton.js"), SKELETON_BODY);
    rmSync(join(repo, SKELETON_PATH, ".."), { recursive: true, force: true });
    symlinkSync(bytesDir, join(repo, SKELETON_PATH, ".."));
  };

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-skeleton-intact-")));
    bytesDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-skeleton-bytes-")));
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    put("src/base.js", "export const MARKER_BASE = 0;\n");
    put(SKELETON_PATH, SKELETON_BODY);
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(bytesDir, { recursive: true, force: true });
  });

  it("cardState does not throw and counts a skeleton path replaced by a directory as code", async () => {
    writeContract();
    replaceSkeletonWithDirectory();
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("code_written");
  });

  it("cardState counts a skeleton path replaced by a symbolic link as code, even pointing at the recorded bytes", async () => {
    writeContract();
    replaceSkeletonWithSymlinkToRecordedBytes();
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("code_written");
  });

  // HU-6134 retry: the regular-file check only rejected a link at the last path component, so a skeleton under a
  // symlinked parent directory (src -> a directory outside the project holding the recorded bytes) still hashed an
  // external file. The resolved file must lie inside the resolved project: the skeleton is never intact, and the
  // card reads as code.
  it("intactSkeleton does not list a skeleton reached through a symlinked directory outside the project, and cardState counts it as code", async () => {
    writeContract();
    replaceSkeletonDirWithSymlinkToRecordedBytes();
    expect(intactSkeleton(repo, recordedContract())).not.toContain(SKELETON_PATH);
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("code_written");
  });

  it("intactSkeleton keeps a recorded skeleton file that still holds its hash", () => {
    expect(intactSkeleton(repo, recordedContract())).toContain(SKELETON_PATH);
  });

  it("intactSkeleton treats a skeleton path replaced by a symbolic link as changed, even pointing at the recorded bytes", () => {
    replaceSkeletonWithSymlinkToRecordedBytes();
    expect(intactSkeleton(repo, recordedContract())).not.toContain(SKELETON_PATH);
  });
});