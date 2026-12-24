import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookBody, SHEBANG } from "../../src/harden/hook-templates.js";

let dir;
const shells = ["sh", ...(spawnSync("dash", ["-c", "true"]).status === 0 ? ["dash"] : [])];
const lock = () => join(dir, ".git", "kj-rag-index.lock");
const marker = (name) => join(dir, `MARKER_${name}`);
const executable = (path, body) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};
const runHook = (shell) => spawnSync(shell, ["-e", join(dir, "post-merge")], {
  cwd: dir, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PATH: `${join(dir, "bin")}:${process.env.PATH}` },
});
const waitForIndexer = async () => {
  const deadline = Date.now() + 5000;
  while (!existsSync(marker("INDEXER")) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return existsSync(marker("INDEXER"));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-postmerge-race-"));
  const init = spawnSync("git", ["init", "-q", dir]);
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  mkdirSync(join(dir, "bin"));
  executable(join(dir, "bin", "kj"), `touch "${marker("INDEXER")}"`);
  executable(join(dir, ".git", "hooks", "post-merge"), `echo MARKER_CHAINED >> "${marker("CHAINED")}"`);
  writeFileSync(join(dir, "post-merge"), `${SHEBANG}\n${hookBody("post-merge")}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("post-merge lock races under set -e", () => {
  for (const shell of shells) {
    it(`${shell}: a pidless lock disappearing before the stale search does not stop the hook`, async () => {
      mkdirSync(lock());
      executable(join(dir, "bin", "cat"), `/bin/rm -rf "${lock()}"\nexit 1`);
      const result = runHook(shell);
      expect(result.status).toBe(0);
      expect(existsSync(marker("CHAINED"))).toBe(true);
      expect(await waitForIndexer()).toBe(true);
    });

    it(`${shell}: a dead process lock disappearing before removal does not stop the hook`, async () => {
      mkdirSync(lock());
      writeFileSync(join(lock(), "pid"), "999999999");
      executable(join(dir, "bin", "rm"), `/bin/rm -rf "${lock()}"\nexec /bin/rm "$@"`);
      const result = runHook(shell);
      expect(result.status).toBe(0);
      expect(existsSync(marker("CHAINED"))).toBe(true);
      expect(await waitForIndexer()).toBe(true);
    });

    it(`${shell}: an old pidless lock is removed and indexing starts`, async () => {
      mkdirSync(lock());
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      utimesSync(lock(), old, old);
      const result = runHook(shell);
      expect(result.status).toBe(0);
      expect(existsSync(marker("CHAINED"))).toBe(true);
      expect(await waitForIndexer()).toBe(true);
    });

    it(`${shell}: a recent pidless lock remains and indexing does not start`, () => {
      mkdirSync(lock());
      const result = runHook(shell);
      expect(result.status).toBe(0);
      expect(existsSync(marker("CHAINED"))).toBe(true);
      expect(existsSync(lock())).toBe(true);
      expect(existsSync(marker("INDEXER"))).toBe(false);
    });

    it(`${shell}: 200 consecutive hooks with an immediately finishing indexer succeed`, () => {
      const results = Array.from({ length: 200 }, () => runHook(shell).status);
      expect(results).toEqual(Array(200).fill(0));
      expect(readFileSync(marker("CHAINED"), "utf8").trim().split("\n")).toHaveLength(200);
    }, 30000);
  }
});
