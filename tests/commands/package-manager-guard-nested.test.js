// HU-5983: packageManagerGuard watches nested git-tracked packages and install roots.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { packageManagerGuard } from "../../src/commands/package-manager-guard.js";
import { isWorkspaceMember } from "../../src/harden/stack-roots.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const NPM_LOCK = '{"lockfileVersion":3}\n';
const NPM_MARK = '{"lockfileVersion":3,"packages":{}}\n';
const PNPM_LOCK = "lockfileVersion: '9.0'\n";
const PNPM_MARK = "packageManager: pnpm@9.12.0\n";
const YARN_LOCK = "# yarn lockfile v1\n";
const LEFT_PAD = '{"name":"left-pad","version":"1.0.0"}\n';

let repo;
const put = (rel, body) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), body); };
const remove = (rel) => rmSync(join(repo, rel), { recursive: true, force: true });
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8", env: isolatedGitEnv() });
const commitFiles = (files) => {
  Object.entries(files).forEach(([rel, body]) => put(rel, body));
  git("add", "-A");
  git("commit", "-q", "-m", "setup");
};
const installFake = async (files) => { Object.entries(files).forEach(([rel, body]) => put(rel, body)); await delay(25); };
const replacePkg = (rel) => { remove(rel); put(`${rel}/package.json`, LEFT_PAD); };
const rewrite = (rel, body) => { remove(rel); put(rel, body); };
const watchRun = (act) => packageManagerGuard(repo).watch(async () => { act(); return { ok: true }; });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-pm-nested-"));
  git("init", "-q", "-b", "main");
  put(".gitignore", "node_modules/\n");
});
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

