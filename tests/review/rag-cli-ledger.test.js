// HU-6107 (#6107): on a host without the PostToolUse hook, a CLI `kj rag query` run in a lane counts for method.rag.code.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedRagLedger } from "./_seed-rag-ledger.js";
import { ragQueryCommand } from "../../src/commands/rag.js";
import { readRagLedger } from "../../src/review/rag-ledger.js";
import { checkRagRequirement } from "../../src/review/rag-requirement.js";
import { noteCliRagQuery } from "../../src/review/rag-cli-ledger.js";
import { keepCardQueries, startCardQueries } from "../../src/review/rag-card-ledger.js";

const answers = vi.hoisted(() => ({ sources: [] }));
vi.mock("../../src/rag/project-store.js", () => ({ openProjectStore: () => ({ close() {} }), openLibraryStore: () => ({ close() {} }), projectDbPath: () => "" }));
vi.mock("../../src/rag/vec-store.js", async (original) => ({ ...(await original()), countChunks: () => 3, countProjectSources: () => 3 }));
vi.mock("../../src/rag/migrate.js", () => ({ countProjectChunks: () => 3, countProjectSources: () => 3, emptyIndexRemedy: () => "", migrateProjectIndex() {} }));
vi.mock("../../src/rag/governed-embedder.js", () => ({ makeGovernedEmbedder: () => ({}) }));
vi.mock("../../src/rag/retriever.js", () => ({ query: async () => answers.sources.map((source) => ({ source, text: "code", kind: "code", score: 1 })) }));
vi.mock("../../src/rag/path-hits.js", () => ({ pathNamedHits: () => [], withPathNamedHits: (_p, ranked) => ranked }));

let tmp, main, lane;
const logger = { info() {}, warn() {} };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
const ask = (projectDir, flags = {}) => ragQueryCommand({ text: "what does it do", config: { projectDir }, logger, flags: { noRagUpdate: true, json: true, ...flags } });
const judge = (files) => checkRagRequirement({ stagedFiles: files, ledger: readRagLedger(lane) });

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

  it("writes nothing under Claude Code, whose hook records the query", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await ask(lane);
    expect(judge(["src/a.js"]).ok).toBe(false);
  });

  it("writes nothing in the main tree, nor where there is no harness", () => {
    seedRagLedger(main);
    const note = (projectDir) => noteCliRagQuery({ projectDir, text: "q", hits: [{ source: path.join(projectDir, "src/a.js") }], env: {} });
    note(main);
    expect(readRagLedger(main).hits).toEqual([]);
    fs.rmSync(path.join(lane, ".karajan"), { recursive: true });
    note(lane);
    expect(fs.existsSync(path.join(lane, ".karajan", "harness"))).toBe(false);
  });

  it("keeps only the latest 50 queries", () => {
    for (let now = 1; now <= 55; now += 1) noteCliRagQuery({ projectDir: lane, text: `q${now}`, hits: [], env: {}, now });
    const { queries } = readRagLedger(lane);
    expect(queries).toHaveLength(50);
    expect(queries[0].text).toBe("q6");
  });
});
