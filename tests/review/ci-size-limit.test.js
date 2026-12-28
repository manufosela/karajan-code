import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shrinkBudgetWorkflowFor } from "../../src/harden/workflow-templates.js";
import { ciSizeLimit } from "../../src/review/ci-size-limit.js";
import { biggestFiles } from "../../src/review/loc-budget.js";

const workflowFile = ".github/workflows/shrink-budget.yml";
const workflow = (script, env = "") => `name: budget\non: pull_request\n${env}jobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n${script.split("\n").map((line) => `          ${line}`).join("\n")}\n`;

describe("CI size limit discovery", () => {
  let dir;
  const put = (file, body) => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-ci-size-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it.each([
    ["repository", workflowFile, fs.readFileSync(new URL("../../.github/workflows/shrink-budget.yml", import.meta.url), "utf8"), null],
    ["template", ".github/workflows/kj-shrink-budget.yml", shrinkBudgetWorkflowFor("5.62.0"), 200],
    ["job environment", workflowFile, workflow("kj pr-size").replace("    steps:", '    env:\n      LOC_LIMIT: "300"\n    steps:'), 300],
    ["expression", workflowFile, workflow("kj pr-size").replace("    steps:", "    env:\n      LOC_LIMIT: ${{ vars.LOC_LIMIT }}\n    steps:"), null],
  ])("reads the %s workflow", (_name, file, body, limit) => {
    put(file, body);
    expect(ciSizeLimit(dir, () => {})).toEqual({ file, limit });
  });

  it.each([
    ["no workflows folder", null, null],
    ["known name without pr-size", workflowFile, workflow("echo hello")],
    ["other name", ".github/workflows/budget.yml", workflow("kj pr-size")],
  ])("ignores %s", (_name, file, body) => {
    if (file) put(file, body);
    expect(ciSizeLimit(dir, () => {})).toBeNull();
  });

  it("reports an invalid workflow once by name", () => {
    const notes = [];
    put(workflowFile, "jobs: [broken\n");
    expect(ciSizeLimit(dir, (note) => notes.push(note))).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(workflowFile);
  });

  it("continues to the other known workflow after an invalid one", () => {
    const invalid = ".github/workflows/kj-shrink-budget.yml";
    const notes = [];
    put(invalid, "jobs: [broken\n");
    put(workflowFile, workflow("kj pr-size"));
    expect(ciSizeLimit(dir, (note) => notes.push(note))).toEqual({ file: workflowFile, limit: null });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(invalid);
  });
});

describe("largest budgeted files", () => {
  it("returns at most three positive net files in descending order, excluding generated files", () => {
    const numstat = ["10\t0\tsrc/small.js", "50\t0\tsrc/generated.js", "20\t0\tsrc/large.js", "15\t0\ttests/middle.test.js", "2\t2\tsrc/unchanged.js", "5\t0\tsrc/extra.js"].join("\n");
    expect(biggestFiles(numstat, undefined, new Set(["src/generated.js"]))).toEqual([
      { file: "src/large.js", net: 20 },
      { file: "tests/middle.test.js", net: 15 },
      { file: "src/small.js", net: 10 },
    ]);
  });
});
