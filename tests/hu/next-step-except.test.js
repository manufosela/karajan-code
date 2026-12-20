// HU-5833 (AC4): when a card is blocked by a case the table does not cover, kj next proposes the literal
// `kj step-except` to the user, never as an agent command.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { nextCommand } from "../../src/commands/next.js";
import { describeNext, formatNext, nextJson } from "../../src/hu/next-command.js";

const CARD_ID = "HU-7";

describe("describeNext for a card blocked by a case the table does not cover (HU-5833)", () => {
  it("proposes the literal kj step-except command to the user, never to the agent", () => {
    const described = describeNext("settled_by_solomon", CARD_ID, {
      blocked: { step: "review", why: "MARKER_UNCOVERED_CASE" },
    });
    expect(described.actor).toBe("user");
    expect(described.command).toBeNull();
    expect(described.user.ref).toContain(`kj step-except --card ${CARD_ID} --step review --why`);
    expect(described.user.why).toContain("MARKER_UNCOVERED_CASE");

    const text = formatNext({ card: CARD_ID, ...described });
    expect(text).toContain("yours, not the agent's");
    expect(text).toContain(`kj step-except --card ${CARD_ID} --step review --why`);

    const json = nextJson({ card: CARD_ID, ...described });
    expect(json.command).toBeNull();
    expect(json.user.ref).toContain(`kj step-except --card ${CARD_ID} --step review --why`);
  });

  it("uses a <step> placeholder when the uncovered case names no step, and still routes it to the user even from merged", () => {
    const noStep = describeNext("rejected_3", CARD_ID, { blocked: { why: "MARKER_NO_STEP_CASE" } });
    expect(noStep.actor).toBe("user");
    expect(noStep.command).toBeNull();
    expect(noStep.user.ref).toContain(`kj step-except --card ${CARD_ID} --step <step> --why`);

    const fromMerged = describeNext("merged", CARD_ID, { blocked: { step: "code", why: "MARKER_MERGED_CASE" } });
    expect(fromMerged.actor).toBe("user");
    expect(fromMerged.command).toBeNull();
    expect(fromMerged.user.ref).toContain(`kj step-except --card ${CARD_ID} --step code --why`);
  });
});

describe("kj next on a real tree when blocked by an uncovered case (HU-5833)", () => {
  let dir;
  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const NO_PR = async () => { throw Object.assign(new Error("gh failed"), { stderr: 'no pull requests found for branch "feat/HU-7"\n' }); };
  const kjNext = async ({ json = false, blocked = null } = {}) => {
    const out = [];
    await nextCommand({ config: { projectDir: dir }, flags: { card: CARD_ID, base: "main", json }, log: (line) => out.push(line), runGh: NO_PR, blocked });
    return out.join("\n");
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-next-except-")));
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/HU-7");
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("prints kj step-except for the user in text and JSON, never as an agent command, and writes nothing", async () => {
    const before = fs.readdirSync(dir, { recursive: true }).filter((p) => !p.startsWith(".git")).sort();
    const blocked = { step: "code", why: "MARKER_TABLE_GAP" };
    const text = await kjNext({ blocked });
    expect(text).toContain("yours, not the agent's");
    expect(text).toContain(`kj step-except --card ${CARD_ID} --step code --why`);

    const json = JSON.parse(await kjNext({ json: true, blocked }));
    expect(json.command).toBeNull();
    expect(json.user.ref).toContain(`kj step-except --card ${CARD_ID} --step code --why`);
    expect(fs.readdirSync(dir, { recursive: true }).filter((p) => !p.startsWith(".git")).sort()).toEqual(before);
  });

  it("does not propose kj step-except when the card is covered by the table", async () => {
    const text = await kjNext();
    expect(text).toContain(`next: kj test --card ${CARD_ID}`);
    expect(text).not.toContain("kj step-except");
  });
});