describe("packageManagerGuard with nested packages (HU-5983)", () => {
  it("reports pnpm, npm, apps/web and npm ci when apps/web gets a pnpm mark under an npm root", async () => {
    commitFiles({ "package.json": '{"name":"root","workspaces":["apps/*"]}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.modules.yaml", PNPM_MARK));
    expect(violation).toMatch(/\bpnpm\b/);
    expect(violation).toMatch(/\bnpm\b(?!\s+ci\b)/);
    expect(violation).toContain("apps/web");
    expect(violation).toContain("npm ci");
  });

  it("reports apps/web and another package manager when apps/web/node_modules/left-pad is replaced with no mark change", async () => {
    commitFiles({ "package.json": '{"name":"root","workspaces":["apps/*"]}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    await installFake({ "node_modules/.package-lock.json": NPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD });
    const { violation } = await watchRun(() => replacePkg("apps/web/node_modules/left-pad"));
    expect(violation).toContain("apps/web");
    expect(violation).toMatch(/\banother package manager\b/i);
    expect(violation).toContain("npm ci");
  });

  it("reports npm as offender and pnpm as apps/web's manager when apps/web has pnpm-lock.yaml under an npm root", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n', "apps/web/pnpm-lock.yaml": PNPM_LOCK,
    });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.package-lock.json", NPM_MARK));
    expect(violation).toContain("apps/web");
    expect(violation).toMatch(/\bby\s+npm\b|\bnpm\s+(?:changed|modified|replaced|reinstalled)/i);
    expect(violation).toMatch(/\buses\s+pnpm\b/i);
    expect(violation).toContain("pnpm install --frozen-lockfile");
  });

  it("reports a violation for apps/web with yarn.lock even when the root declares no manager", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "apps/web/package.json": '{"name":"web"}\n', "apps/web/yarn.lock": YARN_LOCK });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.package-lock.json", NPM_MARK));
    expect(violation).toContain("apps/web");
    expect(violation).toMatch(/\bnpm\b/);
    expect(violation).toMatch(/\byarn\b/);
    expect(violation).toContain("yarn install --frozen-lockfile");
  });

  it("allows npm workspaces when the root mark is rewritten and apps/web/node_modules/left-pad is replaced", async () => {
    commitFiles({
      "package.json": '{"name":"root","workspaces":["apps/*"]}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n',
    });
    await installFake({ "node_modules/.package-lock.json": NPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD });
    const res = await watchRun(() => {
      rewrite("node_modules/.package-lock.json", NPM_MARK);
      replacePkg("apps/web/node_modules/left-pad");
    });
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("allows apps/web's own pnpm reinstall when its mark and packages change together", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n', "apps/web/pnpm-lock.yaml": PNPM_LOCK,
    });
    await installFake({ "apps/web/node_modules/.modules.yaml": PNPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD });
    const res = await watchRun(() => {
      rewrite("apps/web/node_modules/.modules.yaml", PNPM_MARK);
      replacePkg("apps/web/node_modules/left-pad");
    });
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("ignores package.json inside node_modules or untracked by git", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK });
    await installFake({
      "node_modules/.package-lock.json": NPM_MARK,
      "node_modules/dep/package.json": '{"name":"dep","packageManager":"pnpm@9.12.0"}\n',
      "node_modules/dep/pnpm-lock.yaml": PNPM_LOCK,
      "scratch/untracked/package.json": '{"name":"untracked","packageManager":"yarn@4.5.0"}\n',
      "scratch/untracked/yarn.lock": YARN_LOCK,
    });
    const guard = packageManagerGuard(repo);
    const res = await guard.watch(async () => {
      put("node_modules/dep/node_modules/.yarn-integrity", "{}\n");
      put("scratch/untracked/node_modules/.modules.yaml", PNPM_MARK);
      return { ok: true };
    });
    expect(guard.section).not.toContain("node_modules/dep");
    expect(guard.section).not.toContain("scratch/untracked");
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("lists nested install roots using another manager in guard.section, omitting ones with the root's manager", () => {
    commitFiles({
      "package.json": '{"name":"root","scripts":{"test":"vitest run"}}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n', "apps/web/pnpm-lock.yaml": PNPM_LOCK,
      "services/api/package.json": '{"name":"api","packageManager":"yarn@4.5.0"}\n',
      "apps/admin/package.json": '{"name":"admin"}\n', "apps/admin/package-lock.json": NPM_LOCK,
      "packages/ui/package.json": '{"name":"ui"}\n',
    });
    const { section } = packageManagerGuard(repo);
    expect(section).toMatch(/\bnpm\b/);
    expect(section).toMatch(/apps\/web[^\n]*\bpnpm\b|\bpnpm\b[^\n]*apps\/web/);
    expect(section).toMatch(/services\/api[^\n]*\byarn\b|\byarn\b[^\n]*services\/api/);
    expect(section).not.toContain("apps/admin");
    expect(section).not.toContain("packages/ui");
  });

  it("allows root mark rewrite with apps/web/node_modules/left-pad replaced when apps/web has its own package-lock.json", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n', "apps/web/package-lock.json": NPM_LOCK,
    });
    await installFake({
      "node_modules/.package-lock.json": NPM_MARK,
      "apps/web/node_modules/.package-lock.json": NPM_MARK,
      "apps/web/node_modules/left-pad/package.json": LEFT_PAD,
    });
    const res = await watchRun(() => {
      rewrite("node_modules/.package-lock.json", NPM_MARK);
      replacePkg("apps/web/node_modules/left-pad");
    });
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("allows deleting the whole apps/web directory including its node_modules", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    await installFake({ "node_modules/.package-lock.json": NPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD });
    const res = await watchRun(() => remove("apps/web"));
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("lists services/api with npm in guard.section when nested under pnpm services inside an npm root", () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "services/package.json": '{"name":"services"}\n', "services/pnpm-lock.yaml": PNPM_LOCK,
      "services/api/package.json": '{"name":"api"}\n', "services/api/package-lock.json": NPM_LOCK,
    });
    const lines = packageManagerGuard(repo).section.split("\n");
    expect(lines.find((line) => line.includes("services/api"))).toMatch(/\bnpm\b/);
    expect(lines.find((line) => /\bservices\b(?!\/)/.test(line))).toMatch(/\bpnpm\b/);
  });

  it("names a nested install root's test command in guard.section only when its package.json has a test script", () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web","scripts":{"test":"vitest run"}}\n', "apps/web/pnpm-lock.yaml": PNPM_LOCK,
      "apps/docs/package.json": '{"name":"docs","scripts":{"build":"vite build"}}\n', "apps/docs/yarn.lock": YARN_LOCK,
    });
    const lines = packageManagerGuard(repo).section.split("\n");
    const webLine = lines.find((line) => line.includes("apps/web"));
    const docsLine = lines.find((line) => line.includes("apps/docs"));
    expect(webLine).toMatch(/\bpnpm (?:run )?test\b/);
    expect(docsLine).toMatch(/\byarn\b/);
    expect(docsLine).not.toMatch(/\byarn (?:run )?test\b|\btests?\b/i);
  });

  it("watches only the root outside a git repository", async () => {
    const plainDir = mkdtempSync(join(tmpdir(), "kj-pm-nogit-"));
    const putIn = (rel, body) => { mkdirSync(dirname(join(plainDir, rel)), { recursive: true }); writeFileSync(join(plainDir, rel), body); };
    try {
      putIn("package.json", '{"name":"root"}\n');
      putIn("package-lock.json", NPM_LOCK);
      putIn("apps/web/package.json", '{"name":"web"}\n');
      const nestedRes = await packageManagerGuard(plainDir).watch(async () => {
        putIn("apps/web/node_modules/.modules.yaml", PNPM_MARK);
        return { ok: true };
      });
      const rootRes = await packageManagerGuard(plainDir).watch(async () => {
        putIn("node_modules/.modules.yaml", PNPM_MARK);
        return { ok: true };
      });
      expect(nestedRes.violation).toBeUndefined();
      expect(nestedRes.result).toEqual({ ok: true });
      expect(rootRes.violation).toMatch(/\bpnpm\b/);
      expect(rootRes.violation).toContain("npm ci");
    } finally {
      rmSync(plainDir, { recursive: true, force: true });
    }
  });

  it("reports one violation line per changed install root with its directory", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK,
      "apps/web/package.json": '{"name":"web"}\n', "apps/web/pnpm-lock.yaml": PNPM_LOCK,
      "services/api/package.json": '{"name":"api"}\n', "services/api/yarn.lock": YARN_LOCK,
    });
    const { violation } = await watchRun(() => {
      put("apps/web/node_modules/.package-lock.json", NPM_MARK);
      put("services/api/node_modules/.package-lock.json", NPM_MARK);
    });
    const lines = violation.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.includes("apps/web"))).toContain("pnpm install --frozen-lockfile");
    expect(lines.find((line) => line.includes("apps/web"))).not.toContain("services/api");
    expect(lines.find((line) => line.includes("services/api"))).toContain("yarn install --frozen-lockfile");
    expect(lines.find((line) => line.includes("services/api"))).not.toContain("apps/web");
  });

  it.each([
    ["npm@10.0.0", "npm install", "node_modules/.modules.yaml", PNPM_MARK],
    ["pnpm@9.12.0", "pnpm install", "node_modules/.package-lock.json", NPM_MARK],
    ["yarn@4.5.0", "yarn install", "node_modules/.package-lock.json", NPM_MARK],
    ["bun@1.2.14", "bun install", "node_modules/.package-lock.json", NPM_MARK],
  ])("restores %s with %s when no lockfile is committed", async (packageManager, restore, foreignMark, body) => {
    commitFiles({ "package.json": `${JSON.stringify({ name: "root", packageManager })}\n` });
    const { violation } = await watchRun(() => put(foreignMark, body));
    expect(violation).toContain(restore);
    expect(violation).not.toContain("npm ci");
    expect(violation).not.toContain("--frozen-lockfile");
  });

  it("treats a non-workspace nested package as its own install root with a plain install", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.modules.yaml", PNPM_MARK));
    expect(violation).toMatch(/\bpnpm\b/);
    expect(violation).toContain("apps/web");
    expect(violation).toContain("npm install (run it in apps/web)");
    expect(violation).not.toContain("npm ci");
  });

  it("reports a violation in a standalone nested package when only the root mark is rewritten", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    await installFake({
      "node_modules/.package-lock.json": NPM_MARK, "node_modules/left-pad/package.json": LEFT_PAD,
      "apps/web/node_modules/.package-lock.json": NPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD,
    });
    const { violation } = await watchRun(() => { rewrite("node_modules/.package-lock.json", NPM_MARK); replacePkg("apps/web/node_modules/left-pad"); });
    expect(violation).toContain("apps/web");
    expect(violation).toContain("npm install (run it in apps/web)");
  });

  it("allows npm's own install inside a standalone nested package", async () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    await installFake({ "apps/web/node_modules/.package-lock.json": NPM_MARK, "apps/web/node_modules/left-pad/package.json": LEFT_PAD });
    const res = await watchRun(() => { rewrite("apps/web/node_modules/.package-lock.json", NPM_MARK); replacePkg("apps/web/node_modules/left-pad"); });
    expect(res.violation).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });

  it("treats a pnpm-workspace.yaml member as part of the root install root", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "pnpm-lock.yaml": PNPM_LOCK,
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n", "apps/web/package.json": '{"name":"web"}\n',
    });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.package-lock.json", NPM_MARK));
    expect(violation).toMatch(/\bnpm\b/);
    expect(violation).toContain("apps/web");
    expect(violation).toContain("pnpm install --frozen-lockfile");
    expect(violation).not.toContain("run it in");
  });

  it("treats a workspaces.packages member as part of the root install root", async () => {
    commitFiles({ "package.json": '{"name":"root","workspaces":{"packages":["apps/*"]}}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    const { violation } = await watchRun(() => put("apps/web/node_modules/.modules.yaml", PNPM_MARK));
    expect(violation).toContain("npm ci");
    expect(violation).not.toContain("run it in");
  });

  it("omits a standalone nested package from guard.section when it inherits the root's manager", () => {
    commitFiles({ "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' });
    const { section } = packageManagerGuard(repo);
    expect(section).toMatch(/\bnpm\b/);
    expect(section).not.toContain("apps/web");
  });

  it("does not treat apps/web/e2e as a workspace of apps/* and restores it with a plain install", async () => {
    commitFiles({
      "package.json": '{"name":"root","workspaces":["apps/*"]}\n', "package-lock.json": NPM_LOCK,
      "apps/web/e2e/package.json": '{"name":"e2e"}\n',
    });
    const { violation } = await watchRun(() => put("apps/web/e2e/node_modules/.modules.yaml", PNPM_MARK));
    expect(violation).toContain("npm install (run it in apps/web/e2e)");
    expect(violation).not.toContain("npm ci");
  });

  it("restores an unlisted package inside a pnpm workspace with --ignore-workspace", async () => {
    commitFiles({
      "package.json": '{"name":"root"}\n', "pnpm-lock.yaml": PNPM_LOCK,
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n", "tools/cli/package.json": '{"name":"cli"}\n',
    });
    const { violation } = await watchRun(() => put("tools/cli/node_modules/.package-lock.json", NPM_MARK));
    expect(violation).toContain("pnpm install --ignore-workspace (run it in tools/cli)");
  });

  it.each([
    [
      "pnpm ignores package.json workspaces",
      { "package.json": '{"name":"root","workspaces":["apps/*"]}\n', "pnpm-lock.yaml": PNPM_LOCK, "apps/web/package.json": '{"name":"web"}\n' },
      "apps/web/node_modules/.package-lock.json", NPM_MARK, "pnpm install (run it in apps/web)",
    ],
    [
      "npm ignores pnpm-workspace.yaml",
      { "package.json": '{"name":"root"}\n', "package-lock.json": NPM_LOCK, "pnpm-workspace.yaml": "packages:\n  - apps/*\n", "apps/web/package.json": '{"name":"web"}\n' },
      "apps/web/node_modules/.modules.yaml", PNPM_MARK, "npm install (run it in apps/web)",
    ],
  ])("reads workspaces only from the root manager's config (%s)", async (_label, files, mark, body, expectedRestore) => {
    commitFiles(files);
    const { violation } = await watchRun(() => put(mark, body));
    expect(violation).toContain(expectedRestore);
  });
});

describe("isWorkspaceMember (HU-5983)", () => {
  it("matches apps/web under array and object workspaces, but not deeper paths", () => {
    put("package.json", '{"name":"root","workspaces":["apps/*"]}\n');
    expect(isWorkspaceMember(join(repo, "apps/web"), repo)).toBe(true);
    expect(isWorkspaceMember(join(repo, "apps/web/e2e"), repo)).toBe(false);
    put("package.json", '{"name":"root","workspaces":{"packages":["apps/*"]}}\n');
    expect(isWorkspaceMember(join(repo, "apps/web"), repo)).toBe(true);
  });

  it("rejects negated patterns and directories outside the root", () => {
    put("package.json", '{"name":"root","workspaces":["apps/*","!apps/web","../*"]}\n');
    expect(isWorkspaceMember(join(repo, "apps/web"), repo)).toBe(false);
    expect(isWorkspaceMember(join(repo, "..", "outside"), repo)).toBe(false);
  });
});
