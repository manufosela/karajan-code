import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0177 (epic KJL-PCS-0009): method.html is the How it works page. It tells the life
// of one card, step by step, and every rule says whether it refuses or only warns.
const publicDir = new URL("../../apps/landing/public/", import.meta.url);
const docsDir = new URL("../../apps/landing/docs/src/content/docs/", import.meta.url);
const read = (path) => readFileSync(new URL(path, publicDir), "utf8");
// KJL-BUG-0019: the pair notebook came out in 5.54.0, so it is a step after the card, no longer coming.
const STEPS = ["card", "notebook", "test", "code", "review", "solomon", "commit", "sentinel", "record", "human", "release", "next"];
const TAGS = ["gate", "hint", "soon"];
// KJL-TSK-0180: the Spanish page tells the same steps and links the Spanish docs.
const EN_STATES = {
  main: [/\bnew\b/i, /\btests written\b/i, /\bred checked\b/i, /\bcode written\b/i, /\bapproved\b/i, /\bcommit(?:ted)?\b/i, /\b(?:pr|pull request) open\b/i, /\bmerged\b/i],
  codeWritten: /\bcode written\b/i, rejected: /\brejected\b/i, solomon: /\bsolomon\b/i, commit: /\bcommit(?:ted)?\b/i, approved: /\bapproved\b/i,
};
const ES_STATES = {
  main: [/\bnueva\b/i, /\btests escritos\b/i, /\brojo comprobado\b/i, /\bcódigo escrito\b/i, /\baprobada\b/i, /\bcommit(?:eada|eado)?\b/i, /\b(?:pr|pull request) abierta\b/i, /\bmergeada\b/i],
  codeWritten: /\bcódigo escrito\b/i, rejected: /\brechaz(?:ada|ado|o)\b/i, solomon: /\bsolomon\b/i, commit: /\bcommit(?:eada|eado|ear)?\b/i, approved: /\baprobada\b/i,
};
const PAGES = [
  { page: "method.html", docs: "/docs/", steps: STEPS, states: EN_STATES },
  { page: "es/method.html", docs: "/docs/es/", steps: STEPS, states: ES_STATES },
];

