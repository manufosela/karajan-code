import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const adrDir = resolve(root, ".karajan/adrs");
const contractPath = resolve(root, "docs/operating-contract.md");
const contract = () => readFileSync(contractPath, "utf8");
const introduction = () => contract().split(/^## Decision 1:/m)[0];
const newAdrs = () => readdirSync(adrDir).filter((name) => /^0091-.*\.md$/.test(name));
const adr = () => newAdrs().map((name) => readFileSync(resolve(adrDir, name), "utf8")).join("\n");
const section = (text, heading) => text.match(new RegExp(`^## ${heading}[^\\S\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "im"))?.[1] ?? "";

describe("HU-6374: definition and request test", () => {
  it("adds one accepted ADR with the agreed date and existing ADR sections", () => {
    expect(newAdrs()).toHaveLength(1);
    expect(adr()).toMatch(/^# .+/m);
    expect(adr()).toMatch(/^Status:\s*accepted\s*$/im);
    expect(adr()).toMatch(/^Date:\s*2026-12-31\s*$/m);
    expect(adr()).toMatch(/^## Context\s*$/m);
    expect(adr()).toMatch(/^## Decision\s*$/m);
    expect(adr()).toMatch(/^## Consequences\s*$/m);
  });

  it("explains the historical need for a definition in the ADR context", () => {
    const context = section(adr(), "Context");
    expect(context).toMatch(/(?:5\.0[\s\S]{0,180}kj run|kj run[\s\S]{0,180}5\.0)/i);
    expect(context).toMatch(/retir|remov/i);
    expect(context).toMatch(/agent/i);
    expect(context).toMatch(/0087/);
    expect(context).toMatch(/0090/);
    expect(context).toMatch(/defin/i);
  });

  for (const [label, document] of [["ADR decision", () => section(adr(), "Decision")], ["contract introduction", introduction]]) {
    it(`${label} defines governance, agents, and the limits of the guarantee`, () => {
      const text = document();
      expect(text).toMatch(/govern/i);
      expect(text).toMatch(/agents?/i);
      expect(text).toMatch(/method/i);
      expect(text).toMatch(/guid(?:e|es|ance)/i);
      expect(text).toMatch(/tools?/i);
      expect(text).toMatch(/checks?/i);
      expect(text).toMatch(/(?:pass|enforc|gate)/i);
      expect(text).toMatch(/(?:user|people|person)[\s\S]{0,180}agents?/i);
      expect(text).toMatch(/(?:coordinat|orchestrat)/i);
      expect(text).toMatch(/(?:evidence|proof)/i);
      expect(text).toMatch(/process/i);
      expect(text).toMatch(/(?:correct|right|quality)/i);
    });

    it(`${label} gives all three request questions and their outcomes`, () => {
      const text = document();
      expect(text).toMatch(/rules?/i);
      expect(text).toMatch(/information/i);
      expect(text).toMatch(/checks?/i);
      expect(text).toMatch(/(?:person|human)/i);
      expect(text).toMatch(/agents?/i);
      expect(text).toMatch(/(?:same|equivalent)/i);
      expect(text).toMatch(/execution/i);
      expect(text).toMatch(/optional/i);
      expect(text).toMatch(/(?:lack|missing|limitation|capabilit)/i);
      expect(text).toMatch(/(?:taste|preference)/i);
      expect(text).toMatch(/configur/i);
      expect(text).toMatch(/skill/i);
    });
  }

  for (const [label, document] of [["ADR", adr], ["contract introduction", introduction]]) {
    it(`${label} raises conflicting requests before work and states both outcomes`, () => {
      const text = document();
      expect(text).toMatch(/(?:conflict|contradict|against|oppos)/i);
      expect(text).toMatch(/(?:before|prior to)[\s\S]{0,100}(?:work|start|implement)/i);
      expect(text).toMatch(/(?:impli|consequence)/i);
      expect(text).toMatch(/(?:not (?:done|do|implement)|do not|declin|reject)/i);
      expect(text).toMatch(/(?:change|amend|revis)[\s\S]{0,120}defin/i);
      expect(text).toMatch(/(?:both|same places|each place|everywhere)/i);
    });
  }

  it("links the contract introduction to the new ADR using a resolving relative link", () => {
    const links = [...introduction().matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((match) => match[1]);
    const paths = links.filter((link) => !/^(?:[a-z]+:|\/)/i.test(link)).map((link) => resolve(dirname(contractPath), link));
    expect(newAdrs()).toHaveLength(1);
    expect(paths).toContain(resolve(adrDir, newAdrs()[0]));
    expect(paths.some((path) => path === resolve(adrDir, newAdrs()[0]) && existsSync(path))).toBe(true);
  });

});
