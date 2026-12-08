// HU-5591: every role prompt with the PR atomicity rule states it as kj pr-size judges it:
// code and tests apart, each with its own limit, and atomic meaning one purpose.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../templates", import.meta.url));
const markdown = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return markdown(full);
  return e.name.endsWith(".md") ? [full] : [];
});
const withRule = markdown(path.join(ROOT, "roles")).filter((f) => fs.readFileSync(f, "utf8").includes("## PR atomicity"));

describe("role prompts × the split size rule", () => {
  it("there are role prompts carrying the rule", () => {
    expect(withRule.length).toBeGreaterThan(10);
  });

  it.each(withRule.map((f) => [path.relative(ROOT, f), f]))("%s counts code and tests apart", (_name, file) => {
    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain("**200 net lines of code**");
    expect(text).toContain("**400 net lines of tests**");
    expect(text).toContain("Atomic means one purpose");
    expect(text).toContain("a huge test diff can still hide a weakened test");
    expect(text).not.toContain("Tests count too");
  });

  it("the agent guide states both budgets", () => {
    const guide = fs.readFileSync(path.join(ROOT, "agent-guide", "SKILL.md"), "utf8");
    expect(guide).toMatch(/150 net lines of code per PR, 200 at most/);
    expect(guide).toMatch(/tests apart, up to 400/);
  });
});
