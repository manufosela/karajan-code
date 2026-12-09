// KJC-PCS-0049 Step 6 — kj rag command acceptance pins.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const noopLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

// KJC-TSK-0632: the embedder moved to karajan-core/rag — mock the REAL
// module (the src/rag path is now a re-export shim the consumers bypass).
vi.mock("karajan-core/rag/embedder", () => {
  class FakeEmbedder {
    constructor() { this.dim = 8; }
    async embed() { const v = new Float32Array(8); v[0] = 1; return v; }
    async embedBatch(ts) { return ts.map(() => { const v = new Float32Array(8); v[0] = 1; return v; }); }
  }
  return { OllamaEmbedder: FakeEmbedder, OllamaEmbedderError: class extends Error {} };
});
// KJC-TSK-1180: the options the command hands to the retriever are what the test reads.
const seen = { query: [], autoUpdate: [] };
// HU-5553: the root maybeAutoUpdate is handed is what the test reads.
vi.mock("../../src/rag/auto-update.js", async () => {
  const real = await vi.importActual("../../src/rag/auto-update.js");
  return { ...real, maybeAutoUpdate: (opts) => { seen.autoUpdate.push(opts.projectDir); return real.maybeAutoUpdate(opts); } };
});
vi.mock("../../src/rag/retriever.js", async () => {
  const real = await vi.importActual("../../src/rag/retriever.js");
  return { ...real, query: (db, embedder, text, opts) => { seen.query.push(opts); return real.query(db, embedder, text, opts); } };
});

