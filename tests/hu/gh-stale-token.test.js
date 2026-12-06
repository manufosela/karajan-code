// HU-5350: kj keeps pinning only `gh auth token --user <declared>` (no fallback), and when a gh
// call with that pinned token fails with 401 / Bad credentials it diagnoses the stale or revoked
// stored token for that account and gh config dir instead of printing only the raw gh error.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const KJ = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const AUTH_TOKEN = /^auth token(?:\s|$)/;
const FAKE_GH = `#!/bin/sh
printf '%s\\t%s\\t%s\\n' "$*" "\${GH_TOKEN:-}" "\${GH_CONFIG_DIR:-}" >> "$KJ_TEST_LOG"
if [ "$1" = "auth" ] && [ "$2" = "token" ]; then
  u=""
  while [ $# -gt 0 ]; do
    case "$1" in --user) u="$2"; shift 2 ;; --user=*) u="\${1#--user=}"; shift ;; *) shift ;; esac
  done
  case "$u" in
    "") echo "MARKER_ACTIVE_FALLBACK_HU5350" ;;
    dev-ox) echo "MARKER_STALE_OX_HU5350" ;;
    dev-personal) echo "MARKER_STALE_PERSONAL_HU5350" ;;
    *) echo "no account for $u" >&2; exit 1 ;;
  esac
  exit 0
fi
case "\${GH_TOKEN:-}" in
  MARKER_STALE_OX_HU5350|MARKER_STALE_PERSONAL_HU5350|MARKER_EXPLICIT_*)
    echo "\${KJ_FAKE_GH_ERR:-gh: Bad credentials (HTTP 401)}" >&2; exit 1 ;;
  *) [ "$1" = "issue" ] && echo "[]" || echo "{}" ;;
esac
`;

let root, bin, home, ghDir, logFile;

function makeRepo({ name, remote, repo, ghUser, configDir }) {
  const dir = join(root, name);
  mkdirSync(join(dir, ".karajan"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir });
  if (repo) writeFileSync(join(dir, ".karajan", "board.yml"), `backend: github\nrepo: ${repo}\n`);
  writeFileSync(join(dir, ".karajan", "identity.local.yml"), `gh_user: ${ghUser}\ngit_email: dev@example.test\n${configDir ? `gh_config_dir: ${configDir}\n` : ""}`);
  return dir;
}

