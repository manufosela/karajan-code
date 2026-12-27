import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0159 (ADR 0052): /factory/ explains the scene and /factory/play/ shows it full screen.
const read = (path) => readFileSync(new URL(`../../apps/landing/public/factory/${path}`, import.meta.url), "utf8");
const visible = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ");
const sectionText = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  if (start < 0) return "";
  const body = html.slice(html.indexOf(">", start) + 1);
  const end = body.search(/<[^>]*\bid="|<\/(?:ul|section|main)>/);
  return visible(end < 0 ? body : body.slice(0, end));
};

const LINKED_IDS = ["workshops", "sentinel", "gates", "review", "checks", "wall", "courier", "atril", "map"];
const NEW_IDS = ["agents", "solomon", "warehouse", "release", "booth", "plumbers", "mailbox", "coffee", "projects", "legend", "debate"];
const TOPICS = {
  workshops: [/workshop|lane/i], agents: [/colou?r/i, /figure/i], solomon: [/solomon/i],
  sentinel: [/sentinel/i, /lookout/i, /beam/i], gates: [/gate/i], review: [/review/i], checks: [/tdd/i, /sonar/i],
  wall: [/wall/i, /card/i], courier: [/drone/i, /wall/i], warehouse: [/warehouse/i], release: [/release/i, /table/i],
  booth: [/teleport|booth/i], plumbers: [/plumber/i, /belt|pipeline/i], mailbox: [/mailbox/i], coffee: [/coffee/i, /cart/i],
  atril: [/atril/i, /karagan/i], map: [/map/i, /\?map=1/], projects: [/panel/i, /project/i], legend: [/legend|cast/i],
  debate: [/debate/i, /table|notebook/i],
};

describe("the factory scene page", () => {
  it("lives at /factory/play/ and loads the starter next to the scene", () => {
    const play = read("play/index.html");
    expect(play).toMatch(/<script type="module" src="\.\.\/replay\.js\?v=[0-9a-f]{10}"><\/script>/);
    expect(play).toMatch(/"three":\s*"\/factory\/three-stage\.min\.js\?v=[0-9a-f]{10}"/);
  });

  it("finds the scene, the trace and their style from the starter's own URL", () => {
    const replay = read("replay.js");
    for (const file of ["stage.json", "demo-hu-3870.json"]) expect(replay).toContain(`new URL('./${file}', import.meta.url)`);
    expect(replay).not.toMatch(/fetch\('\.\//);
  });
});

describe("the factory article", () => {
  const article = read("index.html");
  const text = visible(article);
  const style = article.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";

  it("links to the full-screen replay and says how to run it locally", () => {
    expect(article).toContain('href="/factory/play/"');
    expect(article).toContain("kj stage");
    expect(article).not.toMatch(/—|&mdash;|&#8212;|&#x2014;/i);
  });

  it("keeps every linked id and adds a section for every scene piece", () => {
    const ids = [...article.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
    for (const id of [...LINKED_IDS, ...NEW_IDS]) expect(ids).toContain(id);
  });

  it("retires the courier robot and pieces walking to the lane", () => {
    expect(text).not.toMatch(/\bcourier\b|\berrand robot\b/i);
    expect(text).not.toMatch(/goes down to that agent|walks to the lane|sends it to the workshop|review piece walks to the lane/i);
    for (const re of [/lookout/i, /ledger/i, /steward/i, /tdd/i, /sonar/i, /light/i]) expect(text).toMatch(re);
  });

  it.each(Object.entries(TOPICS))("describes %s in its section", (id, terms) => {
    const body = sectionText(article, id);
    expect(body.length).toBeGreaterThan(0);
    for (const re of terms) expect(body).toMatch(re);
  });

  it("keeps the shared top menu, flat colours, light and dark themes, and mobile viewport", () => {
    expect(article).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(article).toContain('<header class="top">');
    expect(article).toContain("/css/menu.css");
    expect(article).toContain("/js/menu.js");
    expect(style).toContain('[data-theme="dark"]');
    expect(style).toContain('[data-theme="light"]');
    expect(style).not.toMatch(/gradient|box-shadow|text-shadow|drop-shadow|backdrop-filter/i);
  });
});
