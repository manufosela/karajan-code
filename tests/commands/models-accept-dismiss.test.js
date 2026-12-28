// HU-5437: kj models accept writes to personal config for every matching tier (used by kj code and
// kj review); dismiss persists per role in kj home; neither touches project config or other keys;
// kj reports pending proposals and retired models on stderr at most once a day.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLease, stopIndexer, unlessGone } from "../../src/rag/pid-lease.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
const PROJECT_YAML = "max_iterations: 4\nreviewer_model_by_tier:\n  codex:\n    deep: gpt-6.2-sol\n";
let tmp, binDir, codexDir, kjHome, projectDir, personalConfig, projectConfig, codexLog;

const cache = (slugs) => fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: "list" })) }));
const writeText = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const readYaml = (file) => yaml.load(fs.readFileSync(file, "utf8"));
const runKj = (args, { cwd = projectDir, home = kjHome, noUpdateCheck = true } = {}) => {
  const env = { ...process.env, HOME: tmp, KARAJAN_HOME: home, CODEX_HOME: codexDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", CLAUDECODE: "1" };
  for (const k of ["CODEX_CLI", "CODEX", "KJ_PLANS_DIR"]) delete env[k];
  if (noUpdateCheck) env.KJ_NO_UPDATE_CHECK = "1"; else delete env.KJ_NO_UPDATE_CHECK;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};
const modelsJson = (opts) => { const r = runKj(["models", "--json"], opts); expect(r.code, r.stderr).toBe(0); return JSON.parse(r.stdout); };
const hasProposal = (list, agent, role, proposed) => list.some((p) => p.agent === agent && p.role === role && p.proposed === proposed);
const basePersonal = (coder, reviewer, marker) => ({ coder, reviewer, base_branch: "main", hu_language: marker, model_routing: { by_provider: { claude: { trivial: "haiku" } } }, reviewer_model_by_tier: { agy: { deep: "gemini-4-neon-high" } } });
const initRepoWithCard = (tier, { redChecked = false } = {}) => {
  const git = (...a) => execFileSync("git", ["-C", projectDir, ...a]);
  for (const c of [["init", "-q", "-b", "main"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]]) git(...c);
  writeText(path.join(projectDir, "README.md"), "base\n");
  for (const c of [["add", "README.md"], ["commit", "-qm", "base"]]) git(...c);
  const cardId = runKj(["hu", "add", "Test card", "--ac", "it works", "--tier", tier]).stdout.match(/HU-\d+/)?.[0];
  git("checkout", "-qB", `feat/${cardId}-test`);
  // HU-5830: kj code --card runs once the tester's red is checked and nothing is written yet (state red_checked).
  const contract = path.join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
  if (redChecked) {
    writeText(contract, JSON.stringify({ card: cardId, files: [], red: "verified" }));
    return cardId;
  }
  writeText(path.join(projectDir, "README.md"), `change ${cardId}\n`);
  git("add", "README.md");
  return cardId;
};
const seedOtherReminders = (home = kjHome) => {
  writeText(path.join(home, "kj.config.yml"), "");
  writeText(path.join(home, "update-check.json"), JSON.stringify({ latest: "0.0.1", checkedAt: Date.now() }));
  writeText(path.join(home, "node-reminder.json"), JSON.stringify({ shownAt: Date.now() }));
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-act-")));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", "kj-home", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(d, { recursive: true });
  [personalConfig, projectConfig, codexLog] = [path.join(kjHome, "kj.config.yml"), path.join(projectDir, ".karajan", "kj.config.yml"), path.join(tmp, "codex.log")];
  writeText(personalConfig, "");
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\n'\n", { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, "codex"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex 0.146.1"; exit 0; fi\ncase "$*" in *read-only*) ;; *) mkdir -p src && echo "export const out = 1;" >> src/coder-output.js ;; esac\nprintf '%s\\n' "$*" >> "${codexLog}"\nprintf '{"approved":true,"blocking_issues":[],"non_blocking_suggestions":[],"summary":"ok","confidence":0.95}\\n'\n`, { mode: 0o755 });
});
// HU-5645: a kj command that queries the index (kj code here) starts a detached `kj rag index`. Its machine
// lease (<kj-home>/locks/rag-index.json) and its project marker (<project>/.karajan/rag.db.bootstrap) record
// `{ pid, at, command }`. The teardown reads every one of them in tmp with readLease and awaits the lease's own
// stopIndexer on each BEFORE removing tmp, so it never races a child still writing there. stopIndexer signals a
// pid only once ps shows it still running that exact command since `at` (a reused pid is never signalled),
// SIGTERM then SIGKILL, and is true only once the indexer is confirmed gone: a record whose pid is not (or no
// longer) the indexer is skipped unsignalled, and a verified indexer that survives the stop fails the teardown.
// The rmSync retries (HU-5576) only cover the filesystem lag.
const indexerRecords = (dir) => (unlessGone(() => fs.readdirSync(dir, { withFileTypes: true })) ?? []).flatMap((e) => {
  const file = path.join(dir, e.name);
  if (e.isDirectory()) return indexerRecords(file);
  const isRecord = e.name.endsWith(".bootstrap") || (e.name === "rag-index.json" && path.basename(dir) === "locks");
  const record = isRecord ? readLease(file) : null;
  return record ? [record] : [];
});
// stopIndexer sends a signal only after ps verified the pid, so a record it signalled is a verified indexer.
const stopRecordedIndexer = async ({ pid, at, command }) => {
  let signalled = false;
  const kill = (p, sig) => { signalled ||= sig !== 0; return process.kill(p, sig); };
  if (!(await stopIndexer(pid, at, { command, kill })) && signalled) throw new Error(`the detached RAG indexer ${pid} is still running after its stop signalled it`);
};
// One at a time: the lease and the marker usually name the same pid, and the second stop finds it gone.
afterEach(async () => {
  try { for (const record of indexerRecords(tmp)) await stopRecordedIndexer(record); }
  finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
});

