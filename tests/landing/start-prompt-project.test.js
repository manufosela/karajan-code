import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// HU-9: Karajan is activated per project, and the prompt people copy has to say so.
describe("the home page prompt names the project", () => {
  it.each([
    ["apps/landing/public/index.html", "Set up Karajan in this project"],
    ["apps/landing/public/es/index.html", "Instala Karajan en este proyecto"],
  ])("%s", (page, opening) => {
    const html = readFileSync(page, "utf8");
    const prompts = [...html.matchAll(/<code id="prompt-text(?:-start)?">([^<]+)<\/code>/g)].map(([, text]) => text);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt.startsWith(opening), prompt).toBe(true);
  });
});
