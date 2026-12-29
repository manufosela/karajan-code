import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { __test } from "../../src/commands/install-tools.js";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const docs = "apps/landing/docs/src/content/docs/";
const toolNames = { "agent-cli": ["Claude", "Codex"], sonar: ["SonarQube"] };
const linkedBlock = (text, link) => text.split(/\n\s*\n/).find((block) => block.includes(link)) ?? "";

// HU-6244: keep both explanations and their entry points in sync with the installer.
describe.each([
  ["English", "v4/why-whole.md", "/docs/v4/why-whole/"],
  ["Spanish", "es/v4/why-whole.md", "/docs/es/v4/why-whole/"],
])("why Karajan installs whole (%s)", (_language, page, link) => {
  it("names every installed tool and the supporting software", () => {
    const text = read(`${docs}${page}`);
    for (const tool of __test.ALL_TOOLS) {
      for (const name of toolNames[tool] ?? [tool]) expect(text.toLowerCase(), name).toContain(name.toLowerCase());
    }
    for (const name of ["Node.js", "Ollama", "PostgreSQL", "sonar-scanner"]) {
      expect(text.toLowerCase(), name).toContain(name.toLowerCase());
    }
  });

  it("identifies frontend and fullstack as the Lighthouse project types", () => {
    const text = read(`${docs}${page}`);
    expect(text).toMatch(/lighthouse/i);
    expect(text).toMatch(/front[ -]?end/i);
    expect(text).toMatch(/full[ -]?stack/i);
  });

  it("has metadata, names KX, and links to repository discussions", () => {
    const text = read(`${docs}${page}`);
    expect(text).toMatch(/^---\s*\n[\s\S]*?^title:\s*\S/m);
    expect(text).toMatch(/^---\s*\n[\s\S]*?^description:\s*\S/m);
    expect(text).toMatch(/\bKX\b/);
    expect(text).toMatch(/https:\/\/github\.com\/manufosela\/karajan-code\/discussions\b/i);
  });

  it("avoids unmeasured percentages, multipliers, and em dashes", () => {
    const text = read(`${docs}${page}`);
    expect(text).not.toMatch(/\d\s*%/);
    expect(text).not.toMatch(/\b\d+(?:[.,]\d+)?\s*(?:x|times|veces)\b/i);
    expect(text).not.toMatch(/—|&mdash;|&#8212;|&#x2014;/i);
  });

  it("has a sidebar entry", () => {
    expect(read("apps/landing/docs/astro.config.mjs")).toMatch(/(?:slug|link):\s*['"]\/?v4\/why-whole\/?['"]/);
  });

  it.each(page.startsWith("es/") ? [
    [`${docs}es/getting-started/installation.md`, link],
    [`${docs}es/v4/install.mdx`, link],
    ["docs/README.es.md", `https://karajancode.com${link}`],
    ["apps/landing/public/es/index.html", link],
  ] : [
    [`${docs}getting-started/installation.md`, link],
    [`${docs}v4/install.mdx`, link],
    ["README.md", `https://karajancode.com${link}`],
    ["apps/landing/public/index.html", link],
  ])("%s links to its language's page without an em dash in the new text", (path, target) => {
    const block = linkedBlock(read(path), target);
    expect(block).toContain(target);
    expect(block).not.toMatch(/—|&mdash;|&#8212;|&#x2014;/i);
  });
});
