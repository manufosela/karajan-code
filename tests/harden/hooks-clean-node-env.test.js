import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { hookBody } from "../../src/harden/hook-templates.js";
import { renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { SYSTEM_PATH } from "./_fake-kj.js";

const variables = ["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV"];
let repo, bin, env;
const git = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", ...args], { cwd: repo, stdio: "pipe" });
const install = (hook) => {
  const target = path.join(repo, ".karajan", "hooks", hook);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, renderCanonicalHook(hook, {}), { mode: 0o755 });
  return target;
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-clean-env-hook-"));
  git("init", "-q", "--template=");
  fs.mkdirSync(path.join(repo, ".git", "hooks"), { recursive: true });
  git("config", "user.name", "T");
  git("config", "user.email", "t@t");
  bin = path.join(repo, "bin");
  fs.mkdirSync(bin);
  env = { ...process.env, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", PATH: `${bin}:${SYSTEM_PATH}` };
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("hook environment", () => {
  it.each(["pre-commit", "commit-msg", "pre-push", "post-merge"])("%s clears variables before invoking kj or a chained repo hook", (hook) => {
    const seen = path.join(repo, "seen");
    const record = `printf '%s\\n' "\${NODE_OPTIONS-unset}|\${NODE_PATH-unset}|\${LD_PRELOAD-unset}|\${DYLD_INSERT_LIBRARIES-unset}|\${BASH_ENV-unset}|\${ENV-unset}" >> '${seen}'`;
    fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n${record}\n[ "$1" = gates ] && echo conventional\nexit 0\n`, { mode: 0o755 });
    fs.mkdirSync(path.join(repo, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".karajan", "review-gate"), "on\n");
    git("add", ".karajan/review-gate");
    git("commit", "-q", "-m", "chore: gate");
    fs.writeFileSync(path.join(repo, ".git", "hooks", hook), `#!/bin/sh\n${record}\nexit 0\n`, { mode: 0o755 });
    const script = install(hook);
    const message = path.join(repo, "message");
    fs.writeFileSync(message, "fix: example\n");
    const dirty = Object.fromEntries(variables.map((v) => [v, "MARKER_VALUE"]));
    const result = spawnSync("sh", [script, message], { cwd: repo, env: { ...env, ...dirty }, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(fs.readFileSync(seen, "utf8").trim().split("\n").every((line) => line === "unset|unset|unset|unset|unset|unset")).toBe(true);
  });

  it("refuses a real commit when a Node preload would otherwise bypass the review", () => {
    fs.mkdirSync(path.join(repo, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".karajan", "review-gate"), "on\n");
    git("add", ".karajan/review-gate");
    git("commit", "-q", "-m", "chore: gate");
    install("pre-commit");
    git("config", "core.hooksPath", ".karajan/hooks");
    fs.writeFileSync(path.join(bin, "kj"), `#!${process.execPath}\nconsole.error('MARKER_REVIEW_REFUSED'); process.exit(1);\n`, { mode: 0o755 });
    const preload = path.join(repo, "preload.cjs");
    fs.writeFileSync(preload, "process.exit(0);\n");
    fs.writeFileSync(path.join(repo, "change"), "change\n");
    git("add", "change");
    const result = spawnSync("git", ["commit", "-m", "fix: change"], { cwd: repo, env: { ...env, NODE_OPTIONS: `--require ${preload}` }, encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("MARKER_REVIEW_REFUSED");
  });

  it.each([
    ["pre-commit", "02416dabf9b38478e30f68e230f6958b855f8b8dceffb9d52dab1c83b27a1662"],
    ["commit-msg", "6cbc1665075cb9cba0f97ad5637bd472122b71e96fc0d95bad983aad2d8f6eea"],
    ["pre-push", "2dd4b320cc400e7e4900a4769d40cf286d3cc15493c7046ad22d7778b1d44df9"],
    ["post-merge", "505929256173f50ec6c73c32a95ddb29afb936889978b859371f4cc6de013f4d"],
  ])("keeps the pre-5.61.0 %s body byte-identical", (hook, digest) => {
    expect(createHash("sha256").update(hookBody(hook, {}, { predates: "5.61.0" })).digest("hex")).toBe(digest);
  });
});
