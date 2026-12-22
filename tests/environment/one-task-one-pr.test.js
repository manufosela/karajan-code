// HU-5933 (ADR 0090): AGENTS.md and the templates kj generates it from state one task,
// one PR, with as many commits as needed, and drop large-pr-justified.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installPlaybook, renderPlaybook } from "../../src/environment/playbook.js";
import { installGuidelines } from "../../src/harden/guidelines-engine.js";
import { guidelinesBody } from "../../src/harden/guidelines-templates.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const AGENTS_PATH = resolve(__dirname, "../../AGENTS.md");

describe("AGENTS.md and its kj templates (HU-5933, ADR 0090)", () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kj-agents-one-pr-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("AGENTS.md states one task, one PR, with as many commits as needed, measures CI per commit, and drops large-pr-justified", () => {
    const text = readFileSync(AGENTS_PATH, "utf8");
    expect(text).toMatch(/one task[,\s]+(?:is\s+)?one PR/i);
    expect(text).toMatch(/as many commits as needed/i);
    expect(text).toMatch(/per commit/i);
    expect(text).not.toContain("large-pr-justified");
    expect(text).not.toMatch(/fails any PR over/i);
    expect(text).not.toMatch(/multiple PRs/i);
  });

  it("the playbook template kj generates AGENTS.md from states one task, one PR, with as many commits as needed", async () => {
    const playbook = renderPlaybook({});
    expect(playbook).toMatch(/one task[,\s]+(?:is\s+)?one PR/i);
    expect(playbook).toMatch(/as many commits as needed/i);
    expect(playbook).not.toContain("large-pr-justified");
    expect(playbook).not.toMatch(/atomic PR \(~\d+ net lines/i);

    await installPlaybook({ projectDir: dir });
    const installed = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(installed).toMatch(/one task[,\s]+(?:is\s+)?one PR/i);
    expect(installed).toMatch(/as many commits as needed/i);
    expect(installed).not.toContain("large-pr-justified");
  });

  it("the guidelines template kj generates AGENTS.md from states one task, one PR, with as many commits as needed", () => {
    const guidelines = guidelinesBody("javascript");
    expect(guidelines).toMatch(/one task[,\s]+(?:is\s+)?one PR/i);
    expect(guidelines).toMatch(/as many commits as needed/i);
    expect(guidelines).not.toContain("large-pr-justified");
    expect(guidelines).not.toMatch(/Atomic PRs:.*small \(~150 LOC\)/i);

    installGuidelines({ projectDir: dir });
    const installed = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(installed).toMatch(/one task[,\s]+(?:is\s+)?one PR/i);
    expect(installed).toMatch(/as many commits as needed/i);
    expect(installed).not.toContain("large-pr-justified");
  });
});