const lifeOf = (html) => html.match(/<ol class="life">([\s\S]*)<\/ol>\s*<\/main>/)?.[1] ?? "";
const stepsOf = (html) => lifeOf(html)
  .split(/(?=<li class="step\b)/)
  .map((chunk) => chunk.match(/^<li class="step[^"]*" id="([\w-]+)">([\s\S]*)<\/li>\s*$/))
  .filter(Boolean)
  .map(([, id, body]) => ({ id, body }));

const EXISTING_CLASSES = new Set(["step", "next", "n", "what", "cmd", "ps", "rules", "tag", "soon", "gate", "hint", "more", "visually-hidden", "kicker", "lede"]);
const COLOR_PROPS = new Set(["color", "background", "background-color", "border", "border-color", "border-top", "border-right", "border-bottom", "border-left", "border-inline", "border-block", "outline", "outline-color", "fill", "stroke"]);
const BG_OR_TEXT_PROPS = new Set(["color", "background", "background-color"]);

const stateAreaOf = (nextBody) => nextBody.replace(/<ul class="rules">[\s\S]*?<\/ul>/, "");
const stripHidden = (html) => html
  .replace(/<svg\b[^>]*\baria-hidden="true"[^>]*>[\s\S]*?<\/svg>/gi, " ")
  .replace(/<([a-z0-9-]+)\b[^>]*\baria-hidden="true"[^>]*>[\s\S]*?<\/\1>/gi, " ");
const plainText = (html) => html
  .replace(/<[^>]+>/g, " ")
  .replace(/&rarr;|&#8594;|&#x2192;/gi, "→").replace(/&darr;|&#8595;|&#x2193;/gi, "↓")
  .replace(/&middot;|&#183;/gi, "·").replace(/&nbsp;/gi, " ")
  .replace(/\s+/g, " ").trim();

function extractLists(fragment) {
  const listStack = [];
  const liStack = [];
  const lists = [];
  for (const m of fragment.matchAll(/<(\/?)(ol|ul|li)\b([^>]*)>/gi)) {
    const [, slash, rawTag, attrs] = m;
    const tag = rawTag.toLowerCase();
    const pos = m.index;
    const end = pos + m[0].length;
    if (!slash && (tag === "ol" || tag === "ul")) {
      const parentLi = liStack.at(-1);
      const list = { tag, attrs, start: pos, end: pos, depth: listStack.length, parentLiText: parentLi ? plainText(stripHidden(fragment.slice(parentLi.innerStart, pos))) : "", items: [], raw: "" };
      listStack.push(list);
      lists.push(list);
    } else if (slash && (tag === "ol" || tag === "ul")) {
      const list = listStack.pop();
      if (list) { list.end = end; list.raw = fragment.slice(list.start, end); }
    } else if (!slash && tag === "li") {
      liStack.push({ owner: listStack.at(-1), attrs, innerStart: end });
    } else if (slash && tag === "li") {
      const li = liStack.pop();
      if (li?.owner) {
        const ownHtml = fragment.slice(li.innerStart, pos).replace(/<(ol|ul)\b[\s\S]*<\/\1>/gi, " ");
        li.owner.items.push({ attrs: li.attrs, hidden: /\baria-hidden="true"/i.test(li.attrs), accessibleText: plainText(stripHidden(ownHtml)) });
      }
    }
  }
  return lists;
}

const visibleChips = (list) => (list?.items ?? []).filter((item) => !item.hidden).map((item) => item.accessibleText);

function matchIndicesInOrder(items, patterns) {
  const indices = [];
  let from = 0;
  for (const pattern of patterns) {
    const idx = items.findIndex((text, i) => i >= from && pattern.test(text));
    if (idx === -1) return null;
    indices.push(idx);
    from = idx + 1;
  }
  return indices;
}

function stateClassesOf(nextBody) {
  const classes = new Set();
  for (const [, list] of stateAreaOf(nextBody).matchAll(/\bclass="([^"]+)"/g)) {
    for (const cls of list.trim().split(/\s+/)) if (cls && !EXISTING_CLASSES.has(cls)) classes.add(cls);
  }
  return [...classes].toSorted();
}

function parseCssRules(raw, media = null) {
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (let i = 0; i < src.length; ) {
    while (i < src.length && /\s/.test(src[i])) i++;
    const headStart = i;
    while (i < src.length && src[i] !== "{" && src[i] !== ";") i++;
    if (i >= src.length) break;
    if (src[i] === ";") { i++; continue; }
    const header = src.slice(headStart, i).trim();
    let depth = 1;
    const bodyStart = ++i;
    while (i < src.length && depth > 0) { depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0; i++; }
    const body = src.slice(bodyStart, i - 1);
    if (header.startsWith("@media")) rules.push(...parseCssRules(body, header));
    else if (!header.startsWith("@")) rules.push({ media, selector: header, body });
  }
  return rules;
}

function stateCssRules(css, classes) {
  const escaped = classes.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const classRe = escaped.length ? new RegExp(`(?<![\\w-])\\.(?:${escaped.join("|")})(?![\\w-])`) : null;
  const nextListRe = /(?:#next|\.step\.next|\.next)\b[^,]*\b(?:ol|ul)\b/;
  return parseCssRules(css).filter((r) => (classRe && classRe.test(r.selector)) || nextListRe.test(r.selector));
}

const parseDeclarations = (body) => body.split(";").map((p) => p.trim()).filter(Boolean)
  .map((p) => { const c = p.indexOf(":"); return c === -1 ? null : { prop: p.slice(0, c).trim().toLowerCase(), value: p.slice(c + 1).trim() }; })
  .filter(Boolean);

function parseThemeTokens(css) {
  const dark = {}, lightAttr = {}, lightMedia = {};
  const collect = (target, body) => { for (const { prop, value } of parseDeclarations(body)) if (prop.startsWith("--")) target[prop.slice(2)] = value; };
  for (const rule of parseCssRules(css)) {
    if (!rule.media && /(?::root|\[data-theme="dark"\])/.test(rule.selector) && !rule.selector.includes('[data-theme="light"]')) collect(dark, rule.body);
    if (!rule.media && rule.selector.includes('[data-theme="light"]')) collect(lightAttr, rule.body);
    if (rule.media && /prefers-color-scheme:\s*light/i.test(rule.media) && rule.selector.includes(":root")) collect(lightMedia, rule.body);
  }
  return { dark, lightAttr, lightMedia };
}

const hex6 = (color) => {
  const m = color?.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  return "#" + (m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1]);
};

function contrast(a, b) {
  const lum = (raw) => {
    const hex = hex6(raw);
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function inspectStateColors(allRules, themes) {
  const aliases = {}, hardcoded = [], faded = [], colorTokens = new Set(), textTokens = new Set();
  const dark = { ...themes.dark }, lightAttr = { ...themes.lightAttr }, lightMedia = { ...themes.lightMedia };
  const scopedBaseHex = [];
  for (const rule of allRules) {
    const isPseudo = /::?(?:before|after)\b/.test(rule.selector);
    const isLightAttr = !rule.media && rule.selector.includes('[data-theme="light"]');
    const isLightMedia = Boolean(rule.media && /prefers-color-scheme:\s*light/i.test(rule.media));
    for (const { prop, value } of parseDeclarations(rule.body)) {
      if (prop.startsWith("--")) {
        const name = prop.slice(2);
        const ref = value.match(/^var\(--([a-z0-9-]+)\)$/i);
        if (ref) aliases[name] = ref[1];
        else if (isLightAttr) lightAttr[name] = value;
        else if (isLightMedia) lightMedia[name] = value;
        else if (/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i.test(value)) {
          dark[name] = value;
          scopedBaseHex.push({ name, entry: `${rule.selector}: ${prop}: ${value}` });
        }
        continue;
      }
      if (!isPseudo && prop === "opacity" && parseFloat(value) < 1) faded.push(`${rule.selector}: ${prop}: ${value}`);
      if (BG_OR_TEXT_PROPS.has(prop) && /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i.test(value.replace(/var\([^)]+\)/g, ""))) {
        hardcoded.push(`${rule.selector}: ${prop}: ${value}`);
      }
      if (COLOR_PROPS.has(prop)) {
        for (const [, name] of value.matchAll(/var\(--([a-z0-9-]+)\b/gi)) {
          colorTokens.add(name);
          if (!isPseudo && prop === "color") textTokens.add(name);
        }
      }
    }
  }
  for (const { name, entry } of scopedBaseHex) {
    if (!lightAttr[name] || !lightMedia[name]) hardcoded.push(entry);
  }
  const resolve = (name) => { let cur = name; for (let h = 0; h < 5 && aliases[cur]; h++) cur = aliases[cur]; return cur; };
  const resolvedColors = [...colorTokens].map(resolve);
  const missingInThemes = resolvedColors.filter((n) => !dark[n] || !lightAttr[n] || !lightMedia[n]);
  const lowContrast = [];
  for (const n of [...new Set([...textTokens].map(resolve))]) {
    for (const [label, map] of [["dark", dark], ["light", lightAttr], ["light-media", lightMedia]]) {
      const fg = hex6(map[n]);
      if (!fg) continue;
      for (const bgKey of ["bg", "bg-raised"]) {
        const bg = hex6(map[bgKey]);
        if (bg && contrast(fg, bg) < 4.5) lowContrast.push(`${label} --${n} on --${bgKey}`);
      }
    }
  }
  return { hardcoded, faded, resolvedColors, missingInThemes, lowContrast };
}
const docsPage = (href) => {
  const path = href.replace(/^\/docs\//, "").replace(/#.*$/, "").replace(/\/$/, "") || "index";
  return [".md", ".mdx", "/index.md", "/index.mdx"].some((ext) => existsSync(new URL(path + ext, docsDir)));
};

it("is where How it works in the home menu leads, in both languages", () => {
  expect(read("index.html")).toMatch(/<nav aria-label="Main">\s*<a href="\/method">How it works<\/a>/);
  expect(read("es/index.html")).toMatch(/<nav aria-label="Principal">\s*<a href="\/es\/method">Cómo funciona<\/a>/);
});

describe.each(PAGES)("How it works ($page)", ({ page, docs, steps: STEP_IDS, states }) => {
  const html = read(page);
  const steps = stepsOf(html);

  it("tells the life of a card in order", () => {
    expect(steps.map((s) => s.id)).toEqual(STEP_IDS);
  });

  it.each(STEP_IDS)("%s: a title, what happens, and its rules tagged gate, advice or coming", (id) => {
    const { body } = steps.find((s) => s.id === id);
    expect(body).toMatch(/<h2>[^<]+/);
    expect(body).toMatch(/<p class="what">/);
    const tags = [...body.matchAll(/<b class="tag (\w+)">/g)].map(([, tag]) => tag);
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.filter((tag) => !TAGS.includes(tag))).toEqual([]);
  });

  it("links only to docs pages that exist, in its own language", () => {
    const links = [...html.matchAll(/href="(\/docs\/[^"]*)"/g)].map(([, href]) => href);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((href) => !docsPage(href) || !href.startsWith(docs))).toEqual([]);
  });

  it("loads the site's styles with the home's cache key", () => {
    const version = read("index.html").match(/\/css\/landing\.css\?v=([\d.]+)/)[1];
    expect(html).toContain(`/css/landing.css?v=${version}`);
    expect(html).toContain(`/css/how.css?v=${version}`);
  });

  it("tells the notebook as released: kj notebook, its gates and its advice", () => {
    const { body } = steps.find((s) => s.id === "notebook");
    expect(body).toContain("kj notebook --card");
    const tags = [...body.matchAll(/<b class="tag (\w+)">/g)].map(([, tag]) => tag);
    expect(tags.length).toBeGreaterThanOrEqual(4);
    expect(new Set(tags)).toEqual(new Set(["gate", "hint"]));
  });

  it("numbers the steps in order, from 01, and the coming block with a plus", () => {
    const numbers = steps.map((s) => s.body.match(/<span class="n">([^<]+)<\/span>/)[1]);
    expect(numbers).toEqual(steps.map((s, i) => (s.id === "next" ? "+" : String(i + 1).padStart(2, "0"))));
  });

  // KJL-TSK-0185 (ADR 0087): the card state machine is on main but not released, so it is the coming block.
  it("tells the card state machine as coming: kj next, the refused step, Solomon's ruling, the signed exception", () => {
    const { body } = steps.find((s) => s.id === "next");
    expect(body).toContain("ADR 0087");
    expect(body).toContain("kj next --card");
    const tags = [...body.matchAll(/<b class="tag (\w+)">/g)].map(([, tag]) => tag);
    expect(tags.length).toBeGreaterThanOrEqual(4);
    expect(new Set(tags)).toEqual(new Set(["soon"]));
  });

  it("keeps the coming tag for the coming block: what is released is never coming", () => {
    const tagged = steps.filter((s) => s.id !== "next" && s.body.includes('class="tag soon"'));
    expect(tagged.map((s) => s.id)).toEqual([]);
  });

  // KJL-TSK-0187: what 5.52 and 5.53 changed in the life of a card.
  it("tells that the board can be Linear, signed in once per person", () => {
    const { body } = steps.find((s) => s.id === "card");
    expect(body).toMatch(/Linear/);
    expect(body).toContain("kj login linear");
  });

  // KJL-BUG-0018: since 5.56.0 the 200 and 400 budget binds each commit; the whole PR has its own ceiling.
  it("counts code and tests apart: a budget per commit and a ceiling per pull request", () => {
    const { body } = steps.find((s) => s.id === "commit");
    expect(body).toMatch(/150[\s\S]*200[\s\S]*400[\s\S]*2000[\s\S]*4000/);
  });

  // KJL-TSK-0191: since 5.58.0 kj audit --security always adds an AI pass with a fixed checklist.
  it("advises the security audit, with its AI pass, before the review", () => {
    const { body } = steps.find((s) => s.id === "review");
    expect(body).toMatch(/<b class="tag hint">[^<]+<\/b><span>[^<]*<code>kj audit --security<\/code>[^<]*<\/span>/);
  });

  // HU-5977 (KJL-TSK-0190): the coming block draws the card states as a row of chips joined by arrows,
  // with the rejection detour code written -> rejected 1 2 3 -> Solomon -> commit, accessible as a list.
  it("draws the card states in the coming block as an accessible semantic list in order", () => {
    const { body } = steps.find((s) => s.id === "next");
    const lists = extractLists(stateAreaOf(body));
    const mainList = lists.find((list) => matchIndicesInOrder(visibleChips(list), states.main) !== null) ?? lists[0];
    const items = visibleChips(mainList);
    expect(lists.length).toBeGreaterThanOrEqual(1);
    expect(mainList?.attrs ?? "").not.toMatch(/\baria-hidden="true"|\brole="(?:img|presentation|none)"/i);
    expect(matchIndicesInOrder(items, states.main)).not.toBeNull();
    expect(items.filter((text) => states.rejected.test(text) || states.solomon.test(text))).toEqual([]);
  });

  it("shows the rejection detour as a list from code written through rejected 1 2 3 and Solomon to commit", () => {
    const { body } = steps.find((s) => s.id === "next");
    const area = stateAreaOf(body);
    const lists = extractLists(area);
    const mainList = lists.find((list) => matchIndicesInOrder(visibleChips(list), states.main) !== null) ?? lists[0];
    const detour = lists.find((list) => {
      if (list === mainList) return false;
      const chips = visibleChips(list);
      return chips.some((t) => states.rejected.test(t))
        && chips.some((t) => states.solomon.test(t))
        && chips.some((t) => states.commit.test(t));
    });
    const chips = visibleChips(detour);
    const rejIdx = chips.findIndex((t) => states.rejected.test(t));
    const solIdx = chips.findIndex((t) => states.solomon.test(t));
    const comIdx = chips.findIndex((t) => states.commit.test(t));
    const betweenLists = mainList && detour && detour.depth === 0 ? plainText(stripHidden(area.slice(mainList.end, detour.start))) : "";
    const startsFromCodeWritten = Boolean(detour) && (
      chips.slice(0, Math.max(rejIdx, 0)).some((t) => states.codeWritten.test(t))
      || states.codeWritten.test(detour.parentLiText)
      || states.codeWritten.test(detour.attrs)
      || states.codeWritten.test(betweenLists)
    );
    expect(detour).toBeTruthy();
    expect(detour?.attrs ?? "").not.toMatch(/\baria-hidden="true"|\brole="(?:img|presentation|none)"/i);
    expect(chips.length).toBeGreaterThanOrEqual(3);
    expect(startsFromCodeWritten).toBe(true);
    expect(rejIdx).toBeGreaterThanOrEqual(0);
    expect(solIdx).toBeGreaterThan(rejIdx);
    expect(comIdx).toBeGreaterThan(solIdx);
    expect(chips.slice(rejIdx, solIdx).join(" ")).toMatch(/\b1\b[\s\S]*\b2\b[\s\S]*\b3\b/);
    expect(chips.slice(solIdx).join(" ")).not.toMatch(states.approved);
  });

  it("joins the state chips with arrows without exposing raw arrow glyphs to screen readers", () => {
    const { body } = steps.find((s) => s.id === "next");
    const area = stateAreaOf(body);
    const lists = extractLists(area);
    const rules = stateCssRules(read("css/how.css"), stateClassesOf(body));
    const cssArrows = rules.some((r) => /::?(?:before|after)\b/.test(r.selector)
      && (/content:\s*['"][^'"]*(?:→|\\2192|↓|\\2193|↳|\\21b3|↪|\\21aa|➜|⟶|➔)/i.test(r.body)
        || /data:image\/svg|clip-path:/i.test(r.body)));
    const listsRaw = lists.map((list) => list.raw).join("\n");
    const htmlHiddenArrows = /<[^>]+\baria-hidden="true"[^>]*>[^<]*(?:→|&rarr;|&#8594;|&#x2192;|↓|&darr;|↳|↪)|<svg\b[^>]*\baria-hidden="true"/i.test(listsRaw);
    const exposedArrows = lists.flatMap((list) => visibleChips(list)).filter((text) => /[→↓↳↪➜⟶➔]/.test(text));
    expect(lists.length).toBeGreaterThanOrEqual(1);
    expect(cssArrows || htmlHiddenArrows).toBe(true);
    expect(exposedArrows).toEqual([]);
  });

  it("writes no em dash", () => {
    expect(html).not.toMatch(/—|&mdash;/);
  });
});

// HU-5977 (KJL-TSK-0190): layout, mobile stacking and light/dark readability of the state row.
describe("How it works state row styles (css/how.css)", () => {
  const enNext = stepsOf(read("method.html")).find((s) => s.id === "next").body;
  const esNext = stepsOf(read("es/method.html")).find((s) => s.id === "next").body;
  const enClasses = stateClassesOf(enNext);
  const esClasses = stateClassesOf(esNext);
  const howCss = read("css/how.css");
  const allRules = stateCssRules(howCss, enClasses);

  it("uses the same state-row classes in English and Spanish, laid out as a row of chips and a column on mobile", () => {
    const baseRules = allRules.filter((r) => !r.media);
    const mobileRules = allRules.filter((r) => r.media && /max-width:\s*\d+px/i.test(r.media));
    const baseText = baseRules.map((r) => r.body).join(";");
    const hasRow = baseRules.some((r) => (
      /display:\s*(?:inline-)?flex\b/i.test(r.body) && !/flex-direction:\s*column\b/i.test(r.body)
    ) || (
      /display:\s*(?:inline-)?grid\b/i.test(r.body) && (/grid-auto-flow:\s*column\b/i.test(r.body) || /grid-template-columns:/i.test(r.body))
    ));
    const hasChipStyle = /\bpadding(?:-(?:inline|block|top|right|bottom|left))?\s*:/i.test(baseText)
      && /\bborder-radius\s*:/i.test(baseText)
      && /\b(?:border|background)(?:-[a-z]+)?\s*:/i.test(baseText);
    const hasMobileColumn = mobileRules.some((r) => /flex-direction:\s*column\b/i.test(r.body)
      || /grid-template-columns:\s*(?:1fr|minmax\(0,\s*1fr\)|auto)\s*(?:;|$)/i.test(r.body));
    expect(esClasses).toEqual(enClasses);
    expect(baseRules.length).toBeGreaterThan(0);
    expect(hasRow).toBe(true);
    expect(hasChipStyle).toBe(true);
    expect(hasMobileColumn).toBe(true);
  });

  it("keeps the state chips readable in light and dark themes with AA contrast", () => {
    const themes = parseThemeTokens(`${read("css/landing.css")}\n${howCss}`);
    const report = inspectStateColors(allRules, themes);
    expect(allRules.length).toBeGreaterThan(0);
    expect(report.hardcoded).toEqual([]);
    expect(report.faded).toEqual([]);
    expect(report.resolvedColors.length).toBeGreaterThan(0);
    expect(report.missingInThemes).toEqual([]);
    expect(report.lowContrast).toEqual([]);
  });
});
