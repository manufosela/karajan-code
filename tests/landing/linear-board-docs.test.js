import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0188: the guide on Linear as the kj board, in both languages, with placeholders only.
const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const docs = "apps/landing/docs/src/content/docs/";

describe.each(["guides/linear-board.md", "es/guides/linear-board.md"])("the guide %s", (page) => {
  const text = read(`${docs}${page}`);

  it("tells how to turn it on, sign in and out, with the exact callback", () => {
    for (const term of [
      "kj hu backend linear --team ENG",
      "team: TEAM",
      "kj init",
      ".karajan/board.yml",
      "http://localhost:41917/callback",
      "PKCE",
      "LINEAR_CLIENT_ID",
      "kj login linear --client-id <client id>",
      "kj logout linear",
      "LINEAR_API_KEY",
      "linear-credentials.json",
      "kj:hu",
    ]) {
      expect(text, term).toContain(term);
    }
  });

  it("uses placeholders, never a real client id, and no em dashes", () => {
    expect(text).not.toMatch(/client[_ ]id[^\n]*\b[0-9a-f]{24,}\b/i);
    expect(text).not.toMatch(/@(?!acme\.test)[\w-]+\.(com|io|es)\b/);
    expect(text).not.toMatch(/—|&mdash;/);
  });
});

describe("where the guide is linked from", () => {
  it("the docs sidebar, with its Spanish label", () => {
    const config = read("apps/landing/docs/astro.config.mjs");
    expect(config).toContain(
      "{ label: 'Linear as the kj board', slug: 'guides/linear-board', translations: { es: 'Linear como board de kj' } }",
    );
  });

  it.each(["", "es/"])("the board piece and the command reference (%s)", (lang) => {
    expect(read(`${docs}${lang}pieces/board.md`)).toContain(`/docs/${lang}guides/linear-board/`);
    const commands = read(`${docs}${lang}v4/commands.md`);
    expect(commands).toContain("kj login linear");
    expect(commands).toContain(`/docs/${lang}guides/linear-board/`);
  });
});