describe("kj models accept, dismiss and daily pending notice (HU-5437)", () => {
  it("accept writes coder proposal to every matching tier in personal model_routing.by_provider, kj code uses it, and preserves other keys", () => {
    cache(["gpt-6-luna", "gpt-6.1-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    const base = basePersonal("codex", "claude", "MARKER_CODER_HU5437");
    writeText(personalConfig, yaml.dump(base));
    writeText(projectConfig, PROJECT_YAML);
    expect(runKj(["models", "accept", "codex", "coder", "gpt-6.1-luna"]).code).toBe(0);
    expect(readYaml(personalConfig)).toEqual({ ...base, model_routing: { by_provider: { ...base.model_routing.by_provider, codex: { trivial: "gpt-6.1-luna", simple: "gpt-6.1-luna" } } } });
    expect(fs.readFileSync(projectConfig, "utf8")).toBe(PROJECT_YAML);
    expect(hasProposal(modelsJson().proposals, "codex", "coder", "gpt-6.1-luna")).toBe(false);
    const coded = runKj(["code", "--card", initRepoWithCard("trivial", { redChecked: true }), "--brief", "apply change"]);
    expect([coded.code, fs.readFileSync(codexLog, "utf8")]).toEqual([0, expect.stringContaining("--model gpt-6.1-luna")]);
  });

  it("accept writes reviewer proposal to every matching tier in personal reviewer_model_by_tier, kj review uses it, and fails loudly on unknown proposals", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    const base = basePersonal("claude", "codex", "MARKER_REV_HU5437");
    writeText(personalConfig, yaml.dump(base));
    writeText(projectConfig, PROJECT_YAML);
    expect(runKj(["models", "accept", "codex", "reviewer", "gpt-6.2-terra"]).code).toBe(0);
    expect(readYaml(personalConfig)).toEqual({ ...base, reviewer_model_by_tier: { ...base.reviewer_model_by_tier, codex: { trivial: "gpt-6.2-terra", standard: "gpt-6.2-terra" } } });
    expect(fs.readFileSync(projectConfig, "utf8")).toBe(PROJECT_YAML);
    const { proposals } = modelsJson();
    expect([hasProposal(proposals, "codex", "reviewer", "gpt-6.2-terra"), hasProposal(proposals, "codex", "coder", "gpt-6.2-terra")]).toEqual([false, true]);
    initRepoWithCard("standard");
    const rev = runKj(["review", "--staged", "--no-sonar"]);
    expect([rev.code, fs.readFileSync(codexLog, "utf8")]).toEqual([0, expect.stringContaining("--model gpt-6.2-terra")]);
    const afterYaml = fs.readFileSync(personalConfig, "utf8");
    expect(runKj(["models", "accept", "codex", "reviewer", "gpt-9.9-unknown"]).code).not.toBe(0);
    expect([fs.readFileSync(personalConfig, "utf8"), fs.readFileSync(projectConfig, "utf8")]).toEqual([afterYaml, PROJECT_YAML]);
  });

  it("accept refuses to write a model whose anchor another role aliases, and replaces its own alias leaving the anchored model as is (HU-5460)", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    const shared = "model_routing:\n  by_provider:\n    codex:\n      medium: &m gpt-6.1-terra\nreviewer_model_by_tier:\n  codex:\n    trivial: *m\n";
    writeText(personalConfig, shared);
    const refused = runKj(["models", "accept", "codex", "coder", "gpt-6.2-terra"]);
    expect([refused.code === 0, /YAML anchor/.test(refused.stderr), fs.readFileSync(personalConfig, "utf8")]).toEqual([false, true, shared]);
    expect(runKj(["models", "accept", "codex", "reviewer", "gpt-6.2-terra"]).code).toBe(0);
    expect(readYaml(personalConfig)).toEqual({ model_routing: { by_provider: { codex: { medium: "gpt-6.1-terra" } } }, reviewer_model_by_tier: { codex: { trivial: "gpt-6.2-terra", standard: "gpt-6.2-terra" } } });
  });

  it("dismiss stops proposing that model for that role only, persists in kj home, and touches neither config", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    const personalYaml = "coder: claude\nreviewer: codex\nhu_language: MARKER_DISMISS_HU5437\n";
    writeText(personalConfig, personalYaml);
    writeText(projectConfig, PROJECT_YAML);
    expect(hasProposal(modelsJson().proposals, "codex", "reviewer", "gpt-6.2-terra")).toBe(true);
    const beforeHome = new Set(fs.readdirSync(kjHome));
    expect(runKj(["models", "dismiss", "codex", "reviewer", "gpt-6.2-terra"]).code).toBe(0);
    expect([fs.readFileSync(personalConfig, "utf8"), fs.readFileSync(projectConfig, "utf8")]).toEqual([personalYaml, PROJECT_YAML]);
    expect(fs.readdirSync(kjHome).some((f) => !beforeHome.has(f))).toBe(true);
    const { proposals } = modelsJson();
    expect([hasProposal(proposals, "codex", "reviewer", "gpt-6.2-terra"), hasProposal(proposals, "codex", "coder", "gpt-6.2-terra")]).toEqual([false, true]);
    expect(hasProposal(modelsJson({ cwd: fs.mkdtempSync(path.join(tmp, "other-")) }).proposals, "codex", "reviewer", "gpt-6.2-terra")).toBe(false);
    const freshHome = fs.mkdtempSync(path.join(tmp, "fresh-"));
    writeText(path.join(freshHome, "kj.config.yml"), "");
    expect(hasProposal(modelsJson({ home: freshHome }).proposals, "codex", "reviewer", "gpt-6.2-terra")).toBe(true);
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.3-terra", "gpt-6.2-sol"]);
    expect(hasProposal(modelsJson().proposals, "codex", "reviewer", "gpt-6.3-terra")).toBe(true);
  });

  it("reports pending proposals and retired models on stderr at most once a day, stays silent when none are pending or opted out", () => {
    cache(["gpt-6-luna", "gpt-6.1-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    seedOtherReminders(kjHome);
    expect(runKj(["brief", "--json"], { noUpdateCheck: true }).stderr.trim()).toBe("");
    const first = runKj(["brief", "--json"], { noUpdateCheck: false });
    expect([first.code, Boolean(JSON.parse(first.stdout)), /models/i.test(first.stderr), /propos|pending|gpt-6\.1-luna/i.test(first.stderr)]).toEqual([0, true, true, true]);
    expect(runKj(["brief", "--json"], { noUpdateCheck: false }).stderr.trim()).toBe("");
    const [dismissedHome, retiredHome] = ["home-dismissed", "home-retired"].map((d) => path.join(tmp, d));
    for (const h of [dismissedHome, retiredHome]) seedOtherReminders(h);
    expect(runKj(["models", "dismiss", "codex", "coder", "gpt-6.1-luna"], { home: dismissedHome }).code).toBe(0);
    expect(runKj(["brief", "--json"], { home: dismissedHome, noUpdateCheck: false }).stderr.trim()).toBe("");
    cache(["gpt-6.1-terra", "gpt-6.2-sol"]);
    const retired = runKj(["brief", "--json"], { home: retiredHome, noUpdateCheck: false });
    expect([retired.code, /models/i.test(retired.stderr), /retired|gpt-6-luna/i.test(retired.stderr)]).toEqual([0, true, true]);
    expect(runKj(["brief", "--json"], { home: retiredHome, noUpdateCheck: false }).stderr.trim()).toBe("");
  });
});
