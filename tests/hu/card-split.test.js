// HU-6282: cardSplitting and splitWaiting detect when an oversized uncommitted change is split at the index.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardSplitting, splitWaiting } from "../../src/hu/card-split.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const WORKFLOW = "name: budget\non: pull_request\njobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - name: budget\n        run: node kj.js pr-size --limit 200\n";
const lines = (n) => `${Array.from({ length: n }, (_, i) => `MARKER_LINE_${i}`).join("\n")}\n`;

let repo;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-card-split-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\n");
  put("src/seed.js", "export const seed = 0;\n");
  put(".github/workflows/shrink-budget.yml", WORKFLOW);
  git("add", ".gitignore", "src/seed.js", ".github/workflows/shrink-budget.yml");
  git("commit", "-qm", "chore: init");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("cardSplitting", () => {
  it("returns false when there is no work beside staged or nothing is staged", async () => {
    put("src/a.js", lines(250));
    expect(await cardSplitting(repo, ["src/a.js"])).toBe(false);

    git("add", "src/a.js");
    expect(await cardSplitting(repo, [])).toBe(false);
  });

  it("returns false when the size limit does not block or is disabled", async () => {
    put("src/a.js", lines(150));
    git("add", "src/a.js");
    put("src/b.js", lines(120));

    put(".karajan/kj.config.yml", "method_gates:\n  commit_size: warn\n");
    expect(await cardSplitting(repo, ["src/b.js"])).toBe(false);

    git("rm", "-q", ".github/workflows/shrink-budget.yml");
    git("commit", "-qm", "chore: drop workflow");
    put(".karajan/kj.config.yml", "method_gates:\n  commit_size: block\n  commit_size_max: 0\n");
    expect(await cardSplitting(repo, ["src/b.js"])).toBe(false);
  });

  it("returns false when staged itself exceeds the limit or the whole fits within both limits", async () => {
    put("src/a.js", lines(250));
    git("add", "src/a.js");
    put("src/b.js", lines(50));
    expect(await cardSplitting(repo, ["src/b.js"])).toBe(false);

    put("src/a.js", lines(100));
    git("add", "src/a.js");
    expect(await cardSplitting(repo, ["src/b.js"])).toBe(false);
  });

  it("returns true when blocking limit applies, staged fits, and whole exceeds code or test limit", async () => {
    put("src/a.js", lines(150));
    git("add", "src/a.js");
    put("src/b.js", lines(120));
    expect(await cardSplitting(repo, ["src/b.js"])).toBe(true);

    git("rm", "-q", ".github/workflows/shrink-budget.yml");
    git("commit", "-qm", "chore: drop workflow");
    put(".karajan/kj.config.yml", "method_gates:\n  commit_size: block\n");
    put("src/a.js", lines(10));
    git("add", "src/a.js");
    put("src/b.js", lines(10));
    put("tests/a.test.js", lines(250));
    git("add", "tests/a.test.js");
    put("tests/b.test.js", lines(200));
    expect(await cardSplitting(repo, ["src/b.js", "tests/b.test.js"])).toBe(true);
  });
});

describe("splitWaiting", () => {
  it("returns outside only for code_written when cardSplitting is true, else null", async () => {
    put("src/a.js", lines(150));
    git("add", "src/a.js");
    put("src/b.js", lines(120));

    expect(await splitWaiting(repo, "approved", ["src/b.js"])).toBeNull();
    expect(await splitWaiting(repo, "rejected_1", ["src/b.js"])).toBeNull();
    expect(await splitWaiting(repo, "code_written", ["src/b.js"])).toEqual(["src/b.js"]);

    put("src/b.js", lines(20));
    expect(await splitWaiting(repo, "code_written", ["src/b.js"])).toBeNull();
  });
});
