// HU-5699: kj notebook --card CLI registration and never-in-a-commit guards for .karajan/notebooks/.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyCommand } from "../../src/cli/advanced-commands.js";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { hookBody, SHEBANG } from "../../src/harden/hook-templates.js";
import { excludeLocalArtifacts } from "../../src/review/gate-gitignore.js";

let dir;
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });

function isIgnored(relPath) {
  try {
    execFileSync("git", ["check-ignore", "-q", relPath], { cwd: dir });
    return true;
  } catch {
    return false;
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-notebook-cli-"));
  git("init", "-q", "-b", "main");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("kj notebook CLI registration and git guards (HU-5699)", () => {
  it("registers kj notebook with a required --card option and classifies the command", () => {
    const program = new Command().exitOverride();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });

    const cmd = program.commands.find((c) => c.name() === "notebook");
    const cardOpt = cmd?.options.find((o) => o.long === "--card");
    expect(cmd).toBeDefined();
    expect(cardOpt?.mandatory).toBe(true);
    expect(classifyCommand("notebook")).not.toBe("unknown");
  });

  it("excludes .karajan/notebooks/ via excludeLocalArtifacts so notebooks stay untracked", async () => {
    await excludeLocalArtifacts(dir);
    mkdirSync(join(dir, ".karajan", "notebooks"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "notebooks", "HU-7.md"), "# HU-7\n");

    expect(isIgnored(".karajan/notebooks/HU-7.md")).toBe(true);
  });

  it("pre-commit hook refuses a staged .karajan/notebooks/<id>.md and allows untracking a previously tracked one", () => {
    const script = `${SHEBANG}\n${hookBody("pre-commit", {})}\n`;
    const runHook = () => spawnSync("sh", ["-c", script], { cwd: dir, encoding: "utf8" });

    mkdirSync(join(dir, ".karajan", "notebooks"), { recursive: true });
    writeFileSync(join(dir, ".karajan", "notebooks", "HU-7.md"), "# HU-7\nMARKER_NOTEBOOK\n");
    git("add", "-f", ".karajan/notebooks/HU-7.md");
    expect(runHook().status).toBe(1);

    git("commit", "-q", "--no-verify", "-m", "chore: legacy");
    git("rm", "-q", "--cached", ".karajan/notebooks/HU-7.md");
    expect(runHook().status).toBe(0);
  });
});
