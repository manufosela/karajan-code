// HU-5833 (review): kj next proposes the user's kj step-except only for a step whose command reads the exception, with a
// <step> placeholder when the case names none, given as --blocked-step and --blocked-why or as `blocked`; an explicit
// --base goes with it, as one shell word, so kj step-except reads the card against the branch kj next read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { nextCommand } from "../../src/commands/next.js";
import { stepExceptTurn } from "../../src/hu/next-command.js";

let repo;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const NO_PR = async () => { throw Object.assign(new Error("gh failed"), { stderr: 'no pull requests found for branch "marker-base"\n' }); };
beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-next-except-steps-"))); git("init", "-q"); git("commit", "-qm", "base", "--allow-empty"); git("branch", "-m", "marker-base"); });
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it("proposes kj step-except only for a step one reads, with <step> when the case names none, on the project's base_branch", async () => {
  const config = { projectDir: repo, base_branch: "marker-base" };
  const next = (blockedStep, blocked) => nextCommand({ config, flags: { card: "HU-7", blockedWhy: "MARKER_CASE", blockedStep }, blocked, log: () => {}, runGh: NO_PR });
  for (const step of ["commit", "solomon", ""]) await expect(next(step)).rejects.toThrow(/kj next: no command reads an exception for the step/);
  for (const blocked of [undefined, { why: "MARKER_CASE" }]) expect((await next(undefined, blocked)).user.ref).toContain("kj step-except --card HU-7 --step <step> --why");
});

it("carries an explicit --base other than the project's base_branch into the proposal, quoted when the shell would split it", async () => {
  for (const branch of ["marker-override", "marker;override"]) git("branch", branch);
  const config = { projectDir: repo, base_branch: "marker-base" };
  const next = async (base) => {
    const out = [];
    await nextCommand({ config, flags: { card: "HU-7", blockedWhy: "MARKER_CASE", blockedStep: "code", base, json: true }, log: (line) => out.push(line), runGh: NO_PR });
    return JSON.parse(out.join("\n")).user.ref;
  };
  const proposal = 'kj step-except --card HU-7 --step code --why "<reason>"';
  expect(await next("marker-override")).toBe(`${proposal} --base marker-override`);
  expect(await next("marker;override")).toBe(`${proposal} --base 'marker;override'`);
  expect(await next(undefined)).toBe(proposal);
});

it("quotes a card id the shell would split in the proposed kj step-except", () => {
  expect(stepExceptTurn("HU;7", { why: "MARKER_CASE" }).ref).toBe(`kj step-except --card 'HU;7' --step <step> --why "<reason>"`);
});
