// HU-6107 (#6107): on a host without the PostToolUse hook, a CLI `kj rag query` run in a lane counts for method.rag.code.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedRagLedger } from "./_seed-rag-ledger.js";
import { ragQueryCommand } from "../../src/commands/rag.js";
import { forgetCliQueriesBefore, noteCliRagQuery, readRagState } from "../../src/review/rag-cli-ledger.js";
import { readRagLedger } from "../../src/review/rag-ledger.js";
import { checkRagRequirement } from "../../src/review/rag-requirement.js";
import { keepCardQueries, readCardQueries, startCardQueries } from "../../src/review/rag-card-ledger.js";
import { insertChunk, openVecStore, projectSlug } from "../../src/rag/vec-store.js";

const answers = vi.hoisted(() => ({ sources: [] }));
vi.mock("../../src/rag/project-store.js", () => ({ openProjectStore: () => ({ close() {} }), openLibraryStore: () => ({ close() {} }), projectDbPath: () => "" }));
vi.mock("../../src/rag/vec-store.js", async (original) => ({ ...(await original()), countChunks: () => 3, countProjectSources: () => 3 }));
vi.mock("../../src/rag/migrate.js", () => ({ countProjectChunks: () => 3, countProjectSources: () => 3, emptyIndexRemedy: () => "", migrateProjectIndex() {} }));
vi.mock("../../src/rag/governed-embedder.js", () => ({ makeGovernedEmbedder: () => ({}) }));
vi.mock("../../src/rag/retriever.js", () => ({ query: async () => answers.sources.map((source) => ({ source, text: "code", kind: "code", score: 1 })) }));
vi.mock("../../src/rag/path-hits.js", () => ({ pathNamedHits: () => [], withPathNamedHits: (_p, ranked) => ranked }));

const ragCommandUrl = new URL("../../src/commands/rag.js", import.meta.url).href;

let tmp, main, lane;
const logger = { info() {}, warn() {} };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
const ask = (projectDir, flags = {}) => ragQueryCommand({ text: "what does it do", config: { projectDir }, logger, flags: { noRagUpdate: true, json: true, ...flags } });
const judge = (files) => checkRagRequirement({ stagedFiles: files, ledger: readRagLedger(lane) });

