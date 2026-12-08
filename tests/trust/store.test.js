import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { approveTrust, revokeTrust, trustState } from "../../src/trust/store.js";
const [SAFE, RUNS, LATER] = [{ max_iterations: 3 }, { start_script: "run.sh" }, new Date(Date.now() + 3_600_000)];

describe("trust store (HU-5198)", () => {
  let home, repo;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "pipe" });
  const harden = () => git("config", "core.hooksPath", ".karajan/hooks");
  const ask = (projectConfig, opts) => trustState({ projectDir: repo, projectConfig, home, ...opts });
  const stored = () => fs.readFileSync(join(home, "trusted-repos.json"), "utf8");
  beforeEach(() => {
    [home, repo] = ["home", "repo"].map((name) => fs.mkdtempSync(join(tmpdir(), `kj-trust-${name}-`)));
    for (const args of [["init", "-q"], ["commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "first"]]) git(...args);
  });
  it("says each state: nothing sensitive, untrusted, trusted, changed, revoked", async () => {
    expect(await ask(SAFE)).toBe("nothing-sensitive");
    expect(await ask(RUNS)).toBe("untrusted");
    await approveTrust({ projectDir: repo, projectConfig: RUNS, home });
    expect(await ask(RUNS)).toBe("trusted");
    expect(fs.statSync(join(home, "trusted-repos.json")).mode & 0o777).toBe(0o600);
    expect(await ask({ start_script: "other.sh" })).toBe("changed");
    await revokeTrust({ projectDir: repo, home });
    expect(await ask(RUNS)).toBe("untrusted");
  });
  it("a worktree shares its repo's trust, and the entry names the repo's main checkout (HU-5558)", async () => {
    git("worktree", "add", "-q", join(home, "lane"));
    await approveTrust({ projectDir: join(home, "lane"), projectConfig: RUNS, home });
    expect(await ask(RUNS)).toBe("trusted");
    expect(JSON.parse(stored())[fs.realpathSync(join(repo, ".git"))].dir).toBe(fs.realpathSync(repo));
  });
  it("a clone kj already governed before the store counts as trusted, once, with what it then had", async () => {
    harden();
    expect(await ask(SAFE, { now: LATER })).toBe("nothing-sensitive");
    expect(await ask(RUNS)).toBe("changed");
    fs.rmSync(join(home, "trusted-repos.json"));
    expect(await ask(RUNS, { now: LATER })).toBe("trusted");
    expect(stored()).toContain('"how": "existing"');
    await revokeTrust({ projectDir: repo, home });
    expect(await ask(RUNS)).toBe("untrusted");
  });
  it("not trusted: an old clone without kj's hooks (nor if hardened later), a clone newer than the store", async () => {
    expect(await ask(RUNS, { now: LATER })).toBe("untrusted");
    harden();
    expect(await ask(RUNS)).toBe("untrusted");
    fs.rmSync(join(home, "trusted-repos.json"));
    expect(await ask(RUNS, { now: new Date(0) })).toBe("untrusted");
  });
  it.each(["{", "[]", "{}", "null"])("an unreadable store (%s) is untrusted and never overwritten", async (text) => {
    fs.writeFileSync(join(home, "trusted-repos.json"), text);
    harden();
    expect(await ask(RUNS)).toBe("untrusted");
    await expect(approveTrust({ projectDir: repo, projectConfig: RUNS, home })).rejects.toThrow(/trusted-repos\.json/);
    expect(stored()).toBe(text);
  });
});
