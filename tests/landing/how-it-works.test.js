import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0177 (epic KJL-PCS-0009): method.html is the How it works page. It tells the life
// of one card, step by step, and every rule says whether it refuses or only warns.
const publicDir = new URL("../../apps/landing/public/", import.meta.url);
const docsDir = new URL("../../apps/landing/docs/src/content/docs/", import.meta.url);
const read = (path) => readFileSync(new URL(path, publicDir), "utf8");
// KJL-BUG-0019: the pair notebook came out in 5.54.0, so it is a step after the card, no longer coming.
// HU-6206: pr is its own step after commit; next is released and coming holds only what ADR 0090 still has open.
const STEPS = ["next", "card", "notebook", "test", "code", "review", "solomon", "commit", "pr", "sentinel", "record", "human", "release", "coming"];
const NEXT_LINKS = ["test", "code", "review", "solomon", "commit", "pr"];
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
const RED_RUNNERS = [/\bvitest\b/i, /\bjest\b/i, /\bmocha\b/i, /\bnode(?::|\s+--)test\b/i, /\bpytest\b/i, /\bphpunit\b/i, /\bgradle\b/i, /\bmaven\b/i, /\bdart\b/i, /\bflutter\b/i, /\bswift\b/i, /\bGo\b/, /\brspec\b/i, /\.NET\b|\bdotnet\b/i];
const EN_CLAIMS = {
  cycleOutcome: /\b(?:launches?|starts?|runs?)\b[\s\S]*\b(?:outcome|result)\b|\boutcome\b[\s\S]*\b(?:before|previous)\b/i,
  cycleSpan: /\bfrom\s+(?:the\s+)?tests?\b[\s\S]*\bto\s+(?:the\s+|an\s+)?(?:open\s+pull\s+request|pull\s+request\s+open)\b/i,
  stepsRunThemselves: /\bsteps\b[\s\S]*\brun\s+(?:themselves|by\s+themselves)\b/i,
  live: /\blive\b/i,
  agentLaunchesEvery: /\bagent\s+(?:still\s+)?launches\s+every\s+step\b/i,
  nextPrints: /\bstate\b[\s\S]*\bnext command\b/i,
  outOfOrder: /\bout of order\b[\s\S]*\brefused\b[\s\S]*\bbefore\b[\s\S]*\bagent\b/i,
  solomonSettled: /Solomon[\s\S]*\b(?:settles?|settled|ruling)\b[\s\S]*(?:not reviewed again|new review[\s\S]*refused)/i,
  signedException: /\bexception\b[\s\S]*\bsign/i,
  cardChecks: [/\brole\b/i, /\btitle\b/i, /\bstory\b/i, /\bcriteria\b/i, /\btier\b/i, /\b13\b/, /\bsplit/i],
  commitWrites: /\bmessage\b[\s\S]*\breviewed\s+files\b|\breviewed\s+files\b[\s\S]*\bmessage\b/i,
  oneTaskOnePr: /\bone task\b[\s\S]*\bone pull request\b[\s\S]*\bas many commits\b/i,
  prChecks: [/\bopens?\b[\s\S]*\bpull request\b/i, /\bwrites?\b[\s\S]*\b(?:text|title\s+and\s+body)\b/i, /\bpublishes?\b[\s\S]*\bverdicts?\b/i, /\bthreads?\b[\s\S]*\bcoder\b[\s\S]*\btester\b/i, /\b(?:never|does not)\s+merge/i],
  enforceDate: /\b(?:11 January 2027|January 11, 2027|2027-01-11)\b/i,
  enforceCommit: /\bgoverned\b[\s\S]*\bkj\b[\s\S]*\bcommit\b/i,
  enforceMerge: /\bkj\s+review\b[\s\S]*\bmerge\b|\breview\b[\s\S]*\bkj\b[\s\S]*\bmerge\b/i,
  testsFirstGate: /\b(?:refus|reject|block)\w*[\s\S]*\btests?\b|\btests?\b[\s\S]*\b(?:refus|reject|block)\w*/i,
  testsFirstHint: /\btests?\b[\s\S]*\b(?:advis|recommend)|(?:advis|recommend)[\s\S]*\btests?\b/i,
  comingChecks: [/\bmerges?\b[\s\S]*\bcloses?\b[\s\S]*\bcard\b/i, /\bnotebook\b[\s\S]*\bmandatory\b[\s\S]*\bstandard\b[\s\S]*\bdeep\b/i, /\bsigned\b[\s\S]*\bexception\b|\bexception\b[\s\S]*\bsign/i],
};
const ES_CLAIMS = {
  cycleOutcome: /\b(?:lanza|arranca|ejecuta)\b[\s\S]*\bresultado\b|\bresultado\b[\s\S]*\banterior\b/i,
  cycleSpan: /\b(?:de|desde)\s+(?:los\s+)?tests?\b[\s\S]*\b(?:a|hasta)\s+(?:la|una)\s+pull\s+request\s+abierta\b/i,
  stepsRunThemselves: /\bpasos\b[\s\S]*\b(?:corren|correr|ejecutan)\s+solos\b/i,
  live: /\ben vivo\b|\ben directo\b/i,
  agentLaunchesEvery: /\bagente\s+(?:sigue\s+)?lanz(?:a|ando)\s+cada\s+paso\b/i,
  nextPrints: /\bestado\b[\s\S]*\b(?:siguiente comando|comando que toca)\b/i,
  outOfOrder: /\bfuera de orden\b[\s\S]*\brechaza\b[\s\S]*\bantes\b[\s\S]*\bagente\b/i,
  solomonSettled: /Solomon[\s\S]*(?:resuelve|resolvi[oó]|zanja)[\s\S]*(?:no se vuelve a revisar|nueva revisi[oó]n[\s\S]*rechaza)/i,
  signedException: /\bexcepci[oó]n\b[\s\S]*\bfirm/i,
  cardChecks: [/\brol\b/i, /\bt[ií]tulo\b/i, /\bhistoria\b/i, /\bcriterios\b/i, /\b(?:nivel|tier)\b/i, /\b13\b/, /\b(?:divid|part|separ)/i],
  commitWrites: /\bmensaje\b[\s\S]*\b(?:ficheros?|archivos?|lo)\s+revisad[oa]s?\b|\b(?:ficheros?|archivos?|lo)\s+revisad[oa]s?\b[\s\S]*\bmensaje\b/i,
  oneTaskOnePr: /\buna tarea\b[\s\S]*\buna pull request\b[\s\S]*\btantos commits\b/i,
  prChecks: [/\babre\b[\s\S]*\bpull request\b/i, /\bescribe\b[\s\S]*\b(?:texto|t[ií]tulo\s+y\s+(?:cuerpo|descripci[oó]n))\b/i, /\bpublica\b[\s\S]*\bveredictos?\b/i, /\bhilos?\b[\s\S]*\bcoder\b[\s\S]*\btester\b/i, /\b(?:nunca|no)\s+(?:mergea|fusiona)/i],
  enforceDate: /\b(?:11 de enero de 2027|2027-01-11)\b/i,
  enforceCommit: /\bgobernad[oa]\b[\s\S]*\bkj\b[\s\S]*\b(?:commit|commitear)\b/i,
  enforceMerge: /\brevisi[oó]n\s+(?:de|con)\s+kj\b[\s\S]*\b(?:merge|mergear|fusionar)\b/i,
  testsFirstGate: /\b(?:rechaza|niega|impide|bloquea)\b[\s\S]*\btests?\b|\btests?\b[\s\S]*\b(?:rechaza|niega|impide|bloquea)\b/i,
  testsFirstHint: /\btests?\b[\s\S]*\b(?:recomend|aconsej)|(?:recomend|aconsej)[\s\S]*\btests?\b/i,
  comingChecks: [/\b(?:mergea|fusiona)\b[\s\S]*\bcierra\b[\s\S]*\bcard\b/i, /\bcuaderno\b[\s\S]*\bobligatorio\b[\s\S]*\b(?:standard|est[aá]ndar)\b[\s\S]*\b(?:deep|profund)/i, /\bexcepci[oó]n\b[\s\S]*\bfirm|\bfirm[\s\S]*\bexcepci[oó]n\b/i],
};
const PAGES = [
  { page: "method.html", docs: "/docs/", steps: STEPS, states: EN_STATES, claims: EN_CLAIMS },
  { page: "es/method.html", docs: "/docs/es/", steps: STEPS, states: ES_STATES, claims: ES_CLAIMS },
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

it("is where The method in the home menu leads, in both languages", () => {
  expect(read("index.html")).toMatch(/<nav\b[^>]*aria-label="Main"[^>]*>\s*<a\b[^>]*href="\/method"[^>]*>The method<\/a>/);
  expect(read("es/index.html")).toMatch(/<nav\b[^>]*aria-label="Principal"[^>]*>\s*<a\b[^>]*href="\/es\/method"[^>]*>El método<\/a>/);
});

describe.each(PAGES)("How it works ($page)", ({ page, docs, steps: STEP_IDS, states, claims }) => {
  const html = read(page);
  const steps = stepsOf(html);

  it("tells the life of a card in order", () => {
    expect(steps.map((s) => s.id)).toEqual(STEP_IDS);
  });

  it.each(STEP_IDS)("%s: a title, what happens, and its rules tagged gate, advice or coming", (id) => {
    const body = steps.find((s) => s.id === id)?.body ?? "";
    expect(body).toMatch(/<h2>[^<]+/);
    expect(body).toMatch(/<p class="what">/);
    const tags = [...body.matchAll(/<b class="tag (\w+)">/g)].map(([, tag]) => tag);
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.filter((tag) => !TAGS.includes(tag))).toEqual([]);
  });

  // HU-6206: the cycle drives itself from the top of the steps.
  it("explains at the top that --cycle launches each step by outcome and events --follow shows it live", () => {
    const top = plainText(html.match(/<main\b[^>]*>([\s\S]*?)<ol class="life">/)?.[1] ?? "");
    expect(top).toMatch(/kj test --card\s+(?:<id>|[\w-]+)\s+--cycle/);
    expect(top).toMatch(claims.cycleOutcome);
    expect(top).toMatch(claims.cycleSpan);
    expect(top).not.toMatch(claims.stepsRunThemselves);
    expect(top).toMatch(/kj hu events --card\s+(?:<id>|[\w-]+)\s+--follow/);
    expect(top).toMatch(claims.live);
    expect(plainText(html)).not.toMatch(claims.agentLaunchesEvery);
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

  it("numbers card through release from 01 to 12, leaves next unnumbered, and marks coming with a plus", () => {
    const numbered = steps.filter((s) => s.id !== "next" && s.id !== "coming");
    expect(numbered.map((s) => s.body.match(/<span class="n">([^<]+)<\/span>/)?.[1])).toEqual(
      numbered.map((_, i) => String(i + 1).padStart(2, "0")),
    );
    expect(steps.find((s) => s.id === "coming")?.body.match(/<span class="n">([^<]+)<\/span>/)?.[1]).toBe("+");
    const nextN = steps.find((s) => s.id === "next")?.body.match(/<span class="n">([^<]*)<\/span>/)?.[1] ?? "";
    expect(nextN).not.toMatch(/\d/);
  });

  // HU-6206: the state machine shipped; only the signed exception in next remains coming.
  it("tells the card state machine in next as shipped, with only the signed exception coming", () => {
    const body = steps.find((s) => s.id === "next")?.body ?? "";
    const text = plainText(body);
    const rules = [...body.matchAll(/<li><b class="tag (\w+)">[^<]*<\/b><span>([\s\S]*?)<\/span><\/li>/g)];
    const soonRules = rules.filter(([, tag]) => tag === "soon").map(([, , rule]) => plainText(rule));
    const heading = plainText(body.match(/<h2>([\s\S]*?)<\/h2>/)?.[1] ?? "");
    expect(heading).not.toMatch(/^(?:Coming|En camino|Next|Lo siguiente)\b/i);
    expect(text).not.toMatch(/\b(?:Being built|En construcci[oó]n)\b/i);
    expect(text).toContain("kj next --card");
    expect(text).toMatch(claims.nextPrints);
    expect(text).toMatch(claims.outOfOrder);
    expect(text).toMatch(claims.solomonSettled);
    expect(soonRules).toHaveLength(1);
    expect(soonRules[0]).toMatch(claims.signedException);
    expect(rules.filter(([, tag]) => tag !== "soon").length).toBeGreaterThanOrEqual(3);
  });

  it("links the states in next to their steps on the page", () => {
    const area = stateAreaOf(steps.find((s) => s.id === "next")?.body ?? "");
    const listsHtml = extractLists(area).map((l) => l.raw).join("\n");
    const pageIds = new Set(steps.map((s) => s.id));
    expect(NEXT_LINKS.filter((id) => !new RegExp(`<a\\b[^>]*href=["']#${id}["']`, "i").test(listsHtml))).toEqual([]);
    expect(NEXT_LINKS.filter((id) => !pageIds.has(id))).toEqual([]);
  });

  // HU-6206: only what ADR 0090 still has open stays in the coming block.
  it("lists in the coming block only what ADR 0090 still has open", () => {
    const body = steps.find((s) => s.id === "coming")?.body ?? "";
    const text = plainText(body);
    const tags = [...body.matchAll(/<b class="tag (\w+)">/g)].map(([, tag]) => tag);
    expect(tags).toHaveLength(3);
    expect(new Set(tags)).toEqual(new Set(["soon"]));
    expect(claims.comingChecks.filter((re) => !re.test(text))).toEqual([]);
    expect(text).not.toMatch(/kj next --card|kj pr --card|kj commit --card|kj hu add --from|--cycle|ADR 0087|state machine|m[aá]quina de estados/i);
  });

  it("keeps the coming tag for the coming block and the one signed exception in next", () => {
    const tagged = steps.filter((s) => s.id !== "coming" && s.id !== "next" && s.body.includes('class="tag soon"'));
    expect(tagged.map((s) => s.id)).toEqual([]);
  });

  // KJL-TSK-0187 & HU-6206: Linear board and card-writer role via kj hu add --from.
  it("tells that the board can be Linear and kj hu add --from writes the card", () => {
    const text = plainText(steps.find((s) => s.id === "card")?.body ?? "");
    expect(text).toMatch(/Linear/);
    expect(text).toContain("kj login linear");
    expect(text).toContain("kj hu add --from");
    expect(text).not.toMatch(/kj hu add "[^"]+" --tier\b/);
    expect(claims.cardChecks.filter((re) => !re.test(text))).toEqual([]);
  });

  // HU-6206: test names all runners in src/test/red-check.js and never says vitest only.
  it("names all red-check runners in test and does not say vitest only", () => {
    const text = plainText(steps.find((s) => s.id === "test")?.body ?? "");
    expect(text).not.toMatch(/\bvitest only\b|\bsolo con vitest\b/i);
    expect(RED_RUNNERS.filter((re) => !re.test(text))).toEqual([]);
  });

  it("marks writing the tests first as a gate in test, not advice", () => {
    const body = steps.find((s) => s.id === "test")?.body ?? "";
    const testRules = [...body.matchAll(/<li><b class="tag (\w+)">[^<]*<\/b><span>([\s\S]*?)<\/span><\/li>/g)];
    const gates = testRules.filter(([, tag]) => tag === "gate").map(([, , rule]) => plainText(rule));
    const allHints = [...lifeOf(html).matchAll(/<li><b class="tag hint">[^<]*<\/b><span>([\s\S]*?)<\/span><\/li>/g)].map(([, r]) => plainText(r));
    expect(gates.some((r) => /kj code --card/.test(r) && claims.testsFirstGate.test(r))).toBe(true);
    expect(allHints.filter((r) => claims.testsFirstHint.test(r))).toEqual([]);
  });

  // HU-6206: kj commit --card writes the message and commits only reviewed files; size is per commit with no PR ceiling.
  it("tells kj commit --card and per-commit size with no pull request ceiling", () => {
    const body = steps.find((s) => s.id === "commit")?.body ?? "";
    const text = plainText(body);
    expect(body).not.toMatch(/<h2>[^<]*pull request/i);
    expect(body).not.toContain("git commit -m");
    expect(text).toContain("kj commit --card");
    expect(text).toMatch(claims.commitWrites);
    expect(text).toMatch(claims.oneTaskOnePr);
    expect(text).toMatch(/\b200\b[\s\S]*\b400\b/);
    expect(plainText(html)).not.toMatch(/\b2000\b|\b4000\b/);
  });

  // HU-6206: pr step describes kj pr --card and never merges.
  it("tells kj pr --card in its own step and that it never merges", () => {
    const text = plainText(steps.find((s) => s.id === "pr")?.body ?? "");
    expect(text).toContain("kj pr --card");
    expect(claims.prChecks.filter((re) => !re.test(text))).toEqual([]);
  });

  // HU-6206: enforcement from 11 January 2027, mentioned once per page.
  it("states once per page that from 11 January 2027 governed repos need kj to commit and a kj review to merge", () => {
    const text = plainText(html);
    expect(text.match(new RegExp(claims.enforceDate.source, "gi")) ?? []).toHaveLength(1);
    expect(text).toMatch(claims.enforceCommit);
    expect(text).toMatch(claims.enforceMerge);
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