async function runConcurrentQueries(texts, hits) {
  const karajanHome = path.join(tmp, "karajan-home");
  fs.mkdirSync(karajanHome, { recursive: true });
  const slug = projectSlug(lane);
  const embedding = new Float32Array(8);
  embedding[0] = 1;

  const childScript = [
    `import { ragQueryCommand } from ${JSON.stringify(ragCommandUrl)};`,
    `const [projectDir, text] = process.argv.slice(1);`,
    `process.stdout.write("READY\\n");`,
    `await new Promise((resolve) => process.stdin.once("data", () => { process.stdin.pause(); resolve(); }));`,
    `await ragQueryCommand({`,
    `  text,`,
    `  config: { projectDir, rag: { embedder: { dim: 8 }, autoUpdate: { onRun: false } } },`,
    `  logger: { info() {}, warn() {} },`,
    `  flags: { ragUpdate: false, json: true, mode: "keyword" },`,
    `});`,
  ].join("\n");

  const children = texts.map((text, i) => {
    const dbPath = path.join(tmp, `rag-${i}.db`);
    const db = openVecStore({ dim: 8, path: dbPath });
    try {
      insertChunk(db, { source: path.join(lane, hits[i]), kind: "code", text, embedding, project: slug });
    } finally {
      db.close();
    }
    const env = { ...process.env, CLAUDECODE: "", KARAJAN_HOME: karajanHome, KJ_RAG_DB: dbPath };
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript, lane, text], {
      cwd: lane,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let stdout = "";
    let signaledReady = false;
    const ready = new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
        if (!signaledReady && stdout.includes("READY\n")) {
          signaledReady = true;
          resolve();
        }
      });
      child.once("error", reject);
      child.once("close", (code) => {
        if (!signaledReady) reject(new Error(`child exited before ready (code ${code}): ${stderr}`));
      });
    });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const done = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`concurrent ragQueryCommand exited with ${code}: ${stderr}`));
      });
    });
    return { child, ready, done };
  });

  await Promise.all(children.map((c) => c.ready));
  for (const { child } of children) child.stdin.end("go\n");
  await Promise.all(children.map((c) => c.done));
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cli-rag-")));
  main = path.join(tmp, "main");
  lane = path.join(main, ".kj", "worktrees", "lane");
  fs.mkdirSync(main);
  git(main, "init", "-q");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-q", "--detach", lane);
  // The state the report found: a tester's session in the lane that asked nothing.
  seedRagLedger(lane);
  answers.sources = [path.join(lane, "src/a.js"), path.join(tmp, "other/b.js")];
  vi.stubEnv("CLAUDECODE", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("HU-6107 CLI RAG ledger", () => {
  it("counts a query asked inside the lane for the file it returned, and no other", async () => {
    await ask(lane);
    expect(judge(["src/a.js"])).toMatchObject({ ok: true, mode: "pass", queries: 1 });
    expect(judge(["src/a.js", "lib/never.js"])).toMatchObject({ ok: false, uncovered: ["lib/never.js"] });
    expect(readRagLedger(lane).hits).toEqual(["src/a.js"]);
  });

  it("counts a query asked from the root with --lane", async () => {
    await ask(main, { lane: "lane" });
    expect(judge(["src/a.js"]).ok).toBe(true);
  });

  it("keeps the query for the lane's card", async () => {
    startCardQueries(lane, "HU-1", { now: 1 });
    await ask(lane);
    expect(keepCardQueries(lane, "HU-1").hits).toEqual(["src/a.js"]);
  });

  it("blocks a new card in the lane from reusing the previous card's CLI query while keeping it for the old card", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1500);
    startCardQueries(lane, "HU-1", { now: 1000 });
    await ask(lane);
    nowSpy.mockRestore();
    startCardQueries(lane, "HU-2", { now: 2000 });

    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(lane, { cardId: "HU-2" }) }).ok).toBe(false);
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(lane, { cardId: "HU-1" }) }).ok).toBe(true);
  });

  it("assigns a CLI query asked at the exact millisecond a new card starts to the new card", () => {
    startCardQueries(lane, "HU-1", { now: 1000 });
    noteCliRagQuery({ projectDir: lane, text: "MARKER_HU1_BEFORE", hits: [{ source: "src/a.js" }], env: {}, now: 1500 });
    noteCliRagQuery({ projectDir: lane, text: "MARKER_AT_SWITCH", hits: [{ source: "lib/boundary.js" }], env: {}, now: 2000 });
    startCardQueries(lane, "HU-2", { now: 2000 });

    expect(readCardQueries(lane, "HU-1").hits).toEqual(["src/a.js"]);
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(lane, { cardId: "HU-2" }) }).ok).toBe(false);
    expect(checkRagRequirement({ stagedFiles: ["lib/boundary.js"], ledger: readRagLedger(lane, { cardId: "HU-2" }) }).ok).toBe(true);
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(lane, { cardId: "HU-1" }) }).ok).toBe(true);
  });

  it("writes nothing under Claude Code, whose hook records the query", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await ask(lane);
    expect(judge(["src/a.js"]).ok).toBe(false);
  });

  it("writes nothing in the main tree, nor where there is no harness", async () => {
    seedRagLedger(main);
    answers.sources = [path.join(main, "src/a.js")];
    await ask(main);
    expect(readRagLedger(main).hits).toEqual([]);
    fs.rmSync(path.join(lane, ".karajan"), { recursive: true });
    answers.sources = [path.join(lane, "src/a.js")];
    await ask(lane);
    expect(fs.existsSync(path.join(lane, ".karajan", "harness"))).toBe(false);
  });

  it("keeps only the latest 50 queries", async () => {
    let tick = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => { tick += 1; return tick; });
    answers.sources = [];
    for (let i = 1; i <= 55; i += 1) {
      await ragQueryCommand({ text: `q${i}`, config: { projectDir: lane }, logger, flags: { noRagUpdate: true, json: true } });
    }
    const { queries } = readRagLedger(lane);
    expect(queries).toHaveLength(50);
    expect(queries[0].text).toBe("q6");
    expect(queries.at(-1).text).toBe("q55");
  });

  it("keeps every query when separate processes query the same lane concurrently", async () => {
    const count = 8;
    const expectedTexts = Array.from({ length: count }, (_, i) => `MARKER_CONCURRENT_${i}`);
    const expectedHits = Array.from({ length: count }, (_, i) => `src/concurrent-${i}.js`);
    await runConcurrentQueries(expectedTexts, expectedHits);
    const ledger = readRagLedger(lane);
    const texts = ledger.queries.map((q) => q.text);
    expect(texts).toHaveLength(count);
    expect(texts).toEqual(expect.arrayContaining(expectedTexts));
    expect(ledger.hits).toEqual(expect.arrayContaining(expectedHits));
    expect(checkRagRequirement({ stagedFiles: expectedHits, ledger })).toMatchObject({ ok: true, mode: "pass", queries: count });
  });
});

