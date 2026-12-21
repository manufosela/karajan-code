import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { T, SLOTS } from "../../apps/landing/public/film/timeline.js";

// KJL-TSK-0146: the 5.0 landing in English and Spanish shares the film, the CSS
// and the page script. Firebase caches .js and .css as immutable, so every module
// the film loads must go through the import map with the release's ?v=.
const publicDir = new URL("../../apps/landing/public/", import.meta.url);
const pages = { en: "index.html", es: "es/index.html" };
const read = (path) => readFileSync(new URL(path, publicDir), "utf8");
// The modules the pages load: film/ and its pieces (film/family/ only feeds the portrait bench).
const filmModules = readdirSync(new URL("film/", publicDir), { recursive: true })
  .filter((f) => f.endsWith(".js") && !f.startsWith("family/"));
// Both languages sort the crates the same way; English is the reference.
const enKinds = read(pages.en).match(/data-kinds="([^"]+)"/)?.[1].split("|");
const css = read("css/landing.css");

describe.each(Object.entries(pages))("landing page (%s)", (lang, path) => {
  const html = read(path);
  const version = html.match(/\/film\/main\.js\?v=([\d.]+)/)?.[1];
  const importMap = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;

  it("declares its language", () => {
    expect(html).toContain(`<html lang="${lang}">`);
  });

  it("versions every film module, the page script and the CSS with the same release", () => {
    expect(version).toBeTruthy();
    for (const file of filmModules.filter((f) => f !== "main.js")) {
      expect(importMap[`/film/${file}`]).toBe(`/film/${file}?v=${version}`);
    }
    expect(html).toContain(`/js/page.js?v=${version}`);
    expect(html).toContain(`/css/landing.css?v=${version}`);
    expect(importMap.three).toMatch(/^\/lib\/three\.min\.js\?v=/);
  });

  it("gives the film one caption per beat, in order and inside the film", () => {
    const captions = [...html.matchAll(/<li data-from="([\d.]+)" data-to="([\d.]+)">[^<]+<\/li>/g)].map(([, a, b]) => [+a, +b]);
    expect(captions).toHaveLength(6);
    captions.forEach(([from, to], i) => {
      expect(from).toBeLessThan(to);
      expect(to).toBeLessThan(T.end);
      if (i > 0) expect(from).toBeGreaterThanOrEqual(captions[i - 1][1]);
    });
  });

  it("labels one crate per slot on the staff", () => {
    expect(html.match(/data-tools="([^"]+)"/)[1].split("|")).toHaveLength(SLOTS.length);
  });

  // KJL-TSK-0170: under the film, the same cast in the same order, colour and name.
  it("sorts every piece into the method or the tools, and shows the film's cast below it", () => {
    const kinds = html.match(/data-kinds="([^"]+)"/)[1].split("|");
    expect(kinds).toEqual(enKinds);
    expect(kinds).toHaveLength(SLOTS.length);
    expect(new Set(kinds)).toEqual(new Set(["method", "tool"]));
    const cast = html.match(/<ol class="cast">([\s\S]*?)<\/ol>/)[1];
    expect([...cast.matchAll(/<li class="reveal" data-kind="(\w+)">/g)].map(([, kind]) => kind)).toEqual(kinds);
    expect([...cast.matchAll(/<b>([^<]+)<\/b>/g)].map(([, name]) => name)).toEqual(html.match(/data-tools="([^"]+)"/)[1].split("|"));
    expect(html.match(/data-tools="([^"]+)"/)[1]).not.toContain(html.match(/data-new-tool="([^"]+)"/)[1]);
  });

  it("drops the text list of pieces that the cast replaced", () => {
    expect(html).not.toContain('class="pieces');
  });

  // KJL-TSK-0171: the page ends where a convinced visitor can start, on any screen.
  it("closes with the same prompt to start, with a button that copies it", () => {
    const start = html.match(/<section class="band start" id="start">[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(start).toContain(html.match(/<code id="prompt-text">([^<]+)<\/code>/)[1]);
    for (const [, target] of html.matchAll(/data-copy="([^"]+)"/g)) expect(html).toContain(`<code id="${target}">`);
    expect(start).toContain('data-copy="prompt-text-start"');
  });

  it("never hides the hero's prompt, and dims the film once the copy is back", () => {
    expect(css).not.toMatch(/(^|\n)\s*\.prompt \{ display: none; \}/);
    expect(css).toMatch(/\.hero \.prompt \{[^}]*border: 1px solid var\(--gold-ink\)/);
    expect(css).toMatch(/\.hero \.copy-btn \{[^}]*background: var\(--gold-ink\)/);
    expect(css).toMatch(/:not\(\.film-pending\):not\(\.film-on\) \.hero canvas \{[^}]*opacity: 0\.\d+/);
  });

  // KJL-TSK-0186: the prompt leads the hero over the film, on every screen.
  it("leads the hero with the prompt to start: a title, the prompt and three steps", () => {
    const prompt = html.match(/<div class="hero-copy">[\s\S]*?<div class="hero-links">/)?.[0] ?? "";
    expect(prompt).toMatch(/<p class="prompt-title">[^<]+<\/p>/);
    expect(prompt).toContain('<code id="prompt-text">');
    const steps = prompt.match(/<ol class="prompt-steps">([\s\S]*?)<\/ol>/)?.[1] ?? "";
    expect(steps.match(/<li>/g)).toHaveLength(3);
    expect(steps).toMatch(/Claude Code, Codex, Cursor/);
  });

  it("says each thing once and does not date itself", () => {
    for (const gone of ['class="moments"', 'class="roles"', 'class="shrink"']) expect(html).not.toContain(gone);
    expect(html).not.toMatch(/Karajan Code 5\.0|New in 5\.0|Novedades de la 5\.0/);
  });

  it("names atril on its plaque with no badge that would date the film", () => {
    expect(html).not.toContain("data-new-badge");
  });

  it("lets the visitor skip and replay the film", () => {
    expect(html).toContain('id="skip"');
    expect(html).toContain('id="replay"');
  });

  it("only points at images that exist", () => {
    for (const [, src] of html.matchAll(/src="\/(img\/[^"]+)"/g)) {
      expect(existsSync(new URL(src, publicDir)), src).toBe(true);
    }
  });

  // KJL-BUG-0009: defer scripts and modules run in order, so a hung third-party
  // script held back the film. Anything from another origin loads async.
  it("never lets a third-party script hold back the film", () => {
    const external = [...html.matchAll(/<script\b[^>]*\bsrc="https?:\/\/[^"]*"[^>]*>/g)].map(([tag]) => tag);
    expect(external.length).toBeGreaterThan(0);
    for (const tag of external) {
      expect(tag).toMatch(/\basync\b/);
      expect(tag).not.toMatch(/\bdefer\b/);
    }
  });

  it("writes no em dashes", () => {
    expect(html).not.toMatch(/—|&mdash;/);
  });
});
