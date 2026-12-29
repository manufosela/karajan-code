import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contractChanges, isContract } from "../../src/environment/contract-commit.js";
import { ABSENT, OWNERSHIP_FILE, ownedByKj, personsChanges, recordOwned, readOwnership, writeJournal } from "../../src/environment/contract-ownership.js";
import { recordPendingSeal, withoutPendingSeal } from "../../src/harden/pending-seal.js";

const unreadable = vi.hoisted(() => ({ path: null }));
vi.mock("node:fs", async (orig) => {
  const actual = await orig();
  const guard = (fn) => (p, ...r) => { if (unreadable.path && String(p) === unreadable.path) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return fn(p, ...r); };
  const [readFileSync, openSync] = [guard(actual.readFileSync), guard(actual.openSync)];
  return { ...actual, default: { ...actual.default, readFileSync, openSync }, readFileSync, openSync };
});

const sha = (s) => createHash("sha256").update(s).digest("hex");

let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (rel, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-ownership-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "T");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("contract-ownership", () => {
  it("records sha256 digests in OWNERSHIP_FILE, keeps it out of git status, and removes it on empty list", async () => {
    expect(OWNERSHIP_FILE).toBe(".karajan/env-install-written.json");
    write("AGENTS.md", "# MARKER_AGENTS_HU6277\n");
    write(".gitignore", ".karajan/*\n");

    await recordOwned(dir, ["AGENTS.md", ".gitignore"]);
    expect(fs.existsSync(path.join(dir, OWNERSHIP_FILE))).toBe(true);
    expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain(path.basename(OWNERSHIP_FILE));
    expect(ownedByKj(dir, ["AGENTS.md", ".gitignore"])).toEqual(new Set(["AGENTS.md", ".gitignore"]));

    await recordOwned(dir, []);
    expect(fs.existsSync(path.join(dir, OWNERSHIP_FILE))).toBe(false);
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
  });

  it("drops ownership on a 1-byte edit and counts absent deletions while absent", async () => {
    write("AGENTS.md", "# MARKER_ORIGINAL_HU6277\n");
    await recordOwned(dir, ["AGENTS.md", "CLAUDE.md"]);
    expect(ownedByKj(dir, ["AGENTS.md", "CLAUDE.md"])).toEqual(new Set(["AGENTS.md", "CLAUDE.md"]));

    write("AGENTS.md", "# MARKER_ORIGINAL_HU6277\nX");
    expect(ownedByKj(dir, ["AGENTS.md", "CLAUDE.md"])).toEqual(new Set(["CLAUDE.md"]));
    expect(personsChanges(dir, new Set(["AGENTS.md", "CLAUDE.md", ".mcp.json"]))).toEqual(new Set(["AGENTS.md", ".mcp.json"]));

    write("CLAUDE.md", "# MARKER_RECREATED_HU6277\n");
    expect(ownedByKj(dir, ["CLAUDE.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["CLAUDE.md"])).toEqual(new Set(["CLAUDE.md"]));
  });

  it("returns empty ownership when OWNERSHIP_FILE is unreadable or invalid JSON", () => {
    write(OWNERSHIP_FILE, "{not-valid-json");
    write("AGENTS.md", "# MARKER_HU6277\n");
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
  });

  it("readOwnership drops non-contract entries and stores ABSENT when missing", async () => {
    const [app, agents] = ["// MARKER_APP_HU6277\n", "# MARKER_AGENTS_HU6277\n"];
    write("src/app.js", app);
    write("AGENTS.md", agents);
    write(OWNERSHIP_FILE, JSON.stringify({ "src/app.js": sha(app), "AGENTS.md": sha(agents) }));
    expect(readOwnership(dir)).toEqual({ "AGENTS.md": sha(agents) });
    expect(ownedByKj(dir, ["src/app.js", "AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    await recordOwned(dir, ["CLAUDE.md"]);
    expect(readOwnership(dir)).toEqual({ "CLAUDE.md": ABSENT });
  });

  it("isContract distinguishes contract paths from regular source files", () => {
    expect(isContract("AGENTS.md")).toBe(true);
    expect(isContract(".karajan/review-gate")).toBe(true);
    expect(isContract("src/app.js")).toBe(false);
  });

  it("treats a contract file as the person's when another version is staged even if kj's bytes are back on disk", async () => {
    const [kjBytes, personBytes] = ["# MARKER_KJ_AGENTS_HU6277\n", "# MARKER_PERSON_STAGED_HU6277\n"];
    write("AGENTS.md", kjBytes);
    await recordOwned(dir, ["AGENTS.md"]);

    write("AGENTS.md", personBytes);
    git("add", "AGENTS.md");
    write("AGENTS.md", kjBytes);

    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    expect(git("show", ":AGENTS.md")).toBe(personBytes);
  });

  it.skipIf(process.platform === "win32")("counts a hook recorded in both stores as card work once its executable bit changes", async () => {
    const hook = ".karajan/hooks/pre-commit";
    git("config", "core.fileMode", "true");
    write(hook, "#!/bin/sh\n# MARKER_HOOK_HU6277\n");
    fs.chmodSync(path.join(dir, hook), 0o755);
    recordPendingSeal(dir, [hook]);
    await recordOwned(dir, [hook]);
    expect(withoutPendingSeal(dir, [hook])).toEqual([]);

    fs.chmodSync(path.join(dir, hook), 0o644);
    expect(withoutPendingSeal(dir, [hook])).toEqual([hook]);
  });

  it.skipIf(process.platform === "win32")("counts an ABSENT contract file as the person's when a symlink is staged at that path, but keeps it kj's for a staged deletion", async () => {
    write("CLAUDE.md", "# MARKER_COMMITTED_CLAUDE_HU6277\n");
    git("add", "CLAUDE.md");
    git("commit", "-qm", "chore: base claude");
    fs.rmSync(path.join(dir, "CLAUDE.md"));
    await recordOwned(dir, ["CLAUDE.md"]);
    fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
    git("add", "CLAUDE.md");
    fs.rmSync(path.join(dir, "CLAUDE.md"));
    expect(ownedByKj(dir, ["CLAUDE.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["CLAUDE.md"])).toEqual(new Set(["CLAUDE.md"]));
    git("rm", "--cached", "CLAUDE.md");
    expect(ownedByKj(dir, ["CLAUDE.md"])).toEqual(new Set(["CLAUDE.md"]));
    expect(personsChanges(dir, ["CLAUDE.md"])).toEqual(new Set());
  });

  it.skipIf(process.platform === "win32")("treats a contract file as the person's when only a mode change is staged", async () => {
    git("config", "core.fileMode", "true");
    write("AGENTS.md", "# MARKER_MODE_HU6277\n");
    const file = path.join(dir, "AGENTS.md");
    fs.chmodSync(file, 0o644);
    await recordOwned(dir, ["AGENTS.md"]);
    fs.chmodSync(file, 0o755);
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    git("add", "AGENTS.md");
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    fs.chmodSync(file, 0o644);
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    git("add", "AGENTS.md");
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set());
  });

  it.skipIf(process.platform === "win32")("keeps an executable hook kj's until its executable bit is removed", async () => {
    const hook = ".karajan/hooks/pre-commit";
    git("config", "core.fileMode", "true");
    write(hook, "#!/bin/sh\n# MARKER_EXEC_HOOK_HU6277\n");
    fs.chmodSync(path.join(dir, hook), 0o755);
    await recordOwned(dir, [hook]);
    expect(ownedByKj(dir, [hook])).toEqual(new Set([hook]));
    expect(personsChanges(dir, [hook])).toEqual(new Set());
    fs.chmodSync(path.join(dir, hook), 0o644);
    expect(ownedByKj(dir, [hook])).toEqual(new Set());
    expect(personsChanges(dir, [hook])).toEqual(new Set([hook]));
  });

  it.skipIf(process.platform === "win32")("ignores disk mode changes when core.fileMode is false", async () => {
    git("config", "core.fileMode", "false");
    write("AGENTS.md", "# MARKER_NO_FILEMODE_HU6277\n");
    fs.chmodSync(path.join(dir, "AGENTS.md"), 0o644);
    await recordOwned(dir, ["AGENTS.md"]);
    fs.chmodSync(path.join(dir, "AGENTS.md"), 0o755);
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    expect(personsChanges(dir, ["AGENTS.md"])).toEqual(new Set());
  });

  it.each([
    ["committed as 100644", "--chmod=-x", "--chmod=+x"],
    ["committed as 100755", "--chmod=+x", "--chmod=-x"],
    ["not in HEAD", null, "--chmod=+x"],
  ])("drops ownership when a mode change is staged with update-index while core.fileMode is false (%s)", async (_case, headFlag, nextFlag) => {
    const file = "AGENTS.md";
    git("config", "core.fileMode", "false");
    if (headFlag) {
      write(file, "# MARKER_BASE_MODE_HU6277\n");
      git("add", file);
      git("update-index", headFlag, file);
      git("commit", "-qm", "chore: base mode");
    }
    write(file, "# MARKER_KJ_MODE_HU6277\n");
    await recordOwned(dir, [file]);
    git("add", file);
    expect(ownedByKj(dir, [file])).toEqual(new Set([file]));
    expect(personsChanges(dir, [file])).toEqual(new Set());
    git("update-index", nextFlag, file);
    expect(ownedByKj(dir, [file])).toEqual(new Set());
    expect(personsChanges(dir, [file])).toEqual(new Set([file]));
  });
});

describe("writeJournal", () => {
  it("seeds from owned leftovers while excluding unowned and person-edited files", async () => {
    write("AGENTS.md", "# MARKER_OWNED_HU6277\n");
    write(".mcp.json", "{\"mcpServers\":{\"kj\":true}}\n");
    await recordOwned(dir, ["AGENTS.md", ".mcp.json"]);
    write(".mcp.json", "{\"mcpServers\":{\"kj\":false}}\n");
    write(".gitignore", "node_modules/\n# MARKER_PERSON_HU6277\n");

    const journal = writeJournal(dir, contractChanges(dir));
    expect(journal.stillWritten()).toEqual(["AGENTS.md"]);
    expect([...journal.written.keys()]).toEqual(["AGENTS.md"]);
  });

  it("step records written contract files, returns the callback value, and captures writes on rejection", async () => {
    const journal = writeJournal(dir, contractChanges(dir));
    const ret = await journal.step(async () => {
      write("AGENTS.md", "# MARKER_STEP_AGENTS_HU6277\n");
      return "MARKER_STEP_RETURN_HU6277";
    });
    expect(ret).toBe("MARKER_STEP_RETURN_HU6277");
    expect(journal.written.get("AGENTS.md")).toBe(sha("# MARKER_STEP_AGENTS_HU6277\n"));
    expect(journal.stillWritten()).toEqual(["AGENTS.md"]);

    await expect(journal.step(async () => {
      write("GEMINI.md", "# MARKER_PARTIAL_GEMINI_HU6277\n");
      throw new Error("MARKER_STEP_ERROR_HU6277");
    })).rejects.toThrow("MARKER_STEP_ERROR_HU6277");
    expect(journal.stillWritten().sort()).toEqual(["AGENTS.md", "GEMINI.md"]);
  });

  it("ignores writes between steps, refuses pre-existing dirty files, and drops ownership on a 1-byte edit", async () => {
    write(".gitignore", "# MARKER_PERSON_DIRTY_HU6277\n");
    const journal = writeJournal(dir, contractChanges(dir));

    await journal.step(async () => {
      write(".gitignore", "# MARKER_OVERWRITTEN_HU6277\n");
      write("AGENTS.md", "# MARKER_STEP_WRITE_HU6277\n");
    });
    write("CLAUDE.md", "# MARKER_BETWEEN_STEPS_HU6277\n");
    expect(journal.stillWritten()).toEqual(["AGENTS.md"]);

    write("AGENTS.md", "# MARKER_STEP_WRITE_HU6277\nX");
    expect(journal.stillWritten()).toEqual([]);

    await journal.step(async () => {
      write("AGENTS.md", "# MARKER_REWRITTEN_BY_KJ_HU6277\n");
    });
    expect(journal.stillWritten()).toEqual([]);
  });

  it("begin and end track bracketed updates to kj-written files and ignore unpaired end calls", async () => {
    const journal = writeJournal(dir, contractChanges(dir));
    journal.end();
    expect(journal.stillWritten()).toEqual([]);

    await journal.step(async () => {
      write("AGENTS.md", "# MARKER_BEFORE_FORMAT_HU6277\n");
    });
    journal.begin();
    write("AGENTS.md", "# MARKER_AFTER_FORMAT_HU6277\n");
    journal.end();
    expect(journal.written.get("AGENTS.md")).toBe(sha("# MARKER_AFTER_FORMAT_HU6277\n"));
    expect(journal.stillWritten()).toEqual(["AGENTS.md"]);

    write("AGENTS.md", "# MARKER_AFTER_FORMAT_HU6277\nX");
    journal.end();
    expect(journal.stillWritten()).toEqual([]);
  });

  it("records tracked contract deletions as ABSENT and skips symlinks", async () => {
    write("CLAUDE.md", "# MARKER_BASE_CLAUDE_HU6277\n");
    write("AGENTS.md", "# MARKER_BASE_AGENTS_HU6277\n");
    git("add", "CLAUDE.md", "AGENTS.md");
    git("commit", "-qm", "chore: base contract");

    const journal = writeJournal(dir, contractChanges(dir));
    await journal.step(async () => {
      fs.rmSync(path.join(dir, "CLAUDE.md"));
      fs.symlinkSync("AGENTS.md", path.join(dir, "GEMINI.md"));
    });
    expect(journal.written.get("CLAUDE.md")).toBe(ABSENT);
    expect(journal.written.has("GEMINI.md")).toBe(false);
    expect(journal.stillWritten()).toEqual(["CLAUDE.md"]);
  });

  it("ignores an unreadable contract file, preserves step errors, and never records null", async () => {
    write("AGENTS.md", "# MARKER_UNREADABLE_HU6277\n");
    write("CLAUDE.md", "# MARKER_READABLE_HU6277\n");
    await recordOwned(dir, ["AGENTS.md", "CLAUDE.md"]);
    unreadable.path = path.join(dir, "AGENTS.md");
    try {
      expect(ownedByKj(dir, ["AGENTS.md", "CLAUDE.md"])).toEqual(new Set(["CLAUDE.md"]));
      const journal = writeJournal(dir, contractChanges(dir));
      await journal.step(async () => write("GEMINI.md", "# MARKER_STEP_HU6277\n"));
      expect(journal.stillWritten().sort()).toEqual(["CLAUDE.md", "GEMINI.md"]);
      await expect(journal.step(async () => { throw new Error("MARKER_STEP_FAIL_HU6277"); })).rejects.toThrow("MARKER_STEP_FAIL_HU6277");
      await recordOwned(dir, ["AGENTS.md", "CLAUDE.md"]);
      const raw = JSON.parse(fs.readFileSync(path.join(dir, OWNERSHIP_FILE), "utf8"));
      expect(Object.values(raw)).not.toContain(null);
      expect(raw).not.toHaveProperty("AGENTS.md");
    } finally { unreadable.path = null; }
  });

  it("drops ownership when a step restores HEAD's bytes so later identical person edits are not claimed", async () => {
    const headBytes = "# MARKER_HEAD_AGENTS_HU6277\n";
    const stepBytes = "# MARKER_STEP_AGENTS_HU6277\n";
    write("AGENTS.md", headBytes);
    git("add", "AGENTS.md");
    git("commit", "-qm", "chore: commit agents");
    const journal = writeJournal(dir, contractChanges(dir));
    await journal.step(async () => write("AGENTS.md", stepBytes));
    await journal.step(async () => write("AGENTS.md", headBytes));
    write("AGENTS.md", stepBytes);
    expect(journal.stillWritten()).not.toContain("AGENTS.md");
  });
});
