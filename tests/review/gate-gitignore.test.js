// KJC-TSK-0646: `kj review --install-gate` must leave the v4 contract
// TRACKABLE. Three field reproductions: a `.karajan/` dir-exclude in
// .gitignore silently keeps the marker and hooks out of git (git cannot
// re-include children of an excluded directory), so teammates never
// inherit the gate. install-gate now rewrites the pattern itself.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CONTRACT_BLOCK, ensureGateTrackable } from "../../src/review/gate-gitignore.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gi-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function ignored(relPath) {
  // git check-ignore exits 0 when the path IS ignored, 1 when it is not.
  try { execFileSync("git", ["check-ignore", "-q", relPath], { cwd: dir }); return true; } catch { return false; }
}

describe("ensureGateTrackable", () => {
  it("rewrites a dir-exclude `.karajan/` so the contract is trackable", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n.karajan/\n*.log\n");
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(true);
    expect(ignored(".karajan/review-gate")).toBe(false);
    expect(ignored(".karajan/hooks/pre-commit")).toBe(false);
    expect(ignored(".karajan/reviews/x.json")).toBe(true); // volatile stays ignored
    const text = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(text).toContain("node_modules/"); // rest of the file untouched
    expect(text).toContain("*.log");
  });

  it("no .karajan mention → nothing to do", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), "dist/\n");
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("dist/\n");
  });

  it("idempotent: a second run changes nothing", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\n");
    await ensureGateTrackable(dir);
    const once = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe(once);
  });

  // HU-5556 (ADR 0077): retiring the config re-include never leaves the config committable.
  it("HU-5556: with no .karajan root exclude, the retired config re-include becomes its exclude", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), "dist/\r\n!.karajan/kj.config.yml\r\n*.log\r\n");
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("dist/\r\n.karajan/kj.config.yml\r\n*.log\r\n");
    expect(ignored(".karajan/kj.config.yml")).toBe(true);
    expect((await ensureGateTrackable(dir)).changed).toBe(false);
  });

  it("no .gitignore at all → nothing to do", async () => {
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(false);
  });

  it("duplicate root excludes later in the file are removed (last match wins in gitignore)", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\ndist/\n.karajan/*\n");
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(true);
    expect(ignored(".karajan/review-gate")).toBe(false);
    expect(ignored(".karajan/hooks/pre-commit")).toBe(false);
    const text = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(text.match(/^\.karajan\/\*$/gm)).toHaveLength(1);
    expect(text).toContain("dist/");
  });

  it("a partial hand-written contract is completed, not silently accepted", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/*\n!.karajan/review-gate\n");
    const res = await ensureGateTrackable(dir);
    expect(res.changed).toBe(true);
    expect(ignored(".karajan/hooks/pre-commit")).toBe(false);
    // exactly one coherent block — no duplicated re-includes
    const text = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(text.match(/!\.karajan\/review-gate/g)).toHaveLength(1);
  });

  // ADR 0032: a block written before it is completed, so the team's rules, plans and atril
  // config travel, while what is personal stays ignored.
  it("a block from before ADR 0032 now tracks the team's rules and atril config", async () => {
    const before = CONTRACT_BLOCK.filter((l) => !/coder-rules|review-rules|atril/.test(l));
    fs.writeFileSync(path.join(dir, ".gitignore"), `${before.join("\n")}\n`);
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    for (const shared of [".karajan/coder-rules.md", ".karajan/review-rules.md", ".karajan/atril.json", ".karajan-shared/plans/p.json"]) {
      expect(ignored(shared), shared).toBe(false);
    }
    expect(ignored(".karajan/plans/p.json")).toBe(true);
    expect(ignored(".karajan/kj.config.local.yml")).toBe(true);
    expect(ignored(".karajan/rag.db")).toBe(true);
  });

  // Older kj wrote bare `review-rules.md` / `coder-rules.md` lines after the block; the last match
  // wins in gitignore, so they silently undid the re-include. Only those exact lines go.
  it("drops the bare rules lines an older kj wrote, which would shadow the re-include", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), `${CONTRACT_BLOCK.join("\n")}\nkj.config.yml\nreview-rules.md\ncoder-rules.md\n`);
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    expect(ignored(".karajan/review-rules.md")).toBe(false);
    expect(ignored(".karajan/coder-rules.md")).toBe(false);
    expect(ignored(".karajan/kj.config.yml")).toBe(true);
    expect((await ensureGateTrackable(dir)).changed).toBe(false);
  });

  it("keeps a bare rules line placed before the block: it shadows nothing and may be the user's", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), `review-rules.md\n${CONTRACT_BLOCK.join("\n")}\n`);
    expect((await ensureGateTrackable(dir)).changed).toBe(false);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8").startsWith("review-rules.md\n")).toBe(true);
    expect(ignored(".karajan/review-rules.md")).toBe(false);
  });

  it("keeps a user's line that its own re-include already overrode, moved ahead of the block", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/*\nreview-rules.md\n!.karajan/review-rules.md\n");
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    const text = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    expect(text.match(/^review-rules\.md$/gm)).toHaveLength(1);
    expect(text.indexOf("review-rules.md\n")).toBeLessThan(text.indexOf(".karajan/*"));
    expect(ignored(".karajan/review-rules.md")).toBe(false);
    expect((await ensureGateTrackable(dir)).changed).toBe(false);
  });

  // KJC-BUG-0269: the policy is what CI evaluates, and its anchor and the signers
  // roll are what CI verifies. Left out of the block, a new project kept them
  // out of git without a word, and every clone ran with no policy at all.
  it("the policy, its anchor and the signers roll travel with the repo too", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\n");
    await ensureGateTrackable(dir);
    for (const file of ["policy.yml", "policy-anchor.json", "supervisor-signers.json", "supervisor-provenance.json", "security-level.json"]) {
      expect(ignored(`.karajan/${file}`), file).toBe(false);
    }
    // what is local stays local: decisions, exceptions, the phone's own key, and the
    // rules compiled from the user's private MD files (ADR 0017)
    for (const file of ["policy-decisions.jsonl", "policy-exceptions.jsonl", "supervisor-phone.json", "rules.local.yml"]) {
      expect(ignored(`.karajan/${file}`), file).toBe(true);
    }
  });

  it("KJC-TSK-0947: the compiled rules travel with the repo, like the hooks", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\n");
    await ensureGateTrackable(dir);
    expect(ignored(".karajan/rules.yml")).toBe(false);
    expect(ignored(".karajan/rag.db")).toBe(true);
  });
});

// KJC-BUG-0123 (issue #1268, Jorge via kj report-issue): kj init wrote no
// .karajan entries at all; autoInit wrote a bare `.karajan/` dir-exclude
// that breaks gate trackability. Both now share this single source.
// KJC-BUG-0296 (#1989): the host agent's runtime locks never travel; its settings do.
describe("agent runtime locks in the contract block", () => {
  it("ignores .claude/*.lock and keeps .claude/settings.json trackable", async () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\n");
    await ensureGateTrackable(dir);
    expect(ignored(".claude/scheduled_tasks.lock")).toBe(true);
    expect(ignored(".claude/settings.json")).toBe(false);
  });
});

// KJC-BUG-0525 (#3622): a repo that re-includes the harness dir still keeps the
// runtime state kj writes there out of git; the guards themselves stay visible.
describe("runtime state in a re-included harness dir", () => {
  const touch = (rel) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), "");
  };
  const STATE_IGNORED = { state: true, trace: true, guard: false };
  const harnessIgnores = () => {
    for (const rel of [".karajan/harness/sentinel-state.json", ".karajan/harness/cards.jsonl", ".karajan/harness/stop.mjs"]) touch(rel);
    return {
      state: ignored(".karajan/harness/sentinel-state.json"),
      trace: ignored(".karajan/harness/cards.jsonl"),
      guard: ignored(".karajan/harness/stop.mjs"),
    };
  };

  // The reported shape: `.karajan/*`, the person's re-include, then the rest of the block.
  // (A second `.karajan/*` after the re-include would exclude the whole dir again.)
  it("ignores the state when the re-include sits before the block's state lines", () => {
    const lines = CONTRACT_BLOCK.toSpliced(CONTRACT_BLOCK.indexOf(".karajan/*") + 1, 0, "!.karajan/harness/");
    fs.writeFileSync(path.join(dir, ".gitignore"), `${lines.join("\n")}\n`);
    expect(harnessIgnores()).toEqual(STATE_IGNORED);
  });

  it("ignores the state when the re-include sits after the block", () => {
    fs.writeFileSync(path.join(dir, ".gitignore"), `${CONTRACT_BLOCK.join("\n")}\n!.karajan/harness/\n`);
    expect(harnessIgnores()).toEqual(STATE_IGNORED);
  });

  it("an older block without the state lines is completed", async () => {
    const before = CONTRACT_BLOCK.filter((l) => !l.startsWith(".karajan/harness/"));
    fs.writeFileSync(path.join(dir, ".gitignore"), `${before.join("\n")}\n!.karajan/harness/\n`);
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    expect(harnessIgnores()).toEqual(STATE_IGNORED);
    expect((await ensureGateTrackable(dir)).changed).toBe(false);
  });
});

describe("ensureContractBlockPresent", () => {
  it("appends the canonical block to a gitignore with no .karajan mention", async () => {
    const { ensureContractBlockPresent } = await import("../../src/review/gate-gitignore.js");
    fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
    const res = await ensureContractBlockPresent(dir);
    expect(res.changed).toBe(true);
    // verdicts stay local; the contract stays trackable
    fs.mkdirSync(path.join(dir, ".karajan", "hooks"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".karajan", "reviews"), { recursive: true });
    expect(ignored(".karajan/reviews/abc.json")).toBe(true);
    expect(ignored(".karajan/review-gate")).toBe(false);
    expect(ignored(".karajan/hooks/pre-commit")).toBe(false);
    expect(ignored(".karajan/adrs/0001-x.md")).toBe(false);
    expect(ignored("node_modules/x.js")).toBe(true); // untouched
  });

  it("creates the gitignore when none exists", async () => {
    const { ensureContractBlockPresent } = await import("../../src/review/gate-gitignore.js");
    const res = await ensureContractBlockPresent(dir);
    expect(res.changed).toBe(true);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toMatch(/\.karajan\/\*/);
  });

  it("is a no-op when .karajan is already mentioned (legacy files go through ensureGateTrackable)", async () => {
    const { ensureContractBlockPresent } = await import("../../src/review/gate-gitignore.js");
    fs.writeFileSync(path.join(dir, ".gitignore"), ".karajan/\n");
    expect((await ensureContractBlockPresent(dir)).changed).toBe(false);
    // ...and ensureGateTrackable is the one that repairs that legacy exclude
    expect((await ensureGateTrackable(dir)).changed).toBe(true);
    expect(ignored(".karajan/review-gate")).toBe(false);
  });
});