describe("kj rag commands — KJC-PCS-0049 Step 6", () => {
  let root, prevHome, prevDb;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "kj-rag-cmd-"));
    prevHome = process.env.KARAJAN_HOME;
    prevDb = process.env.KJ_RAG_DB;
    process.env.KARAJAN_HOME = join(root, ".karajan");
    process.env.KJ_RAG_DB = join(root, "rag.db");
    mkdirSync(process.env.KARAJAN_HOME, { recursive: true });
    noopLogger.info.mockClear();
    noopLogger.warn.mockClear();
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.KARAJAN_HOME; else process.env.KARAJAN_HOME = prevHome;
    if (prevDb === undefined) delete process.env.KJ_RAG_DB; else process.env.KJ_RAG_DB = prevDb;
  });

  it("ragIndexCommand reports totals from indexProject", async () => {
    const { ragIndexCommand } = await import("../../src/commands/rag.js");
    const slug = "myp";
    const projectDir = join(root, slug);
    mkdirSync(projectDir);
    mkdirSync(join(process.env.KARAJAN_HOME, "plans", slug), { recursive: true });
    writeFileSync(
      join(process.env.KARAJAN_HOME, "plans", slug, "plan-001.json"),
      JSON.stringify({ hus: [{ id: "A", title: "alpha", description: "do A" }] })
    );
    const totals = await ragIndexCommand({ config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: {} });
    expect(totals.files).toBeGreaterThan(0);
    expect(totals.indexed).toBeGreaterThan(0);
  });

  // KJC-BUG-0216 (issue #1807): el gate rag-first necesita distinguir "el RAG no
  // puede hablar de este fichero" de "no lo consultaste". Con el indice vacio no
  // hay culpa que repartir, y el exit code lo dice sin parsear prosa.
  it("ragCoversCommand: empty index is not the file's fault, and exit code says so", async () => {
    const { ragCoversCommand } = await import("../../src/commands/rag.js");
    const projectDir = join(root, "myp");
    mkdirSync(projectDir);
    const prevExit = process.exitCode;
    const chunks = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (str) => { chunks.push(String(str)); return true; };
    let state;
    try {
      state = await ragCoversCommand({ file: "src/Page.astro", config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: { json: true } });
    } finally {
      process.stdout.write = origWrite;
    }
    expect(state).toMatchObject({ state: "index-empty", canAnswer: false });
    expect(JSON.parse(chunks.join("").trim())).toMatchObject({ rel: "src/Page.astro" });
    expect(process.exitCode).toBe(1);
    process.exitCode = prevExit;
  });

  // HU-4867: an empty index answers too, so it leaves its trace line, in its project and without the text.
  it("ragQueryCommand on an empty store warns, returns [] and leaves its trace line", async () => {
    const { ragQueryCommand } = await import("../../src/commands/rag.js");
    const projectDir = join(root, "myp");
    mkdirSync(join(projectDir, ".karajan"), { recursive: true });
    const hits = await ragQueryCommand({ text: "anything", config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: {} });
    expect(hits).toEqual([]);
    expect(noopLogger.warn).toHaveBeenCalledWith(expect.stringMatching(/holds no chunks of .*kj rag index --with-sources/));
    const trace = readFileSync(join(projectDir, ".karajan", "traces", "rag.jsonl"), "utf8");
    expect(JSON.parse(trace)).toMatchObject({ source: "cli", hits: 0, stale: null });
    expect(trace).not.toMatch(/anything/);
  });

  // KJC-TSK-0882 (feedback de grebla): "0 chunks de este proyecto" y "nada se
  // parece" se veian igual desde fuera. Chunks de OTRO proyecto no cuentan, y
  // si la base global tiene los de este, el remedio es migrar, no reindexar.
  it("ragQueryCommand: chunks of another project do not make the index non-empty, and the remedy is migrate when the global holds ours", async () => {
    const { ragQueryCommand } = await import("../../src/commands/rag.js");
    const { openVecStore, insertChunk, projectSlug } = await import("../../src/rag/vec-store.js");
    const projectDir = join(root, "myp");
    mkdirSync(projectDir);
    const v = new Float32Array(8); v[0] = 1;
    for (const [path, project] of [[process.env.KJ_RAG_DB, "otro"], [join(process.env.KARAJAN_HOME, "rag.db"), projectSlug(projectDir)]]) {
      const db = openVecStore({ dim: 8, path });
      insertChunk(db, { source: "/x.js", kind: "code", text: "t", embedding: v, project });
      db.close();
    }
    const hits = await ragQueryCommand({ text: "t", config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: {} });
    expect(hits).toEqual([]);
    expect(noopLogger.warn).toHaveBeenCalledWith(expect.stringMatching(/holds no chunks of myp.*kj rag migrate/));
  });

  // KJC-BUG-0061 follow-up: CLI `--json` on empty store must emit the
  // same `{ hits, empty, topK, scope }` shape as the MCP handler so the
  // `/kj-rag-query` skill from Camino B has a deterministic recovery
  // signal. Previously it emitted just `[]`, indistinguishable from a
  // populated store returning zero hits.
  it("ragQueryCommand --json on empty store emits {hits:[], empty:true, topK, scope}", async () => {
    const { ragQueryCommand } = await import("../../src/commands/rag.js");
    const projectDir = join(root, "myp"); // HU-4867: not this checkout, whose real traces it would write
    mkdirSync(projectDir);
    const chunks = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (s) => { chunks.push(String(s)); return true; };
    try {
      await ragQueryCommand({ text: "x", config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: { json: true, topK: 7, scope: "plans" } });
    } finally {
      process.stdout.write = origWrite;
    }
    const out = JSON.parse(chunks.join("").trim());
    expect(out).toEqual({ hits: [], empty: true, topK: 7, scope: "plans", remedy: "kj rag index --with-sources" });
  });

  it("ragQueryCommand returns hits after indexing", async () => {
    const { ragIndexCommand, ragQueryCommand } = await import("../../src/commands/rag.js");
    const slug = "p2";
    const projectDir = join(root, slug);
    mkdirSync(projectDir);
    mkdirSync(join(process.env.KARAJAN_HOME, "plans", slug), { recursive: true });
    writeFileSync(
      join(process.env.KARAJAN_HOME, "plans", slug, "plan-001.json"),
      JSON.stringify({ hus: [{ id: "A", title: "alpha auth", description: "do A" }] })
    );
    await ragIndexCommand({ config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: {} });
    const hits = await ragQueryCommand({ text: "auth", config: { projectDir, rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: { topK: 3 } });
    expect(hits.length).toBeGreaterThan(0);
    // KJC-TSK-1180: the project root travels with the where clause; rrf_k from the config; alpha is said to be over.
    expect(seen.query.at(-1)).toMatchObject({ whereRoot: projectDir, rrfK: undefined });
    expect(noopLogger.warn.mock.calls.some(([m]) => /alpha no longer applies/.test(m))).toBe(false);
    await ragQueryCommand({ text: "auth", config: { projectDir, rag: { embedder: { dim: 8 }, search: { rrf_k: 10 } } }, logger: noopLogger, flags: { topK: 3, alpha: "0.9" } });
    expect(seen.query.at(-1)).toMatchObject({ rrfK: 10 });
    expect(noopLogger.warn.mock.calls.some(([m]) => /alpha no longer applies/.test(m))).toBe(true);
    await expect(ragQueryCommand({ text: "auth", config: { projectDir, rag: { embedder: { dim: 8 }, search: { rrf_k: "many" } } }, logger: noopLogger, flags: {} })).rejects.toThrow(/rrf_k must be a positive integer/);
  });

  // KJC-TSK-1181 (RAG-D2): the cross-encoder from the flag or the config, said once when it is missing.
  it("rerankOptionsFor: off by default, on by flag or config, top_n validated, the install said once", async () => {
    const { rerankOptionsFor } = await import("../../src/commands/rag.js");
    const warn = vi.fn();
    const logger = { ...noopLogger, warn };
    expect(rerankOptionsFor({ config: {}, flags: {}, logger })).toBeNull();
    expect(rerankOptionsFor({ config: { rag: { search: { rerank: { enabled: true } } } }, flags: { rerank: false }, logger })).toBeNull();
    const byFlag = rerankOptionsFor({ config: { projectDir: "/p" }, flags: { rerank: true, rerankTopN: "20", rerankModel: "m" }, logger });
    expect(byFlag).toMatchObject({ model: "m", topN: 20 });
    const byConfig = rerankOptionsFor({ config: { projectDir: "/q", rag: { search: { rerank: { enabled: true, top_n: 30 } } } }, flags: {}, logger });
    expect(byConfig).toMatchObject({ topN: 30 });
    expect(byConfig.model).toBeUndefined();
    expect(() => rerankOptionsFor({ config: { rag: { search: { rerank: { enabled: true, top_n: "many" } } } }, flags: {}, logger })).toThrow(/top_n must be a positive integer/);
    byConfig.onUnavailable(new Error("no model"));
    byConfig.onUnavailable(new Error("no model"));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/npm install @huggingface\/transformers/);
  });

  // KJC-TSK-0891: el remedio que nombra rag-first tiene que arreglarlo de verdad.
  // `--since auto` solo reindexa lo cambiado; un fichero sin cambios que falta
  // en el indice necesita que se indexe ESE fichero.
  it("ragIndexCommand --file indexes exactly those files, and a vanished one leaves the index", async () => {
    const { ragIndexCommand } = await import("../../src/commands/rag.js");
    const { openVecStore } = await import("../../src/rag/vec-store.js");
    const projectDir = join(root, "p3");
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "src", "a.js"), "export const a = 1;\n");
    writeFileSync(join(projectDir, "src", "b.js"), "export const b = 2;\n");
    const config = { projectDir, rag: { embedder: { dim: 8 } } };
    const totals = await ragIndexCommand({ config, logger: noopLogger, flags: { file: ["src/a.js"] } });
    expect(totals).toMatchObject({ files: 1 });
    const sources = () => {
      const db = openVecStore({ dim: 8, path: process.env.KJ_RAG_DB });
      try { return db.prepare("SELECT DISTINCT source FROM chunks").all().map((r) => r.source); } finally { db.close(); }
    };
    expect(sources()).toEqual([join(projectDir, "src", "a.js")]);
    rmSync(join(projectDir, "src", "a.js"));
    await ragIndexCommand({ config, logger: noopLogger, flags: { file: ["src/a.js"] } });
    expect(sources()).toEqual([]);
  });

  // HU-5553: from a subfolder the rag root is the repo top level, not the subfolder.
  describe("run from a subfolder of the repo", () => {
    let repo, sub, cwdSpy;
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd: repo, stdio: "ignore" });
    beforeEach(() => {
      repo = join(root, "myrepo");
      sub = join(repo, "packages", "sub");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(repo, "base.js"), "export const base = 0;\n");
      git("init", "-q");
      git("add", "."); git("commit", "-q", "-m", "base");
      writeFileSync(join(repo, "changed.js"), "export const changed = 1;\n");
      git("add", "."); git("commit", "-q", "-m", "change");
      cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(sub);
    });
    afterEach(() => { cwdSpy.mockRestore(); });

    it("ragRoot is the repo top level, and the cwd outside a git repo", async () => {
      const { ragRoot } = await import("../../src/commands/rag.js");
      expect(realpathSync(ragRoot({}))).toBe(realpathSync(repo));
      expect(ragRoot({ projectDir: "/x" })).toBe("/x");
      expect(ragRoot({}, root)).toBe(root);
    });

    it("kj rag index --since indexes the changed files and records the repo slug", async () => {
      const { ragIndexCommand } = await import("../../src/commands/rag.js");
      const { openVecStore } = await import("../../src/rag/vec-store.js");
      const totals = await ragIndexCommand({ config: { rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: { since: "HEAD~1" } });
      expect(totals.files).toBe(1);
      const db = openVecStore({ dim: 8, path: process.env.KJ_RAG_DB });
      try {
        expect(db.prepare("SELECT DISTINCT project_slug FROM chunks").all().map((r) => r.project_slug)).toEqual(["myrepo"]);
      } finally { db.close(); }
    });

    it("withConfig loads the repo root's config, so its rag.exclude keeps a path out of the delta", async () => {
      const { withConfig } = await import("../../src/cli/_shared.js");
      const { ragIndexCommand, ragRoot } = await import("../../src/commands/rag.js");
      const { openVecStore } = await import("../../src/rag/vec-store.js");
      writeFileSync(join(process.env.KARAJAN_HOME, "kj.config.yml"), "{}\n");
      mkdirSync(join(repo, ".karajan"), { recursive: true });
      writeFileSync(join(repo, ".karajan", "kj.config.yml"), "rag:\n  exclude:\n    - changed.js\n");
      let totals;
      await withConfig("0.0.0", "rag-index", { since: "HEAD~1" }, async ({ config }) => {
        totals = await ragIndexCommand({ config: { ...config, rag: { ...config.rag, embedder: { dim: 8 } } }, logger: noopLogger, flags: { since: "HEAD~1" } });
      }, { projectDir: ragRoot(null) });
      expect(totals.files).toBe(0);
      const db = openVecStore({ dim: 8, path: process.env.KJ_RAG_DB });
      try {
        expect(db.prepare("SELECT DISTINCT source FROM chunks").all().map((r) => r.source).some((s) => s.endsWith("changed.js"))).toBe(false);
      } finally { db.close(); }
    });

    it("a relative --file resolves against the cwd, not the root", async () => {
      const { ragIndexCommand } = await import("../../src/commands/rag.js");
      writeFileSync(join(sub, "local.js"), "export const local = 1;\n");
      const totals = await ragIndexCommand({ config: { rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: { file: ["local.js"] } });
      expect(totals).toMatchObject({ files: 1 });
    });

    it("rag covers with a relative file checks it under the cwd subfolder", async () => {
      const { ragCoversCommand } = await import("../../src/commands/rag.js");
      writeFileSync(join(sub, "local.js"), "export const local = 1;\n");
      const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      let state;
      try {
        state = await ragCoversCommand({ file: "local.js", config: { rag: { embedder: { dim: 8 } } }, flags: { json: true } });
      } finally { out.mockRestore(); process.exitCode = 0; }
      expect(state.rel).toBe(join("packages", "sub", "local.js"));
    });

    it("the repair command rag covers prints works from the subfolder", async () => {
      const { ragCoversCommand, ragIndexCommand } = await import("../../src/commands/rag.js");
      const config = { rag: { embedder: { dim: 8 } } };
      await ragIndexCommand({ config, logger: noopLogger, flags: { file: [join(repo, "base.js")] } });
      writeFileSync(join(sub, "local.js"), "export const local = 1;\n");
      const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      let state;
      try {
        state = await ragCoversCommand({ file: "local.js", config, flags: { json: true } });
      } finally { out.mockRestore(); process.exitCode = 0; }
      expect(state.state).toBe("stale");
      const target = state.reason.match(/kj rag index --file (.+)$/)[1];
      expect(target).toBe(join(realpathSync(repo), "packages", "sub", "local.js"));
      const totals = await ragIndexCommand({ config, logger: noopLogger, flags: { file: [target] } });
      expect(totals).toMatchObject({ files: 1 });
    });

    it("kj rag query measures its drift against the repo root", async () => {
      const { ragQueryCommand } = await import("../../src/commands/rag.js");
      await ragQueryCommand({ text: "x", config: { rag: { embedder: { dim: 8 } } }, logger: noopLogger, flags: {} });
      expect(realpathSync(seen.autoUpdate.at(-1))).toBe(realpathSync(repo));
    });
  });

  it("a delta whose paths are all missing on disk warns loudly and reports them as missing", async () => {
    const { indexProjectDelta } = await import("../../src/rag/indexer.js");
    const { openVecStore } = await import("../../src/rag/vec-store.js");
    const repo = join(root, "wrongroot");
    mkdirSync(repo, { recursive: true });
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd: repo, stdio: "ignore" });
    git("init", "-q");
    writeFileSync(join(repo, "a.js"), "export const a = 1;\n");
    git("add", "."); git("commit", "-q", "-m", "a");
    writeFileSync(join(repo, "b.js"), "export const b = 1;\n");
    git("add", "."); git("commit", "-q", "-m", "b");
    const sub = join(repo, "nested");
    mkdirSync(sub);
    const warn = vi.fn();
    const db = openVecStore({ dim: 8, path: process.env.KJ_RAG_DB });
    try {
      // Git runs at the repo, the paths are joined under a folder where they do not exist.
      const embedder = { dim: 8, embedBatch: async (ts) => ts.map(() => new Float32Array(8)) };
      const totals = await indexProjectDelta(sub, { db, embedder, since: "HEAD~1", logger: { info: vi.fn(), warn } });
      expect(totals.indexed).toBe(0);
      expect(totals.missing).toBe(1);
      expect(warn.mock.calls.map((c) => c[0]).join("\n")).toMatch(/none of the 1 path\(s\) changed since HEAD~1 exists under .*nested: nothing was indexed; is this the repo root\?/);
    } finally { db.close(); }
  });
});
