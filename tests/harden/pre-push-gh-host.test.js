import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookBody, SHEBANG } from "../../src/harden/hook-templates.js";

let dir, ghDir, bin;
const github = (user) => `github.com:\n    user: ${user}\n`;
const enterprise = (user) => `ghe.example.com:\n    user: ${user}\n`;
const run = (url, hosts = github("other"), alias = "github.com", input = "", noSsh = false) => {
  writeFileSync(join(ghDir, "hosts.yml"), hosts);
  if (!noSsh) writeFileSync(join(bin, "ssh"), `#!/bin/sh\n[ "$1" = -G ] || exit 1\necho 'hostname ${alias}'\n`, { mode: 0o755 });
  else rmSync(join(bin, "ssh"), { force: true });
  return spawnSync("/bin/sh", [join(dir, "pre-push"), "origin", ...(url === undefined ? [] : [url])], {
    cwd: dir, input, encoding: "utf8", env: { ...process.env, PATH: bin, GH_CONFIG_DIR: ghDir, XDG_CONFIG_HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-gh-host-"));
  ghDir = join(dir, "gh"); bin = join(dir, "bin");
  mkdirSync(ghDir); mkdirSync(bin); mkdirSync(join(dir, ".karajan"));
  for (const command of ["cat", "sed", "grep", "awk", "tr", "cut", "head", "sort", "uniq", "wc", "dirname", "basename", "date"]) {
    const found = spawnSync("which", [command], { encoding: "utf8" }).stdout.trim();
    if (found) symlinkSync(found, join(bin, command));
  }
  writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ "$1" = ls-remote ]; then exit 0; fi\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Tester"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "tester@example.com"], { cwd: dir });
  writeFileSync(join(dir, ".karajan", "identity.local.yml"), "gh_user: someone\ngit_email: tester@example.com\n");
  writeFileSync(join(dir, "pre-push"), `${SHEBANG}\n${hookBody("pre-push", {})}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pre-push gh session follows the destination host", () => {
  it.each(["https://github.com/a/b.git", "https://user@github.com/a/b", "HTTPS://GitHub.com/a/b", "ssh://git@github.com/a/b", "ssh://git@ssh.github.com:443/a/b", "git@github.com:a/b.git", "git@work:a/b.git", undefined])("refuses the wrong github.com session for %s", (url) => {
    const result = run(url);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("gh auth switch --user someone");
  });

  it.each(["https://gitlab.com/a/b", "git@bitbucket.org:a/b", "/srv/git/b.git", "../b.git", "file:///srv/git/b.git", "git@work:a/b", "https://github.com.evil.example/a/b", "https://gitlab.com/github.com/b"])("skips the session check for %s", (url) => {
    expect(run(url, github("other"), "gitlab.com").status).toBe(0);
  });

  it("uses the enterprise host's own active user", () => {
    const url = "https://ghe.example.com/a/b";
    expect(run(url, github("other") + enterprise("someone")).status).toBe(0);
    const denied = run(url, github("someone") + enterprise("other"));
    expect(denied.status).not.toBe(0);
    expect(denied.stdout).toContain("other");
    expect(run(url, github("other")).status).toBe(0);
  });

  it("uses the destination's credential helper hosts, including absent hosts", () => {
    const url = "https://ghe.example.com/a/b";
    mkdirSync(join(dir, "gh-work"));
    execFileSync("git", ["config", "credential.https://ghe.example.com.helper", "!gh-work auth git-credential"], { cwd: dir });
    writeFileSync(join(dir, "gh-work", "hosts.yml"), enterprise("someone"));
    expect(run(url, enterprise("other")).status).toBe(0);
    writeFileSync(join(dir, "gh-work", "hosts.yml"), enterprise("other"));
    expect(run(url, enterprise("someone")).status).not.toBe(0);
    writeFileSync(join(dir, "gh-work", "hosts.yml"), github("other"));
    expect(run(url, enterprise("other")).status).toBe(0);
  });

  it("does not use a credential helper configured for another host", () => {
    mkdirSync(join(dir, "gh-work"));
    writeFileSync(join(dir, "gh-work", "hosts.yml"), github("other") + enterprise("other"));
    execFileSync("git", ["config", "credential.https://github.com.helper", "!gh-work auth git-credential"], { cwd: dir });
    expect(run("https://ghe.example.com/a/b", enterprise("someone")).status).toBe(0);
    execFileSync("git", ["config", "--unset", "credential.https://github.com.helper"], { cwd: dir });
    execFileSync("git", ["config", "credential.https://ghe.example.com.helper", "!gh-work auth git-credential"], { cwd: dir });
    expect(run("https://github.com/a/b", github("someone")).status).toBe(0);
  });

  it("accepts the declared github.com session", () => {
    expect(run("https://github.com/a/b", github("someone")).status).toBe(0);
  });

  it("still checks pushed commit emails on a non-GitHub remote", () => {
    writeFileSync(join(dir, "file"), "content\n");
    execFileSync("git", ["add", "file"], { cwd: dir });
    execFileSync("git", ["-c", "user.email=other@example.com", "commit", "-qm", "feat: example"], { cwd: dir });
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    const result = run("https://gitlab.com/a/b", github("other"), "gitlab.com", `refs/heads/x ${sha} refs/heads/x ${"0".repeat(40)}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/identity lock — commit .*other@example\.com/);
  });

  it("uses the alias name and does not fail when ssh is unavailable", () => {
    expect(run("git@work:a/b", github("other"), "github.com", "", true).status).toBe(0);
  });
});
