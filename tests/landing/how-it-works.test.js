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
const PAGES = [
  { page: "method.html", docs: "/docs/", steps: STEPS },
  { page: "es/method.html", docs: "/docs/es/", steps: STEPS },
];

const stepsOf = (html) => [...html.matchAll(/<li class="step[^"]*" id="([\w-]+)">([\s\S]*?)<\/li>\s*(?=<li class="step|<\/ol>)/g)]
  .map(([, id, body]) => ({ id, body }));
const docsPage = (href) => {
  const path = href.replace(/^\/docs\//, "").replace(/#.*$/, "").replace(/\/$/, "") || "index";
  return [".md", ".mdx", "/index.md", "/index.mdx"].some((ext) => existsSync(new URL(path + ext, docsDir)));
};

it("is where How it works in the home menu leads, in both languages", () => {
  expect(read("index.html")).toMatch(/<nav aria-label="Main">\s*<a href="\/method">How it works<\/a>/);
  expect(read("es/index.html")).toMatch(/<nav aria-label="Principal">\s*<a href="\/es\/method">Cómo funciona<\/a>/);
});

describe.each(PAGES)("How it works ($page)", ({ page, docs, steps: STEP_IDS }) => {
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

  it("writes no em dash", () => {
    expect(html).not.toMatch(/—|&mdash;/);
  });
});
