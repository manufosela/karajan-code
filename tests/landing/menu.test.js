import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// HU-6207 (part 1): the eight landing pages share one sticky top menu (css/menu.css)
// with The method / El método first, and move the site cache key to 5.62.0.
const VERSION = "5.62.0";
const publicDir = new URL("../../apps/landing/public/", import.meta.url);
const read = (path) => readFileSync(new URL(path, publicDir), "utf8");
const exists = (path) => existsSync(new URL(path, publicDir));

const PAGES = [
  { path: "index.html", lang: "en", other: /^\/es\/$/, current: /^(\/|#)$/, method: "The method", family: "Family", menu: "Menu" },
  { path: "method.html", lang: "en", other: /^\/es\/method$/, current: /^\/method$/, method: "The method", family: "Family", menu: "Menu" },
  { path: "family.html", lang: "en", other: /^\/es\/family(?:\.html)?$/, current: /^\/family(?:\.html)?$/, method: "The method", family: "Family", menu: "Menu" },
  { path: "factory/index.html", lang: "en", other: /^\/es\/factory\/$/, current: /^\/factory\/$/, method: "The method", family: "Family", menu: "Menu" },
  { path: "es/index.html", lang: "es", other: /^\/$/, current: /^\/es\/$/, method: "El método", family: "Familia", menu: "Menú" },
  { path: "es/method.html", lang: "es", other: /^\/method$/, current: /^\/es\/method$/, method: "El método", family: "Familia", menu: "Menú" },
  { path: "es/family.html", lang: "es", other: /^\/family(?:\.html)?$/, current: /^\/es\/family(?:\.html)?$/, method: "El método", family: "Familia", menu: "Menú" },
  { path: "es/factory/index.html", lang: "es", other: /^\/factory\/$/, current: /^\/es\/factory\/$/, method: "El método", family: "Familia", menu: "Menú" },
];

const headerOf = (html) => html.match(/<header\b[^>]*class="[^"]*\btop\b[^"]*"[^>]*>([\s\S]*?)<\/header>/)?.[0] ?? "";
const linksIn = (fragment) => [...fragment.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
  .map(([, attrs, inner]) => ({
    attrs,
    inner,
    href: attrs.match(/\bhref="([^"]*)"/)?.[1] ?? "",
    text: inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    current: /\baria-current="page"/.test(attrs),
  }));

const contrast = (a, b) => {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("shared top menu across the eight pages (HU-6207)", () => {
  it("loads css/menu.css with a sticky flat bar, bright links, method pill, current mark, and mobile toggle", () => {
    expect(exists("css/menu.css")).toBe(true);
    const menuCss = read("css/menu.css");
    const landingCss = read("css/landing.css");
    expect(menuCss).toMatch(/\.top\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
    expect(menuCss).toMatch(/\.top\s*\{[^}]*background:\s*var\(--bg\)/);
    expect(menuCss).toMatch(/\.top\s*\{[^}]*border-bottom:/);
    expect(menuCss).toMatch(/scroll-margin-top:/);
    expect(menuCss).not.toMatch(/gradient|box-shadow|text-shadow|drop-shadow|backdrop-filter/i);
    expect(menuCss).not.toMatch(/—|&mdash;/);
    expect(menuCss).toMatch(/font-size:\s*1rem/);
    expect(menuCss).toMatch(/font-weight:\s*500/);
    expect(menuCss).toMatch(/color:\s*var\(--text\)/);
    expect(menuCss).toMatch(/\[aria-current="page"\][\s\S]*?(?:text-decoration|border-bottom|::after|font-weight)/);
    expect(menuCss).toMatch(/@media\s*\(max-width:\s*880px\)/);

    const darkBg = landingCss.match(/:root,\s*\[data-theme="dark"\]\s*\{[^}]*--bg:\s*(#[0-9a-f]{6})/i)?.[1];
    const darkText = landingCss.match(/:root,\s*\[data-theme="dark"\]\s*\{[^}]*--text:\s*(#[0-9a-f]{6})/i)?.[1];
    const lightBg = landingCss.match(/\[data-theme="light"\]\s*\{[^}]*--bg:\s*(#[0-9a-f]{6})/i)?.[1];
    const lightText = landingCss.match(/\[data-theme="light"\]\s*\{[^}]*--text:\s*(#[0-9a-f]{6})/i)?.[1];
    expect(contrast(darkText, darkBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(lightText, lightBg)).toBeGreaterThanOrEqual(4.5);

    const rules = [...menuCss.matchAll(/([^{}]+)\{([^}]+)\}/g)];
    const methodRule = rules.find(([, sel, body]) => !sel.includes(":focus") && /background(?:-color)?:\s*var\(--gold(?:-ink)?\)/.test(body))?.[2] ?? "";
    expect(methodRule).toMatch(/background(?:-color)?:\s*var\(--gold(?:-ink)?\)/);
    const goldInkLight = landingCss.match(/\[data-theme="light"\]\s*\{[^}]*--gold-ink:\s*(#[0-9a-f]{6})/i)?.[1];
    const goldInkDark = landingCss.match(/:root,\s*\[data-theme="dark"\]\s*\{[^}]*--gold-ink:\s*(#[0-9a-f]{6})/i)?.[1];
    const goldBase = landingCss.match(/--gold:\s*(#[0-9a-f]{6})/i)?.[1];
    const resolveColor = (prop, themeBg, darkBase) => {
      const val = methodRule.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim() ?? "";
      if (val.includes("--bg")) return themeBg;
      if (val.includes("--gold-ink")) return darkBase;
      if (val.includes("--gold")) return goldBase;
      return val.match(/#[0-9a-f]{6}/i)?.[0] ?? null;
    };
    const methodBgProp = methodRule.includes("background-color:") ? "background-color" : "background";
    expect(contrast(resolveColor("color", lightBg, goldInkLight), resolveColor(methodBgProp, lightBg, goldInkLight))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(resolveColor("color", darkBg, goldInkDark), resolveColor(methodBgProp, darkBg, goldInkDark))).toBeGreaterThanOrEqual(4.5);
  });

  it("removes the old .top rules from the page-specific stylesheets", () => {
    expect(read("css/landing.css")).not.toMatch(/(?:^|\n)\s*\.top\s*\{/);
    expect(read("css/how.css")).not.toMatch(/\.page\s+\.top\b/);
    for (const p of ["family.html", "es/family.html", "factory/index.html", "es/factory/index.html"]) {
      const style = read(p).match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
      expect(style, p).not.toMatch(/\.top\b/);
    }
  });

  it.each(PAGES)("$path shares the menu bar, links in order, current mark, mobile details, and theme toggle", (p) => {
    const html = read(p.path);
    const header = headerOf(html);
    expect(header).toBeTruthy();
    expect(html).toContain(`/css/menu.css?v=${VERSION}`);
    expect(header).not.toMatch(/—|&mdash;/);

    const allLinks = linksIn(header);
    const brand = allLinks[0];
    expect(brand?.attrs).toContain('class="brand"');
    expect(brand?.text).toBe("Karajan Code");
    const brandImg = brand?.inner.match(/<img\b([^>]*)>/)?.[1] ?? "";
    expect(brandImg).toContain('src="/img/logo-320.webp"');
    expect(brandImg).toMatch(/\bwidth="\d+"/);
    expect(brandImg).toMatch(/\bheight="\d+"/);

    const navLinks = allLinks.slice(1);
    const prefix = p.lang === "es" ? "/es" : "";
    const docsHref = p.lang === "es" ? "/docs/es/" : "/docs/";
    expect(navLinks.map((l) => l.text)).toEqual([p.method, p.family, "Factory", "Docs", "GitHub", p.lang === "es" ? "EN" : "ES"]);
    expect(navLinks[0].href).toBe(`${prefix}/method`);
    expect(navLinks[1].href).toMatch(p.lang === "es" ? /^\/es\/family(?:\.html)?$/ : /^\/family(?:\.html)?$/);
    expect(navLinks[2].href).toBe(`${prefix}/factory/`);
    expect(navLinks[3].href).toBe(docsHref);
    expect(navLinks[4].href).toBe("https://github.com/manufosela/karajan-code");
    expect(navLinks[5].href).toMatch(p.other);
    expect(navLinks.some((l) => /How it works|Cómo funciona/i.test(l.text))).toBe(false);

    const currentLinks = allLinks.filter((l) => l.current);
    expect(currentLinks).toHaveLength(1);
    expect(currentLinks[0].href).toMatch(p.current);

    const detailsIdx = header.indexOf("<details");
    const methodIdx = header.indexOf(`>${p.method}<`);
    expect(detailsIdx).toBeGreaterThan(methodIdx);
    const details = header.slice(detailsIdx);
    expect(details).toMatch(new RegExp(`<summary[^>]*>\\s*${p.menu}\\s*</summary>`));
    expect(details).toContain(p.family);
    expect(details).toContain("GitHub");
    expect(details).toMatch(/<button\b[^>]*id="theme"[^>]*aria-pressed=/);
    expect(header).not.toContain('id="replay"');
  });

  it("moves Replay intro to the hero and enables the theme toggle on factory pages", () => {
    for (const home of ["index.html", "es/index.html"]) {
      const hero = read(home).match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
      expect(hero).toContain('id="replay"');
    }
    for (const factory of ["factory/index.html", "es/factory/index.html"]) {
      const html = read(factory);
      expect(html.includes("theme.setAttribute('aria-pressed'") || html.includes(`/js/page.js?v=${VERSION}`)).toBe(true);
    }
  });
});

describe("site cache key updated to 5.62.0 (HU-6207)", () => {
  it("replaces every 5.0.11 reference and versions shared assets at 5.62.0 while keeping three's key", () => {
    for (const p of PAGES) expect(read(p.path)).not.toContain("?v=5.0.11");
    for (const home of ["index.html", "es/index.html"]) {
      const html = read(home);
      expect(html).toContain(`/css/landing.css?v=${VERSION}`);
      expect(html).toContain(`/js/page.js?v=${VERSION}`);
      expect(html).toContain(`/film/main.js?v=${VERSION}`);
      expect(html).not.toContain(`three.min.js?v=${VERSION}`);
    }
    for (const method of ["method.html", "es/method.html"]) {
      const html = read(method);
      expect(html).toContain(`/css/landing.css?v=${VERSION}`);
      expect(html).toContain(`/css/how.css?v=${VERSION}`);
    }
  });
});

const HOME_METHOD_STEPS = ["card", "test", "code", "review", "commit", "pr", "release"];

describe("home method section and theme label (HU-6207 part 2)", () => {
  it.each([
    { home: "index.html", methodPage: "method.html", prefix: "", heading: /\bmethod\b/i },
    { home: "es/index.html", methodPage: "es/method.html", prefix: "/es", heading: /\bm[eé]todo\b/i },
  ])("$home has #method after hero with seven plain-text step links and a tail link to $prefix/method", ({ home, methodPage, prefix, heading }) => {
    const html = read(home);
    const methodHtml = read(methodPage);
    expect(/\bid="path"/.test(html)).toBe(false);

    const sections = [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)].map(([s]) => s);
    expect(sections[0]).toMatch(/\bid="hero"/);
    const section = sections[1] ?? "";
    expect(section).toMatch(/^<section\b[^>]*\bid="method"/);
    expect(section).not.toContain('class="kicker"');
    expect(section).not.toMatch(/[→←↑↓]|&rarr;|&larr;|&uarr;|&darr;|—|&mdash;/);

    const h2 = section.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? "";
    expect(h2).toMatch(heading);

    const listMatch = section.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/);
    expect(listMatch).toBeTruthy();
    const items = [...listMatch[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(([, li]) => li);
    expect(items).toHaveLength(HOME_METHOD_STEPS.length);

    const hrefs = [];
    for (const li of items) {
      const links = linksIn(li);
      expect(links).toHaveLength(1);
      hrefs.push(links[0].href);
      const body = links[0].inner.replace(/<span\b[^>]*class="[^"]*\bn\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, "");
      const chunks = body.split(/<[^>]+>/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks.slice(1).join(" ").length).toBeGreaterThanOrEqual(15);
    }
    expect(hrefs).toEqual(HOME_METHOD_STEPS.map((id) => `${prefix}/method#${id}`));
    for (const id of HOME_METHOD_STEPS) expect(methodHtml).toContain(`id="${id}"`);

    const tailLinks = linksIn(section.slice(listMatch.index + listMatch[0].length));
    expect(tailLinks).toHaveLength(1);
    expect(tailLinks[0].href).toBe(`${prefix}/method`);
    expect(tailLinks[0].text.length).toBeGreaterThan(0);
  });

  it.each(PAGES)("$path shows Theme/Tema beside the symbol in the menu theme button", (p) => {
    const details = headerOf(read(p.path)).match(/<details[\s\S]*?<\/details>/)?.[0] ?? "";
    const [, attrs = "", inner = ""] = details.match(/<button\b([^>]*\bid="theme"[^>]*)>([\s\S]*?)<\/button>/) ?? [];
    const label = p.lang === "es" ? "Tema oscuro" : "Dark theme";
    const visible = p.lang === "es" ? "Tema" : "Theme";
    expect(attrs).toContain(`aria-label="${label}"`);
    expect(attrs).toMatch(/\baria-pressed="(?:true|false)"/);
    expect(inner).not.toContain("visually-hidden");
    const text = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(text).toContain("◐");
    expect(text).toMatch(new RegExp(`\\b${visible}\\b`));
  });
});
