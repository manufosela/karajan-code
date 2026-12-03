// HU-5292: the deterministic inventory of a project's trust boundaries.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectTrustBoundaries } from "../../src/audit/trust-boundaries.js";
import { AuditRole } from "../../src/roles/audit-role.js";

// kind -> [file, content, expected line]
const CASES = {
  "network-listener": ["src/server.js", "const x = 1;\napp.listen(3000);\n", 2],
  subprocess: ["src/run.js", "import { spawn } from 'node:child_process';\n", 1],
  "subprocess-env": ["src/env.js", "execa('git', ['status'], {\n  cwd,\n  env: { PATH },\n});\n", 1],
  "executed-config": ["src/cfg.js", "const cfg = load(readFileSync('kj.yml'));\nrun(cfg.command);\n", 1],
  "write-outside-repo": ["src/out.js", "await writeFile(path.join(homedir(), 'x'), data);\n", 1],
  "hook-install": ["src/hooks.js", "git(['config', 'core.hooksPath', '.githooks']);\n", 1],
  "user-input": ["src/cli.py", "name = input('name? ')\n", 1],
};
const FILES = Object.fromEntries(Object.values(CASES).map(([file, body]) => [file, body]));
const SKIPPED = Object.fromEntries(["node_modules/a/i.js", "tests/a.js", "dist/b.js", "src/c.spec.ts"].map((f) => [f, "app.listen(1);\n"]));

let dir;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kj-trust-"));
  for (const [rel, body] of Object.entries({ ...FILES, ...SKIPPED })) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), body);
  }
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const find = (res, kind) => res.boundaries.filter((b) => b.kind === kind);

describe("collectTrustBoundaries", () => {
  it("finds one boundary of each kind with its file and line", async () => {
    const res = await collectTrustBoundaries(dir);
    expect(res.available).toBe(true);
    for (const [kind, [file, , line]] of Object.entries(CASES)) {
      expect(find(res, kind), kind).toContainEqual(expect.objectContaining({ file: path.normalize(file), line }));
    }
    expect(find(res, "network-listener")).toEqual([{ kind: "network-listener", file: path.join("src", "server.js"), line: 2, snippet: "app.listen(3000);" }]);
  });

  it("skips node_modules, tests, dist and test files, and counts by kind", async () => {
    const res = await collectTrustBoundaries(dir);
    expect(res.scanned).toBe(Object.keys(FILES).length);
    expect(res.boundaries.some((b) => Object.keys(SKIPPED).includes(b.file))).toBe(false);
    expect(res.byKind["network-listener"]).toBe(1);
    expect(res.byKind.subprocess).toBe(find(res, "subprocess").length);
  });

  it("trims the snippet to 160 characters", async () => {
    await writeFile(path.join(dir, "src", "long.js"), `    app.listen(${"1".repeat(300)});   \n`);
    const res = await collectTrustBoundaries(dir);
    const hit = find(res, "network-listener").find((b) => b.file.endsWith("long.js"));
    expect(hit.snippet.startsWith("app.listen(")).toBe(true);
    expect(hit.snippet.length).toBe(160);
  });

  it("takes .exec( for a subprocess only on a child-process module or bare, never RegExp.exec", async () => {
    const bodies = { "re.js": "const t = /x/.exec(s);\n", "fm.js": "FRONTMATTER.exec(text)\n", "cp.js": "child_process.exec(\"ls\");\n", "bare.js": "exec(\"ls\");\n" };
    for (const [name, body] of Object.entries(bodies)) await writeFile(path.join(dir, name), body);
    const files = find(await collectTrustBoundaries(dir), "subprocess").map((b) => b.file).filter((f) => f in bodies);
    expect(files.toSorted()).toEqual(["bare.js", "cp.js"]);
  });

  it("counts a subtree past the depth limit as not read", async () => {
    const deep = path.join(dir, ...Array(9).fill("d"));
    await mkdir(deep, { recursive: true }); await writeFile(path.join(deep, "x.js"), "app.listen(1);\n");
    expect((await collectTrustBoundaries(dir)).unreadableCount).toBeGreaterThan(0);
  });

  it("returns available:false for a missing dir", async () => {
    expect(await collectTrustBoundaries(path.join(dir, "nope"))).toMatchObject({ available: false, reason: expect.any(String) });
  });

  it.skipIf(process.getuid?.() === 0)("counts an unreadable subtree instead of passing it off as empty", async () => {
    const locked = path.join(dir, "src", "locked");
    await mkdir(locked); await chmod(locked, 0);
    await writeFile(path.join(dir, "src", "big.js"), "x".repeat(256 * 1024 + 1)); // too big to read: not read, not scanned
    const res = await collectTrustBoundaries(dir).finally(() => chmod(locked, 0o755));
    expect(res).toMatchObject({ available: true, scanned: Object.keys(FILES).length, unreadable: [path.join("src", "locked"), path.join("src", "big.js")], unreadableCount: 2 });
  });

  it("is returned by collectDeterministic in securityOnly", async () => {
    const role = new AuditRole({ config: { projectDir: dir }, logger: { info() {}, warn() {}, error() {} } });
    const ctx = await role.collectDeterministic({ securityOnly: true, noSonar: true, noOsv: true, noSemgrep: true, noInfraScan: true, noNpmSignatures: true });
    expect(ctx.trustBoundaries?.available).toBe(true);
    expect(ctx.trustBoundaries.byKind["network-listener"]).toBe(1);
  });
});
