import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
// HU-5832 (ADR 0087): kj code --retry reads what it answers from the recorded rejection
// (or an unresolved GitHub PR finding), never letting --task-file replace it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD_ID = "HU-7";
const BRANCH = "feat/HU-7-retry";
const CARD_TITLE = "MARKER_CARD_TITLE_HU5832";
const TEST_PATH = "tests/feature.test.js";
const CODE_PATH = "src/feature.js";
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED_HU5832', () => { expect(false).toBe(true); });\n";
const CODE_BODY = [
  "export function compute(value, divisor) {",
  "  const text = value.trim();",
  "  const item = text[0];",
  "  return item.length / divisor;",
  "}",
  "",
].join("\n");
const PR_URL = "https://github.com/acme/app/pull/42";
const CODEX_LINK = `${PR_URL}#discussion_r9001`;
const card = {
  huId: CARD_ID,
  title: CARD_TITLE,
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC_HU5832" }],
  external: false,
  tier: "trivial",
  coderModel: null,
};

let repo, extraDir, fakeBin, fixturePath, logger, runTask, savedPath, savedFixture, exitBefore;
const makeConfig = () => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});

vi.mock("../../src/cli/_shared.js", () => ({
  withConfig: (_v, _name, _flags, fn) => fn({ config: makeConfig(), logger }),
}));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ registerPipeline }, { createAgent }, { buildCoderPrompt }, { resolveCardContext }, { saveVerdict }] = await Promise.all([
  import("../../src/cli/register-pipeline.js"),
  import("../../src/agents/index.js"),
  import("../../src/prompts/coder.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/review/verdict-store.js"),
]);

const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const fixture = JSON.parse(readFileSync(process.env.KJ_TEST_GH_FIXTURE, "utf8"));
const jqOf = (argv) => {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--jq" || argv[i] === "-q") return argv[i + 1] ?? null;
    if (argv[i].startsWith("--jq=")) return argv[i].slice("--jq=".length);
    if (argv[i].startsWith("-q=")) return argv[i].slice("-q=".length);
  }
  return null;
};
const emit = (data) => {
  const expr = jqOf(args);
  const raw = JSON.stringify(data);
  process.stdout.write(expr ? execFileSync("jq", ["-cr", expr], { input: raw, encoding: "utf8" }) : raw + "\\n");
};

