// HU-5553 — the repair command fileIndexState prints is pasted into a shell: a path with a space or a `$` must survive it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileIndexState } from "../../src/rag/coverage.js";

describe("fileIndexState repair command quoting", () => {
  let base;
  beforeEach(() => { base = mkdtempSync(join(tmpdir(), "kj-cov-quote-")); });
  afterEach(() => { rmSync(base, { recursive: true, force: true }); });

  const fakeDb = { prepare: () => ({ all: () => [{ source: "other.js" }] }) };

  it("single-quotes a path with a space and a dollar so a POSIX shell parses it back exactly", () => {
    const projectDir = join(base, "my proj$HOME");
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "src", "a.js"), "export const a = 1;\n");
    const { state, reason } = fileIndexState(projectDir, "src/a.js", { db: fakeDb });
    expect(state).toBe("stale");
    const quoted = reason.match(/kj rag index --file (.+)$/)[1];
    expect(quoted).toBe(`'${join(projectDir, "src", "a.js")}'`);
    const parsed = spawnSync("sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" });
    expect(parsed.stdout).toBe(join(projectDir, "src", "a.js"));
  });

  it("leaves a plain path unquoted", () => {
    const projectDir = join(base, "plain");
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "src", "a.js"), "export const a = 1;\n");
    const { reason } = fileIndexState(projectDir, "src/a.js", { db: fakeDb });
    expect(reason).toMatch(new RegExp(`--file ${join(projectDir, "src", "a.js")}$`));
  });
});
