// KJC-TSK-1205 (ADR 0030): a tampered Sentinel is caught before each commit too,
// not only when the turn ends. The pre-commit block is run as the shell runs it.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installHooks, renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { hookBody, TEMPLATE_HISTORY, TEMPLATE_SINCE } from "../../src/harden/hook-templates.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { SYSTEM_PATH } from "./_fake-kj.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const block = () => {
  const lines = hookBody("pre-commit", {}).split("\n");
  const start = lines.findIndex((l) => l.includes("KJC-TSK-1205"));
  const end = lines.findIndex((l, i) => i > start && l === "fi");
  return lines.slice(start, end + 1).join("\n");
};

describe("pre-commit verifies the Sentinel", () => {
  let dir;
  let bin;
  const commit = (verifyExit) => {
    fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n[ "$1 $2" = "sentinel verify" ] && exit ${verifyExit}\nexit 0\n`, { mode: 0o755 });
    return spawnSync("sh", ["-c", block()], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-precommit-sentinel-"));
    bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a project with the Sentinel: tampered refuses the commit, intact lets it through", () => {
    fs.mkdirSync(path.join(dir, ".karajan", "harness"), { recursive: true });
    const refused = commit(1);
    expect(refused.status).toBe(1);
    expect(refused.stdout + refused.stderr).toMatch(/kj harden/);
    expect(commit(2).status).toBe(1);
    expect(commit(0).status).toBe(0);
    expect(commit(3).status).toBe(0);
  });

  it("a project without the Sentinel is not asked about it", () => {
    expect(commit(1).status).toBe(0);
  });
});

describe("pre-commit Sentinel check on real git commit (HU-6168)", () => {
  let repo, home, bin;
  const baseEnv = () => {
    const env = {
      ...process.env,
      PATH: `${bin}:${SYSTEM_PATH}`,
      HOME: home,
      KARAJAN_HOME: home,
      KJ_HOME: home,
      KJ_NO_UPDATE_CHECK: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      XDG_CONFIG_HOME: path.join(home, "xdg"),
    };
    delete env.KJ_SENTINEL_OFF;
    delete env.CLAUDE_PROJECT_DIR;
    return env;
  };
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env: baseEnv() });
  const writeHook = (content) => {
    const target = path.join(repo, ".karajan", "hooks", "pre-commit");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode: 0o755 });
  };
  const useRealKj = () => fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
  const useFakeOlderKj = () => fs.writeFileSync(path.join(bin, "kj"), "#!/bin/sh\n[ \"$1 $2\" = \"sentinel verify\" ] && exit 1\nexit 0\n", { mode: 0o755 });
  const seedHarness = (...rels) => {
    for (const rel of rels) {
      const abs = path.join(repo, ".karajan", "harness", rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, "{}\n");
    }
  };
  const commitChange = (msg = "fix: change") => {
    fs.writeFileSync(path.join(repo, "a.js"), `export const marker = '${msg}';\n`);
    git("add", "a.js");
    return spawnSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-m", msg], { encoding: "utf8", env: baseEnv() });
  };
  const headCount = () => Number(git("rev-list", "--count", "HEAD").trim());

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-precommit-e2e-")));
    home = path.join(repo, ".test-home");
    bin = path.join(repo, ".test-bin");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    git("init", "-q", "-b", "main", "--template=");
    fs.writeFileSync(path.join(repo, "a.js"), "export const marker = 'MARKER_BASE';\n");
    git("add", "a.js");
    git("commit", "-q", "--no-verify", "-m", "chore: base");
    git("checkout", "-q", "-b", "feat/hu-6168");
    writeHook(renderCanonicalHook("pre-commit", {}));
    git("config", "core.hooksPath", ".karajan/hooks");
    useRealKj();
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it("lets a real git commit through when .karajan/harness holds only notebook-hint/HU-1 and rag-active-card.json", () => {
    seedHarness("notebook-hint/HU-1", "rag-active-card.json");
    const res = commitChange("fix: never installed");
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(headCount()).toBe(2);
  });

  it("refuses a real git commit when .karajan/harness holds sentinel-state.json with no wiring", () => {
    seedHarness("sentinel-state.json");
    const res = commitChange("fix: tampered");
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toMatch(/kj harden/);
    expect(headCount()).toBe(1);
  });

  it("refuses a real git commit after installing the Sentinel and deleting settings.local.json", () => {
    expect(spawnSync(process.execPath, [KJ_BIN, "sentinel", "install"], { cwd: repo, encoding: "utf8", env: baseEnv() }).status).toBe(0);
    fs.rmSync(path.join(repo, ".claude", "settings.local.json"));
    const res = commitChange("fix: installed then deleted");
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toMatch(/kj harden/);
    expect(headCount()).toBe(1);
  });

  it("refuses a real git commit with this hook when an older kj on PATH exits 1", () => {
    useFakeOlderKj();
    seedHarness("notebook-hint/HU-1", "rag-active-card.json");
    const res = commitChange("fix: older kj");
    expect(res.status).not.toBe(0);
    expect(headCount()).toBe(1);
  });

  it("an older pre-commit hook with this kj on PATH refuses both tampered and never-installed", () => {
    writeHook(renderCanonicalHook("pre-commit", { previousTemplate: { "pre-commit": TEMPLATE_SINCE["pre-commit"] } }));
    seedHarness("notebook-hint/HU-1");
    expect(commitChange("fix: older hook never installed").status).not.toBe(0);
    seedHarness("sentinel-state.json");
    expect(commitChange("fix: older hook tampered").status).not.toBe(0);
    expect(headCount()).toBe(1);
  });

  it("records a new pre-commit template version after 5.61.0 and kj harden upgrades unedited hooks while keeping hand edits", async () => {
    expect(TEMPLATE_HISTORY["pre-commit"]).toContain("5.61.0");
    expect(TEMPLATE_SINCE["pre-commit"]).not.toBe("5.61.0");
    const prevHook = renderCanonicalHook("pre-commit", { baseBranch: "main", previousTemplate: { "pre-commit": TEMPLATE_SINCE["pre-commit"] } });
    const prevBody = hookBody("pre-commit", {}, { baseBranch: "main", predates: TEMPLATE_SINCE["pre-commit"] });
    const seal = (content) => {
      writeHook(content);
      fs.writeFileSync(path.join(repo, PROVENANCE_FILE), JSON.stringify({
        kj_version: "5.61.0",
        generation: { profile: "standard", cmds: {}, baseBranch: "main", commitConvention: "conventional", bodySha256: { "pre-commit": sha256(prevBody) } },
        files: [{ file: ".karajan/hooks/pre-commit", sha256: sha256(prevHook) }],
      }));
    };

    seal(prevHook);
    const updated = await installHooks({ projectDir: repo, baseBranch: "main" });
    expect(updated.hooks.find((h) => h.hook === "pre-commit").action).toBe("updated");
    seedHarness("notebook-hint/HU-1", "rag-active-card.json");
    expect(commitChange("fix: upgraded").status).toBe(0);

    seal(prevHook.replace(/(>>> kj:managed:hook:pre-commit .*\n)/, "$1echo MARKER_BY_HAND\n"));
    const kept = await installHooks({ projectDir: repo, baseBranch: "main" });
    expect(kept.hooks.find((h) => h.hook === "pre-commit").action).toBe("kept-edited");
    expect(fs.readFileSync(path.join(repo, ".karajan", "hooks", "pre-commit"), "utf8")).toContain("MARKER_BY_HAND");
  });
});
