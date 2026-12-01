// AB-F 2/2 (KJC-TSK-0655): the CLI. Default NEVER publishes (preview +
// prefilled URL); similar issues block unless --force; --publish requires
// gh and fails actionably without it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportIssueCommand } from "../../src/commands/report-issue.js";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const fetchNone = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
const fetchSimilar = vi.fn().mockResolvedValue({
  ok: true,
  json: async () => [{ number: 12, title: "SEA binary breaks karajan-mcp better-sqlite3", html_url: "u12" }],
});

let dir;
beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = 0;
  dir = mkdtempSync(join(tmpdir(), "kj-report-"));
  vi.stubEnv("KJ_PRIVACY_CONFIG", join(dir, "privacy.yml"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("kj report-issue refuses what must not be public (HU-5205)", () => {
  const SECRETS = {
    "github-token": ["gh", "p_", "a1B2".repeat(9)].join(""),
    "aws-key": ["AK", "IA", "ABCD1234EFGH5678"].join(""),
    "npm-token": ["np", "m_", "a1B2".repeat(9)].join(""),
    jwt: ["ey", "JhbGciOiJI.ey", "JzdWIiOiIx.", "c2lnbmF0dXJl"].join(""),
    "conn-string": ["amqp://svc", ":", "hunter22", "@mq.corp.io/v"].join(""),
    "secret-assignment": ["pass", "word = '", "abc123x", "'"].join(""),
    denylist: "Acme Secret Project",
  };
  const run = async (flags) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchFn = vi.fn();
    const runCmd = vi.fn();
    const res = await reportIssueCommand({ flags: { title: "kj breaks", ...flags }, deps: { fetchFn, runCmd } });
    const out = log.mock.calls.flat().join("\n");
    log.mockRestore();
    expect([fetchFn.mock.calls, runCmd.mock.calls, res.published, process.exitCode]).toEqual([[], [], false, 1]);
    return { res, out };
  };
  beforeEach(() => writeFileSync(process.env.KJ_PRIVACY_CONFIG, "personal: [Acme Secret Project]\n"));

  it.each(Object.entries(SECRETS))("%s: nothing published, no URL, value masked", async (type, value) => {
    for (const publish of [true, false]) {
      const { res, out } = await run({ publish, description: `first line\n++ ${value}` });
      expect(res.blocked).toContainEqual(expect.objectContaining({ type, where: "body line 2" }));
      expect(out).toMatch(/rewrite that text/i);
      expect(out).toContain(`[${type}] body line 2`);
      expect(out).not.toMatch(/issues\/new/);
      expect(out).not.toContain(value);
    }
  });

  it("a conn string whose password is on the denylist is refused", async () => {
    writeFileSync(process.env.KJ_PRIVACY_CONFIG, "personal: [hunter22]\n");
    const { res } = await run({ publish: true, description: SECRETS["conn-string"] });
    expect(res.blocked).toEqual([{ type: "conn-string", where: "body line 1", masked: "hu***22" }]);
  });

  it("--json lists the hits, in the title too, without repeating them", async () => {
    const { res, out } = await run({ json: true, publish: true, title: `kj breaks ${SECRETS["aws-key"]}` });
    expect(JSON.parse(out)).toEqual(res);
    expect(res).toEqual({ published: false, blocked: [{ type: "aws-key", where: "title", masked: "AK***78" }] });
  });

  it("a corrupt privacy.yml fails closed with its message", async () => {
    writeFileSync(process.env.KJ_PRIVACY_CONFIG, "personal: text\n");
    const deps = { fetchFn: vi.fn(), runCmd: vi.fn() };
    await expect(reportIssueCommand({ flags: { title: "kj breaks", publish: true }, deps })).rejects.toThrow(/privacy\.yml.*must be a list/);
    for (const fn of Object.values(deps)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("kj report-issue", () => {
  it("default: preview + prefilled URL, nothing published", async () => {
    const runCmd = vi.fn();
    const res = await reportIssueCommand({
      logger, flags: { title: "Something broke badly", error: "boom at /home/manu/x" },
      deps: { fetchFn: fetchNone, runCmd },
    });
    expect(res.published).toBe(false);
    expect(res.url).toMatch(/issues\/new\?/);
    expect(res.body).not.toMatch(/\/home\/manu/);
    expect(runCmd).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it("similar issues found → blocks with the list (exit 1) unless --force", async () => {
    const res = await reportIssueCommand({
      logger, flags: { title: "SEA binary better-sqlite3 missing karajan-mcp" },
      deps: { fetchFn: fetchSimilar, runCmd: vi.fn() },
    });
    expect(res.published).toBe(false);
    expect(res.similar).toHaveLength(1);
    expect(process.exitCode).toBe(1);

    process.exitCode = 0;
    const forced = await reportIssueCommand({
      logger, flags: { title: "SEA binary better-sqlite3 missing karajan-mcp", force: true },
      deps: { fetchFn: fetchSimilar, runCmd: vi.fn() },
    });
    expect(process.exitCode).toBe(0);
    expect(forced.url).toMatch(/issues\/new/);
  });

  it("--publish creates the issue via gh and returns its URL", async () => {
    const runCmd = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "https://github.com/manufosela/karajan-code/issues/99\n" });
    const res = await reportIssueCommand({
      logger, flags: { title: "Broken thing entirely", publish: true },
      deps: { fetchFn: fetchNone, runCmd },
    });
    expect(res.published).toBe(true);
    expect(res.url).toMatch(/issues\/99/);
    const [bin, args] = runCmd.mock.calls[0];
    expect(bin).toBe("gh");
    expect(args).toEqual(expect.arrayContaining(["issue", "create"]));
  });

  it("--publish without a working gh → actionable error including the manual URL", async () => {
    const runCmd = vi.fn().mockRejectedValue(new Error("gh: not found"));
    const res = await reportIssueCommand({
      logger, flags: { title: "Broken thing entirely", publish: true },
      deps: { fetchFn: fetchNone, runCmd },
    });
    expect(res.published).toBe(false);
    expect(res.url).toMatch(/issues\/new\?/);
    expect(process.exitCode).toBe(1);
  });

  it("missing title → error", async () => {
    await expect(reportIssueCommand({ logger, flags: {}, deps: { fetchFn: fetchNone, runCmd: vi.fn() } }))
      .rejects.toThrow(/--title/);
  });
});
