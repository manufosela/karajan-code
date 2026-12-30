// HU-5032 (ADR 0069): a hook whose template is newer than the base's judges is sealed in two steps.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand } from "../../src/commands/harden.js";
import { installHooks, renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { handEditDetector } from "../../src/harden/hand-edit.js";
import { hookBody, SHEBANG, TEMPLATE_HISTORY, TEMPLATE_SINCE } from "../../src/harden/hook-templates.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { verifiedSupervisorFiles } from "../../src/policy/supervisor-verify.js";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const OLD = { test: "npm run old-suite" }; // another pre-push: what the base's kj rendered
const NEW = { test: "npm test" }; // the project's current settings
const OLDER_JUDGE = [5, 40, 0];
const PY = { lint: "ruff check .", format: "ruff format --check .", test: "pytest" };
// The pre-commit bodies tests/harden/root-steps pins for PY on main: kj 5.53.0's, 5.54.0's (5.55.0's too),
// 5.56.0's (to 5.58.0) and the current one.
const PRE_COMMIT = {
  "5.54.0": "94fecb977232c6edafcbeb9ae83abee6d98a17caad0f273d2e7858fa9ac0103b",
  "5.56.0": "7373ef449fab0d2141ff810fc3f36f89f2ea95c24377003eb1b83c26f6291fea",
  "5.59.0": "74eb39c26a04eaa0a20bbbb60761223c42b2f2c15a42ce9ad00990ac4293bdd2",
  "5.61.0": "dd95c78fa789fde0912bafb43f2e9622bf26f853df7745185662f020824c6862",
  "5.62.0": "09251cdd0865b6edba489165dfeb445f91bd5e555d2a88a84d59a1d7caa2fd9c",
  current: "5f3c9efdbf947f82c7f1268f37f85de9b42d715cef834276d81eb3e9ba93a494",
};
const V540 = {
  "{}": "4778d6f623cf2c7f26f6254053bb839b8bfb080caeaddc97f83140f28abbede6",
  [JSON.stringify(NEW)]: "6e64be6b939e7c44231bbf7e533910ea9d960a720dd04d67807d71f4b757422d",
};
let repo;
const hookPath = () => join(repo, ".karajan", "hooks", "pre-push");
const read = () => readFileSync(hookPath(), "utf8");
const prePush = (res) => res.hooks.find((h) => h.hook === "pre-push");
const managedBody = (content, hook = "pre-push") => {
  const lines = content.split("\n");
  const at = (mark) => lines.findIndex((l) => l.includes(`${mark} kj:managed:hook:${hook}`));
  return lines.slice(at(">>>") + 1, at("<<<")).join("\n");
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-since-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

// Changing a hook template means appending the release that ships it to its TEMPLATE_HISTORY, and updating
// the hash pinned here: a judge older than that release cannot render the new template.
describe("TEMPLATE_SINCE", () => {
  it("is the last release of each hook's TEMPLATE_HISTORY, oldest first", () => {
    expect(TEMPLATE_HISTORY).toEqual({ "pre-push": ["5.41.0", "5.61.0", "5.62.3"], "pre-commit": ["5.54.0", "5.56.0", "5.59.0", "5.61.0", "5.62.0"], "commit-msg": ["5.61.0"], "post-merge": ["5.61.0"] });
    expect(TEMPLATE_SINCE).toEqual({ "pre-push": "5.62.3", "pre-commit": "5.62.0", "commit-msg": "5.61.0", "post-merge": "5.61.0" });
  });

  it.each([["pre-commit", "5.62.0", "fc664f254cc4898e5efcc04dcb5c0d15735758a7e596fa26b36d25d2f6156b01"],
    ["pre-push", "5.62.3", "8a44bf848ff77b0760e754b7954be45772c0cdb87924ce74eacc0c1a62aab976"],
    ["post-merge", "5.61.0", "2d7962bff9be5d505bb3b6a5fbabe1935ff80226941c286503974f5dda9bd98e"]])("pins the %s template that exists since kj %s", (hook, since, hash) => {
    expect(TEMPLATE_SINCE[hook]).toBe(since);
    expect(sha256(renderCanonicalHook(hook, {}))).toBe(hash);
  });

  it("renders the previous pre-push byte for byte for a judge older than 5.62.3", () => {
    const previous = renderCanonicalHook("pre-push", { previousTemplate: { "pre-push": "5.62.3" } });
    expect(sha256(previous)).toBe("1ac5f96f52a7a0b8a2f0b809d21f26687411a22ca613656cd9a3b19efab94075");
    expect(renderCanonicalHook("pre-push", {})).not.toBe(previous);
  });

  it("renders kj 5.61.0's pre-commit template when the previous generation is requested", () => {
    const previous = renderCanonicalHook("pre-commit", { previousTemplate: { "pre-commit": "5.62.0" } });
    expect(sha256(previous)).toBe("76533cc9c9815149be7bcb1504acc1264f54a93967484e4a8382a650ab389c5b");
    expect(renderCanonicalHook("pre-commit", {})).not.toBe(previous);
  });

  it("renders kj 5.60.0's post-merge template when the previous generation is requested", () => {
    const previous = renderCanonicalHook("post-merge", { previousTemplate: { "post-merge": "5.61.0" } });
    expect(sha256(previous)).toBe("419b4def5af5aa82c392320d00f085ab3f0b92f2b31451671c7b204e57907d48");
    expect(renderCanonicalHook("post-merge", {})).not.toBe(previous);
  });

  // Computed with kj 5.40.0's own render (git show v5.40.0:src/harden/hook-templates.js).
  it.each([[{}], [NEW]])("with previousTemplate, renders the pre-push of kj 5.40.0 for cmds %j", (cmds) => {
    expect(sha256(renderCanonicalHook("pre-push", { cmds, previousTemplate: { "pre-push": true } }))).toBe(V540[JSON.stringify(cmds)]);
  });

  // HU-5296: the generation names the release the written template predates; a legacy `true`, the one it
  // meant when written (5.53's pre-commit); any other value, the current template.
  it.each([
    ["pre-commit", "5.54.0", "5.54.0"],
    ["pre-commit", "5.56.0", "5.56.0"],
    ["pre-commit", "5.59.0", "5.59.0"],
    ...["pre-commit", "pre-push", "commit-msg", "post-merge"].map((hook) => [hook, "5.61.0", "5.61.0"]),
    ["pre-commit", "5.62.0", "5.62.0"],
    ["pre-commit", true, "5.54.0"],
    ["pre-push", true, "5.41.0"],
    ["pre-push", "5.41.0", "5.41.0"],
    ["post-merge", "5.61.0", "5.61.0"],
    ["pre-commit", "5.55.0", null],
    ["pre-push", "5.40.0", null],
    ["commit-msg", true, null],
  ])("a %s recorded as %j renders the template that predates kj %s (null: the current one)", (hook, recorded, predates) => {
    const rendered = renderCanonicalHook(hook, { cmds: PY, baseBranch: "main", previousTemplate: { [hook]: recorded } });
    expect(managedBody(rendered, hook)).toBe(hookBody(hook, PY, { baseBranch: "main", predates }));
  });

  it("hookBody refuses a release that is not in the hook's history", () => {
    expect(() => hookBody("pre-commit", {}, { predates: "5.55.0" })).toThrow("no pre-commit template predates kj 5.55.0");
    expect(() => hookBody("commit-msg", {}, { predates: "5.41.0" })).toThrow("no commit-msg template predates kj 5.41.0");
  });
});

describe("installHooks with the base's judges on an older kj (HU-5032)", () => {
  it("writes the hook with the previous template and the current settings, which the verifier recomputes", async () => {
    await installHooks({ projectDir: repo, cmds: OLD });
    const res = await installHooks({ projectDir: repo, cmds: NEW, judgeVersion: OLDER_JUDGE });
    expect(prePush(res).action).toBe("deferred");
    expect(res.generation.previousTemplate).toEqual({ "pre-commit": "5.54.0", "pre-push": "5.41.0", "commit-msg": "5.61.0", "post-merge": "5.61.0" });
    expect(sha256(read())).toBe(V540[JSON.stringify(NEW)]);
    expect(res.generation.bodySha256["pre-push"]).toBe(sha256(managedBody(read())));
    const files = [{ file: ".karajan/hooks/pre-push", sha256: sha256(read()) }];
    writeFileSync(join(repo, PROVENANCE_FILE), JSON.stringify({ kj_version: "9.9.9", generation: res.generation, files }));
    expect(verifiedSupervisorFiles({ projectDir: repo }).files.has(".karajan/hooks/pre-push")).toBe(true);
  });

  it.each([
    ["the judges run the kj that ships it", [5, 62, 3]],
    ["the base has no judge workflows", null],
  ])("writes the new template when %s", async (_, judgeVersion) => {
    await installHooks({ projectDir: repo, cmds: OLD });
    const res = await installHooks({ projectDir: repo, judgeVersion });
    expect(prePush(res).action).toBe("updated");
    expect(read()).toBe(renderCanonicalHook("pre-push", {}));
    expect(res.generation).not.toHaveProperty("previousTemplate");
  });

  // HU-5296: each judge gets the pre-commit it renders, named by the first release of the history newer than
  // it. A 5.53 judge ignores the record; a 5.54 or 5.55 one reads only `true`, so a release renders its current.
  it.each([
    [[5, 53, 0], "5.54.0"],
    [[5, 54, 0], "5.56.0"],
    [[5, 55, 0], "5.56.0"],
    [[5, 56, 0], "5.59.0"],
    [[5, 58, 0], "5.59.0"],
    [[5, 59, 0], "5.61.0"],
    [[5, 60, 0], "5.61.0"],
    [[5, 61, 0], "5.62.0"],
    [[5, 62, 0], undefined],
  ])("with the judges on kj %j, writes the pre-commit they render and records %s", async (judgeVersion, predates) => {
    const res = await installHooks({ projectDir: repo, cmds: PY, baseBranch: "main", judgeVersion });
    expect(res.generation.previousTemplate).toEqual({
      ...(predates && { "pre-commit": predates }),
      "pre-push": predates && predates !== "5.62.0" ? "5.61.0" : "5.62.3",
      ...(predates && predates !== "5.62.0" && { "commit-msg": "5.61.0", "post-merge": "5.61.0" }),
    });
    expect(res.hooks.find((h) => h.hook === "pre-commit").action).toBe(predates ? "deferred" : "inserted");
    const written = readFileSync(join(repo, ".karajan", "hooks", "pre-commit"), "utf8");
    expect(sha256(managedBody(written, "pre-commit"))).toBe(PRE_COMMIT[predates ?? "current"]);
    expect(written).toBe(renderCanonicalHook("pre-commit", res.generation));
  });

  it("regenerates an earlier pre-push and the seal verifier accepts it", async () => {
    await installHooks({ projectDir: repo, judgeVersion: [5, 62, 0] });
    const old = read();
    const res = await installHooks({ projectDir: repo, judgeVersion: [5, 62, 3] });
    expect(prePush(res).action).toBe("updated");
    expect(read()).not.toBe(old);
    expect(read()).toBe(renderCanonicalHook("pre-push", {}));
    const files = [{ file: ".karajan/hooks/pre-push", sha256: sha256(read()) }];
    writeFileSync(join(repo, PROVENANCE_FILE), JSON.stringify({ kj_version: "5.62.3", generation: res.generation, files }));
    expect(verifiedSupervisorFiles({ projectDir: repo }).files.has(".karajan/hooks/pre-push")).toBe(true);
  });

  it("writes a hook that does not exist yet with the previous template, deferred", async () => {
    const res = await installHooks({ projectDir: repo, judgeVersion: OLDER_JUDGE });
    expect(prePush(res).action).toBe("deferred");
    expect(sha256(read())).toBe(V540["{}"]);
    expect(read()).toBe(renderCanonicalHook("pre-push", res.generation));
  });

  it("a hook edited by hand stays kept-edited, not deferred", async () => {
    const { generation } = await installHooks({ projectDir: repo, cmds: OLD });
    writeFileSync(join(repo, PROVENANCE_FILE), JSON.stringify({ kj_version: "5.41.0", generation, files: [] }));
    writeFileSync(hookPath(), read().replace("npm run old-suite", "npm run my-suite"));
    expect(prePush(await installHooks({ projectDir: repo, judgeVersion: OLDER_JUDGE })).action).toBe("kept-edited");
  });

  it("kj harden reads the judges' kj from the base and says the hook comes in two steps", async () => {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
    writeFileSync(join(repo, ".github", "workflows", "kj-verdicts.yml"), "- run: npm install karajan-code@5.40.0\n");
    git("checkout", "-q", "-b", "main");
    git("add", ".github");
    git("commit", "-q", "--no-verify", "-m", "chore: judges");
    await installHooks({ projectDir: repo, cmds: OLD });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await hardenCommand({ projectDir: repo, config: false, ci: false, guidelines: false, dryRun: true, logger });
    expect(logger.warn.mock.calls.map(([l]) => l).filter((l) => l.includes("two steps"))).toEqual([
      "⚠ the pre-commit changes in two steps because the base branch's judges run kj 5.40.0, which cannot verify the new one: merge this seal PR (it moves the judges to this kj), then run kj harden again to bring the new pre-commit.",
      "⚠ the commit-msg changes in two steps because the base branch's judges run kj 5.40.0, which cannot verify the new one: merge this seal PR (it moves the judges to this kj), then run kj harden again to bring the new commit-msg.",
      "⚠ the pre-push changes in two steps because the base branch's judges run kj 5.40.0, which cannot verify the new one: merge this seal PR (it moves the judges to this kj), then run kj harden again to bring the new pre-push.",
      "⚠ the post-merge changes in two steps because the base branch's judges run kj 5.40.0, which cannot verify the new one: merge this seal PR (it moves the judges to this kj), then run kj harden again to bring the new post-merge.",
    ]);
  });

  it("a deferred hook is not taken for a hand edit once sealed, so the next harden brings the new one", async () => {
    await installHooks({ projectDir: repo, cmds: OLD });
    const { generation } = await installHooks({ projectDir: repo, judgeVersion: OLDER_JUDGE });
    const files = [{ file: ".karajan/hooks/pre-push", sha256: sha256(read()) }];
    writeFileSync(join(repo, PROVENANCE_FILE), JSON.stringify({ kj_version: "5.41.0", generation, files }));
    expect(handEditDetector(repo, renderCanonicalHook, `${SHEBANG}\nset -e\n`)("pre-push", read())).toBe(false);
    expect(prePush(await installHooks({ projectDir: repo, judgeVersion: [5, 62, 3] })).action).toBe("updated");
  });
});