describe("noteCliRagQuery and readRagState", () => {
  it("records normalized in-repo hits from a lane subdirectory, truncates text, and skips out-of-tree hits", () => {
    const sub = path.join(lane, "src");
    fs.mkdirSync(sub, { recursive: true });
    const longText = `MARKER_TEXT_${"x".repeat(220)}`;
    noteCliRagQuery({
      projectDir: sub,
      text: longText,
      hits: [
        { source: "src/a.js" },
        { source: "./src/a.js" },
        { source: path.join(lane, "src/b.js") },
        { source: path.join(tmp, "other/outside.js") },
        { source: null },
      ],
      env: {},
      now: 12345,
    });

    const state = readRagState(lane);
    expect(Object.keys(state.sessions)).toEqual(["s1", "kj-cli"]);
    expect(state.sessions["kj-cli"]).toEqual({
      at: 12345,
      rag_queries: [{ ts: 12345, text: longText.slice(0, 200), hits: ["src/a.js", "src/b.js"] }],
      rag_hits: ["src/a.js", "src/b.js"],
    });
  });

  it("does nothing under CLAUDECODE, in the main tree, or without a harness folder", () => {
    noteCliRagQuery({ projectDir: lane, text: "MARKER_CLAUDE", hits: [{ source: "src/a.js" }], env: { CLAUDECODE: "1" }, now: 100 });
    expect(readRagState(lane).sessions["kj-cli"]).toBeUndefined();

    fs.rmSync(path.join(lane, ".karajan"), { recursive: true });
    noteCliRagQuery({ projectDir: lane, text: "MARKER_NO_HARNESS", hits: [{ source: "src/a.js" }], env: {}, now: 102 });
    expect(fs.existsSync(path.join(lane, ".karajan", "harness"))).toBe(false);
    expect(readRagState(lane)).toBeNull();

    seedRagLedger(main);
    noteCliRagQuery({ projectDir: main, text: "MARKER_MAIN", hits: [{ source: "src/a.js" }], env: {}, now: 101 });
    expect(readRagState(main).sessions["kj-cli"]).toBeUndefined();
  });

  it("keeps only the latest 50 query files and ignores broken or non-numeric entries in readRagState", () => {
    const harnessDir = path.join(lane, ".karajan", "harness");
    fs.rmSync(path.join(harnessDir, "sentinel-state.json"), { force: true });
    for (let i = 1; i <= 52; i += 1) {
      noteCliRagQuery({ projectDir: lane, text: `MARKER_Q_${i}`, hits: [{ source: `src/f${i}.js` }], env: {}, now: 2000 + i });
    }

    const files = fs.readdirSync(harnessDir).filter((n) => n.startsWith("rag-cli-"));
    expect(files).toHaveLength(50);

    const state = readRagState(lane);
    expect(state.sessions["kj-cli"].at).toBe(2052);
    expect(state.sessions["kj-cli"].rag_queries).toHaveLength(50);
    expect(state.sessions["kj-cli"].rag_queries[0].text).toBe("MARKER_Q_3");
    expect(state.sessions["kj-cli"].rag_queries.at(-1).text).toBe("MARKER_Q_52");
    expect(state.sessions["kj-cli"].rag_hits).toHaveLength(50);

    fs.writeFileSync(path.join(harnessDir, "rag-cli-000000000009991-1-broken.json"), "{broken");
    fs.writeFileSync(path.join(harnessDir, "rag-cli-000000000009992-1-nots.json"), JSON.stringify({ text: "bad", hits: [] }));
    const afterMalformed = readRagState(lane);
    expect(afterMalformed.sessions["kj-cli"].rag_queries).toHaveLength(48);
    expect(afterMalformed.sessions["kj-cli"].rag_queries.at(-1).text).toBe("MARKER_Q_52");
  });

  it("ignores CLI query files when reading state from the main tree", () => {
    seedRagLedger(main);
    fs.writeFileSync(
      path.join(main, ".karajan", "harness", "rag-cli-000000000005000-1-x.json"),
      JSON.stringify({ ts: 5000, text: "MARKER_MAIN_IGNORED", hits: ["src/a.js"] }),
    );
    const state = readRagState(main);
    expect(Object.keys(state.sessions)).toEqual(["s1"]);
  });

  it("removes only CLI queries strictly before the cutoff in forgetCliQueriesBefore", () => {
    noteCliRagQuery({ projectDir: lane, text: "MARKER_BEFORE", hits: [{ source: "src/old.js" }], env: {}, now: 1000 });
    noteCliRagQuery({ projectDir: lane, text: "MARKER_EXACT", hits: [{ source: "src/exact.js" }], env: {}, now: 2000 });
    noteCliRagQuery({ projectDir: lane, text: "MARKER_AFTER", hits: [{ source: "src/newer.js" }], env: {}, now: 3000 });

    forgetCliQueriesBefore(lane, 2000);

    const cli = readRagState(lane).sessions["kj-cli"];
    expect(cli.rag_queries.map((q) => q.text)).toEqual(["MARKER_EXACT", "MARKER_AFTER"]);
    expect(cli.rag_hits).toEqual(["src/exact.js", "src/newer.js"]);
    expect(fs.existsSync(path.join(lane, ".karajan", "harness", "sentinel-state.json"))).toBe(true);

    fs.rmSync(path.join(lane, ".karajan"), { recursive: true });
    expect(() => forgetCliQueriesBefore(lane, 2000)).not.toThrow();
  });
});