function runKj(cwd, args, extraEnv = {}) {
  const env = { ...process.env, HOME: home, KARAJAN_HOME: join(home, ".karajan"), XDG_CONFIG_HOME: join(home, ".config"), PATH: `${bin}:${process.env.PATH}`, NO_COLOR: "1", CI: "1", KJ_TEST_LOG: logFile, ...extraEnv };
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR"]) if (!(k in extraEnv)) delete env[k];
  const r = spawnSync(process.execPath, [KJ, ...args], { cwd, encoding: "utf8", timeout: 60_000, env });
  const calls = existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
    const [callArgs, ghToken, ghConfigDir] = line.split("\t");
    return { args: callArgs, ghToken, ghConfigDir };
  }) : [];
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-stale-gh-"));
  [bin, home, ghDir, logFile] = ["bin", "home", "gh-ox", "gh.log"].map((p) => join(root, p));
  for (const d of [bin, join(home, ".karajan"), ghDir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ghDir, "hosts.yml"), "github.com:\n    users:\n        dev-ox:\n        other:\n    user: other\n");
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("HU-5350: stale pinned gh token", () => {
  it.each([
    ["HTTP 401", "gh: Bad credentials (HTTP 401)"],
    ["GraphQL Bad credentials", "GraphQL: Bad credentials"],
  ])("keeps pinning only --user <declared> and explains renewal in that gh config dir on %s", (_, ghErr) => {
    const dir = makeRepo({ name: "org", remote: "https://github.com/acme-org/app.git", repo: "acme-org/app", ghUser: "dev-ox", configDir: ghDir });
    const res = runKj(dir, ["hu", "list"], { KJ_FAKE_GH_ERR: ghErr });
    const authCalls = res.calls.filter((c) => AUTH_TOKEN.test(c.args));
    const issueCalls = res.calls.filter((c) => c.args.startsWith("issue "));
    expect(res.status).not.toBe(0);
    expect(authCalls.some((c) => /--user(?:=|\s+)dev-ox\b/.test(c.args))).toBe(true);
    expect(authCalls.every((c) => /--user(?:=|\s+)\S+/.test(c.args))).toBe(true);
    expect(issueCalls.length).toBeGreaterThan(0);
    expect(issueCalls.every((c) => c.ghToken === "MARKER_STALE_OX_HU5350" && c.ghConfigDir === ghDir)).toBe(true);
    expect(res.out).toContain("dev-ox");
    expect(res.out).toMatch(/stale|revoked/i);
    expect(res.out).toContain(ghDir);
    expect(res.out).toMatch(/gh auth (?:refresh|login)/);
  });

  it("diagnoses 401 / Bad credentials when startup pinGhAccount pinned the declared account", () => {
    const dir = makeRepo({ name: "personal", remote: "https://github.com/dev-personal/app.git", ghUser: "dev-personal" });
    const res = runKj(dir, ["review", "--publish-pr", "1"], { KJ_FAKE_GH_ERR: "HTTP 401: Bad credentials (https://api.github.com/graphql)" });
    const authCalls = res.calls.filter((c) => AUTH_TOKEN.test(c.args));
    const prCalls = res.calls.filter((c) => c.args.startsWith("pr "));
    expect(res.status).not.toBe(0);
    expect(authCalls.some((c) => /--user(?:=|\s+)dev-personal\b/.test(c.args))).toBe(true);
    expect(authCalls.every((c) => /--user(?:=|\s+)\S+/.test(c.args))).toBe(true);
    expect(prCalls.length).toBeGreaterThan(0);
    expect(prCalls.every((c) => c.ghToken === "MARKER_STALE_PERSONAL_HU5350")).toBe(true);
    expect(res.out).toContain("dev-personal");
    expect(res.out).toMatch(/stale|revoked/i);
    expect(res.out).toMatch(/gh auth (?:refresh|login)/);
  });

  it("does not report a stale token on non-401 gh errors such as HTTP 403", () => {
    const dir = makeRepo({ name: "forbidden", remote: "https://github.com/acme-org/app.git", repo: "acme-org/app", ghUser: "dev-ox", configDir: ghDir });
    const res = runKj(dir, ["hu", "list"], { KJ_FAKE_GH_ERR: "HTTP 403: Resource not accessible by integration" });
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("403");
    expect(res.out).not.toMatch(/stale|revoked/i);
    expect(res.out).not.toMatch(/gh auth (?:refresh|login)/);
  });

  it("does not blame gh's stored token when GH_TOKEN was supplied explicitly in the environment", () => {
    const dir = makeRepo({ name: "explicit", remote: "https://github.com/acme-org/app.git", repo: "acme-org/app", ghUser: "dev-ox", configDir: ghDir });
    const explicitMarker = `MARKER_EXPLICIT_${randomUUID()}`;
    const res = runKj(dir, ["hu", "list"], { GH_TOKEN: explicitMarker });
    const authCalls = res.calls.filter((c) => AUTH_TOKEN.test(c.args));
    const issueCalls = res.calls.filter((c) => c.args.startsWith("issue "));
    expect(res.status).not.toBe(0);
    expect(authCalls).toEqual([]);
    expect(issueCalls.length).toBeGreaterThan(0);
    expect(issueCalls.every((c) => c.ghToken === explicitMarker)).toBe(true);
    expect(res.out).not.toMatch(/stale|revoked/i);
    expect(res.out).not.toMatch(/gh auth (?:refresh|login)/);
  });
});
