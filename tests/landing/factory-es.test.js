import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KJL-TSK-0164: the Factory article in Spanish, the same pieces as the English one, linked from both homes.
const read = (path) => readFileSync(new URL(`../../apps/landing/public/${path}`, import.meta.url), "utf8");
const ids = (html) => [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
const visible = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ");
const sectionText = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  if (start < 0) return "";
  const body = html.slice(html.indexOf(">", start) + 1);
  const end = body.search(/<[^>]*\bid="|<\/(?:ul|section|main)>/);
  return visible(end < 0 ? body : body.slice(0, end));
};

const TOPICS_ES = {
  workshops: [/taller|carril/i], agents: [/color/i, /figura/i], solomon: [/solomon|salom[oó]n/i],
  sentinel: [/sentinel/i, /mirador/i, /rayo|haz/i], gates: [/puerta|gate/i], review: [/revisi[oó]n/i],
  checks: [/tdd/i, /sonar/i], wall: [/pared|muro|tablero/i, /card|tarjeta/i],
  courier: [/dron/i, /pared|muro|tablero/i], warehouse: [/almac[eé]n/i], release: [/release/i, /mesa/i],
  booth: [/cabina|teletransporte/i], plumbers: [/fontanero/i, /cinta|pipeline/i], mailbox: [/buz[oó]n/i],
  coffee: [/caf[eé]/i, /carrito/i], atril: [/atril/i, /karagan/i], map: [/mapa/i, /\?map=1/],
  projects: [/panel/i, /proyecto/i], legend: [/leyenda|reparto/i], debate: [/debate/i, /mesa|cuaderno/i],
};

describe("the Spanish factory article", () => {
  const en = read("factory/index.html");
  const es = read("es/factory/index.html");
  const text = visible(es);
  const style = es.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";

  it("has the same sections as the English one", () => {
    expect(ids(es)).toEqual(ids(en));
  });

  it("is in Spanish, links to the replay and says how to run it", () => {
    expect(es).toContain('<html lang="es">');
    expect(es).toContain('href="/factory/play/"');
    expect(es).toContain("kj stage");
    expect(es).not.toMatch(/—|&mdash;|&#8212;|&#x2014;/i);
  });

  it("and the English one point to each other", () => {
    expect(es).toContain('<link rel="alternate" hreflang="en" href="/factory/">');
    expect(en).toContain('<link rel="alternate" hreflang="es" href="/es/factory/">');
    expect(en).toContain('href="/es/factory/" lang="es"');
  });

  it("retires the courier robot and pieces walking to the lane", () => {
    expect(text).not.toMatch(/\bmensajero\b|robot de recados/i);
    expect(text).not.toMatch(/baja hasta ese agente|va al carril para hacerlo|manda al taller|pieza de revisi[oó]n va al carril/i);
    for (const re of [/mirador/i, /ledger/i, /steward/i, /tdd/i, /sonar/i, /luz|luces|sem[aá]foro/i]) expect(text).toMatch(re);
  });

  it.each(Object.entries(TOPICS_ES))("describes %s in its section", (id, terms) => {
    const body = sectionText(es, id);
    expect(body.length).toBeGreaterThan(0);
    for (const re of terms) expect(body).toMatch(re);
  });

  it("shows the HU-6215 capture in Spanish with width, height and alt, and tells the real trace", () => {
    expect(es).not.toContain("3870");
    const img = es.match(/<img[^>]*src="\/img\/factory-hu-6215\.jpg"[^>]*>/)?.[0] ?? "";
    expect(img).toMatch(/\bwidth="\d+"/);
    expect(img).toMatch(/\bheight="\d+"/);
    const alt = img.match(/\balt="([^"]+)"/)?.[1] ?? "";
    expect(alt).toMatch(/HU-6215/);
    expect(alt).toMatch(/codex|rechaz/i);
    const real = es.slice(es.indexOf("<h2>Una tarea real"), es.indexOf("<h2>Qué es cada pieza"));
    expect(real).toContain("HU-6215");
    expect(real).not.toMatch(/--cycle|corri[oó] sola|debate del cuaderno/i);
    const items = [...(real.match(/<ol class="story">([\s\S]*?)<\/ol>/)?.[1] ?? "").matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, t]) => t);
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(items.length).toBeLessThanOrEqual(5);
    const story = items.join(" ");
    for (const re of [/bugfix-queue/, /Sentinel/, /codex/i, /Solomon/, /commit|ledger/i]) expect(story).toMatch(re);
  });

  it("keeps the shared top menu, flat colours, light and dark themes, and mobile viewport", () => {
    expect(es).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(es).toContain('<header class="top">');
    expect(es).toContain("/css/menu.css");
    expect(es).toContain("/js/menu.js");
    expect(style).toContain('[data-theme="dark"]');
    expect(style).toContain('[data-theme="light"]');
    expect(style).not.toMatch(/gradient|box-shadow|text-shadow|drop-shadow|backdrop-filter/i);
  });
});

describe("the home navigation", () => {
  it("links to the Factory in its own language", () => {
    expect(read("index.html")).toContain('<a href="/factory/">Factory</a>');
    expect(read("es/index.html")).toContain('<a href="/es/factory/">Factory</a>');
  });
});