if (args[0] === "pr" && args[1] === "view") {
  if (!fixture.pr) {
    process.stderr.write("no pull requests found for branch\\n");
    process.exit(1);
  }
  const idx = args.indexOf("--json");
  if (idx >= 0 && args[idx + 1]) {
    const fields = args[idx + 1].split(",");
    emit(Object.fromEntries(fields.filter((f) => f in fixture.pr).map((f) => [f, fixture.pr[f]])));
  } else {
    emit(fixture.pr);
  }
  process.exit(0);
}
if (args[0] === "api" && args.includes("graphql")) {
  const pr = fixture.pr ?? { number: 42, state: "OPEN", url: "${PR_URL}", author: { login: "alice", __typename: "User" } };
  emit({
    data: {
      repository: {
        pullRequest: {
          number: pr.number,
          url: pr.url,
          state: pr.state,
          author: pr.author,
          comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: fixture.threads ?? [] },
        },
      },
    },
  });
  process.exit(0);
}
process.stderr.write("unexpected gh call: " + args.join(" ") + "\\n");
process.exit(1);
`;

const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });

const writeContract = () => {
  put(TEST_PATH, TEST_BODY);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
    ranBy: "agy",
    files: [{ path: TEST_PATH, sha256: sha(TEST_BODY) }],
    red: "verified",
    at: "2026-12-19T00:00:00.000Z",
  }));
};

const stageRejectedWork = async (issues) => {
  writeContract();
  put(CODE_PATH, CODE_BODY);
  git("add", TEST_PATH, CODE_PATH);
  await saveVerdict(repo, git("diff", "--cached"), { branch: BRANCH, verdict: "rejected", reviewer: "codex", issues });
};

const setupOpenPr = (threads) => {
  writeContract();
  put(CODE_PATH, CODE_BODY);
  git("add", TEST_PATH, CODE_PATH);
  git("commit", "-qm", "feat: implement feature");
  git("remote", "add", "origin", "https://github.com/acme/app.git");
  const head = git("rev-parse", "HEAD").trim();
  writeFileSync(fixturePath, JSON.stringify({
    pr: { number: 42, state: "OPEN", url: PR_URL, headRefOid: head, headRefName: BRANCH, baseRefName: "main", author: { login: "alice", __typename: "User" } },
    threads,
  }));
};

const makeThread = ({ id, isResolved = false, isOutdated = false, path = CODE_PATH, line = 3, login = "chatgpt-codex-connector", typename = "Bot", body, url }) => ({
  id,
  isResolved,
  isOutdated,
  path,
  line,
  originalLine: line,
  comments: { nodes: [{ author: { login, __typename: typename }, body, url }] },
});

const markdownSections = (text) => String(text)
  .split(/^(?=#{2,3}\s+)/m)
  .map((raw) => raw.trim())
  .filter(Boolean)
  .map((raw) => {
    const [heading, ...rest] = raw.split("\n");
    return { heading, body: rest.join("\n").trim(), raw };
  });

const runCodeSafely = async (...args) => {
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerPipeline(program, { pkgVersion: "0.0.0-test" });
  try {
    await program.parseAsync(["node", "kj", "code", ...args]);
    return { ok: process.exitCode !== 1, exitCode: process.exitCode ?? 0 };
  } catch (error) {
    return { ok: false, error };
  }
};

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  savedPath = process.env.PATH;
  savedFixture = process.env.KJ_TEST_GH_FIXTURE;
  vi.clearAllMocks();
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-retry-recorded-")));
  extraDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-retry-extra-")));
  fakeBin = realpathSync(mkdtempSync(join(tmpdir(), "kj-retry-ghbin-")));
  fixturePath = join(extraDir, "gh-fixture.json");
  writeFileSync(join(fakeBin, "gh"), FAKE_GH);
  chmodSync(join(fakeBin, "gh"), 0o755);
  writeFileSync(fixturePath, JSON.stringify({ pr: null, threads: [] }));
  process.env.PATH = `${fakeBin}${delimiter}${savedPath}`;
  process.env.KJ_TEST_GH_FIXTURE = fixturePath;
  logger = createNoopLoggerWithContext();
  runTask = vi.fn(async () => { put("src/coder-output.js", `export const out = ${runTask.mock.calls.length};\n`); return { ok: true, output: "done", exitCode: 0 }; });
  createAgent.mockReturnValue({ runTask });
  resolveCardContext.mockImplementation(async ({ ref }) => (ref ? card : null));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("src/base.js", "export const MARKER_BASE_HU5832 = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
});

afterEach(() => {
  process.exitCode = exitBefore;
  process.env.PATH = savedPath;
  if (savedFixture === undefined) delete process.env.KJ_TEST_GH_FIXTURE;
  else process.env.KJ_TEST_GH_FIXTURE = savedFixture;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(extraDir, { recursive: true, force: true });
  rmSync(fakeBin, { recursive: true, force: true });
});

describe("kj code --retry reads from the recorded rejection (HU-5832)", () => {
  it("gives the coder the recorded findings with file and line when --retry runs without --task-file", async () => {
    await stageRejectedWork([
      { id: "R-1", severity: "high", file: CODE_PATH, line: 2, description: "MARKER_FINDING_LINE2_HU5832 null dereference", suggested_fix: "MARKER_FIX_LINE2_HU5832 guard value" },
      { id: "R-2", severity: "medium", file: CODE_PATH, line: 4, description: "MARKER_FINDING_LINE4_HU5832 unchecked zero divisor", suggested_fix: "MARKER_FIX_LINE4_HU5832 check divisor" },
    ]);

    const outcome = await runCodeSafely("--card", CARD_ID, "--retry");
    expect(outcome.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.opus, effort: "max" });
    const sent = buildCoderPrompt.mock.calls.at(-1)[0].task;
    expect(sent).toContain(`${CODE_PATH}:2`);
    expect(sent).toContain("MARKER_FINDING_LINE2_HU5832 null dereference");
    expect(sent).toContain("MARKER_FIX_LINE2_HU5832 guard value");
    expect(sent).toContain(`${CODE_PATH}:4`);
    expect(sent).toContain("MARKER_FINDING_LINE4_HU5832 unchecked zero divisor");
    expect(sent).toContain("MARKER_FIX_LINE4_HU5832 check divisor");
    expect(sent).toContain("codex");
  });

  it("passes --task-file only as a marked agent's note and never replaces the recorded findings", async () => {
    await stageRejectedWork([
      { id: "R-1", severity: "high", file: CODE_PATH, line: 2, description: "MARKER_RECORDED_FINDING_HU5832 missing guard", suggested_fix: "MARKER_RECORDED_FIX_HU5832 validate value" },
    ]);
    const noteFile = join(extraDir, "agent-note.md");
    writeFileSync(noteFile, "MARKER_AGENT_NOTE_HU5832 keep compute pure and preserve exports\n");

    const outcome = await runCodeSafely("--card", CARD_ID, "--retry", "--task-file", noteFile);
    expect(outcome.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    const sent = buildCoderPrompt.mock.calls.at(-1)[0].task;
    const sections = markdownSections(sent);
    const findingSections = sections.filter((s) => s.raw.includes("MARKER_RECORDED_FINDING_HU5832"));
    const noteSections = sections.filter((s) => s.raw.includes("MARKER_AGENT_NOTE_HU5832"));
    const taskSection = sections.find((s) => /^#{2,3}\s+Task\b/i.test(s.heading));

    expect(findingSections).toHaveLength(1);
    expect(findingSections[0].raw).toContain(`${CODE_PATH}:2`);
    expect(findingSections[0].raw).toContain("MARKER_RECORDED_FIX_HU5832 validate value");
    expect(findingSections[0].raw).not.toContain("MARKER_AGENT_NOTE_HU5832");
    expect(noteSections).toHaveLength(1);
    expect(noteSections[0].heading).toMatch(/agent['’]?s?\s+note|note\s+(?:from|by)\s+(?:the\s+)?agent/i);
    expect(noteSections[0].raw).not.toContain("MARKER_RECORDED_FINDING_HU5832");
    expect(taskSection?.raw ?? "").not.toContain("MARKER_AGENT_NOTE_HU5832");
    expect(sent).toContain(CARD_TITLE);
  });

  it("delivers an unresolved GitHub finding from Codex on the PR as written with its link", async () => {
    setupOpenPr([
      makeThread({
        id: "PRRT_1",
        line: 3,
        body: "MARKER_CODEX_PR_FINDING_HU5832 guard against empty string\nMARKER_CODEX_PR_DETAIL_HU5832 return null when text is empty",
        url: CODEX_LINK,
      }),
      makeThread({ id: "PRRT_2", isResolved: true, line: 1, body: "MARKER_RESOLVED_PR_FINDING_HU5832 already addressed", url: `${PR_URL}#discussion_r9002` }),
      makeThread({ id: "PRRT_3", isOutdated: true, line: 2, body: "MARKER_OUTDATED_PR_FINDING_HU5832 stale line", url: `${PR_URL}#discussion_r9003` }),
      makeThread({ id: "PRRT_4", line: 4, login: "alice", typename: "User", body: "MARKER_AUTHOR_OWN_COMMENT_HU5832 self note", url: `${PR_URL}#discussion_r9004` }),
    ]);

    const outcome = await runCodeSafely("--card", CARD_ID, "--retry");
    expect(outcome.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(createAgent.mock.calls.at(-1)[1].roles.coder).toMatchObject({ model: CLAUDE_NEWEST.opus, effort: "max" });
    const sent = buildCoderPrompt.mock.calls.at(-1)[0].task;
    expect(sent).toContain(`${CODE_PATH}:3`);
    expect(sent).toContain("MARKER_CODEX_PR_FINDING_HU5832 guard against empty string");
    expect(sent).toContain("MARKER_CODEX_PR_DETAIL_HU5832 return null when text is empty");
    expect(sent).toContain(CODEX_LINK);
    expect(sent).not.toContain("MARKER_RESOLVED_PR_FINDING_HU5832");
    expect(sent).not.toContain("MARKER_OUTDATED_PR_FINDING_HU5832");
    expect(sent).not.toContain("MARKER_AUTHOR_OWN_COMMENT_HU5832");
  });

  it("keeps an unresolved GitHub finding intact when --task-file is also passed, marking the file only as the agent's note", async () => {
    setupOpenPr([
      makeThread({
        id: "PRRT_1",
        line: 3,
        body: "MARKER_CODEX_PR_FINDING_HU5832 guard against empty string",
        url: CODEX_LINK,
      }),
    ]);
    const noteFile = join(extraDir, "pr-note.md");
    writeFileSync(noteFile, "MARKER_PR_AGENT_NOTE_HU5832 keep existing return shape for non-empty input\n");

    const outcome = await runCodeSafely("--card", CARD_ID, "--retry", "--task-file", noteFile);
    expect(outcome.ok).toBe(true);
    expect(runTask).toHaveBeenCalledTimes(1);
    const sent = buildCoderPrompt.mock.calls.at(-1)[0].task;
    const sections = markdownSections(sent);
    const findingSections = sections.filter((s) => s.raw.includes("MARKER_CODEX_PR_FINDING_HU5832"));
    const noteSections = sections.filter((s) => s.raw.includes("MARKER_PR_AGENT_NOTE_HU5832"));
    const taskSection = sections.find((s) => /^#{2,3}\s+Task\b/i.test(s.heading));

    expect(findingSections).toHaveLength(1);
    expect(findingSections[0].raw).toContain(`${CODE_PATH}:3`);
    expect(findingSections[0].raw).toContain(CODEX_LINK);
    expect(findingSections[0].raw).not.toContain("MARKER_PR_AGENT_NOTE_HU5832");
    expect(noteSections).toHaveLength(1);
    expect(noteSections[0].heading).toMatch(/agent['’]?s?\s+note|note\s+(?:from|by)\s+(?:the\s+)?agent/i);
    expect(noteSections[0].raw).not.toContain("MARKER_CODEX_PR_FINDING_HU5832");
    expect(taskSection?.raw ?? "").not.toContain("MARKER_PR_AGENT_NOTE_HU5832");
  });

  it("refuses --retry without --task-file when the open PR has no unresolved findings", async () => {
    setupOpenPr([
      makeThread({ id: "PRRT_2", isResolved: true, line: 1, body: "MARKER_RESOLVED_ONLY_HU5832", url: `${PR_URL}#discussion_r9002` }),
    ]);

    const outcome = await runCodeSafely("--card", CARD_ID, "--retry");
    expect(outcome.ok).toBe(false);
    expect(createAgent).not.toHaveBeenCalled();
  });
});
