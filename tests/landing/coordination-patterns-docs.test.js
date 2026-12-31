import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const docs = "apps/landing/docs/src/content/docs/";
const sections = (text) => text.split(/^##\s+/m).slice(1);

const languages = [
  ["English", "v4", /every card|each card/i, /on request|manual|partial|in part/i, /not use|unused/i,
    [/orchestrat/i, /sequential/i, /generat/i, /critic/i, /refin/i, /rout/i, /blackboard|shared state/i, /guardrail/i, /human/i, /debate/i],
    [/planner/i, /consensus/i, /alternatives/i, /agent as a tool/i, /red team/i, /parallel/i, /transfer|handoff/i],
    [/supervis/i, /hierarch/i, /swarm/i, /auction/i, /vot/i, /group chat/i, /event bus/i, /map.reduce/i]],
  ["Spanish", "es/v4", /cada card|cada tarjeta/i, /solicitud|petici[oó]n|manual|parcial/i, /no (?:se )?usa|no utiliza/i,
    [/orquestaci[oó]n/i, /secuencial/i, /generador/i, /cr[ií]tic/i, /refin/i, /enrut|router/i, /blackboard|estado compartido/i, /guardarra[ií]l|guardrail/i, /human/i, /debate/i],
    [/planificador/i, /consenso/i, /alternativas/i, /agente como herramienta/i, /red team|equipo rojo/i, /paralel/i, /transferencia|traspaso/i],
    [/supervisor/i, /jerarqu/i, /enjambre|swarm/i, /subasta/i, /votaci[oó]n/i, /chat grupal|chat de grupo/i, /bus de eventos|event bus/i, /map.reduce/i]],
];

describe.each(languages)("coordination patterns (%s)", (_language, dir, first, second, third, automatic, requested, absent) => {
  const page = `${docs}${dir}/coordination-patterns.md`;

  it("has title and description in frontmatter", () => {
    const text = read(page);
    expect(text).toMatch(/^---\s*\n[\s\S]*?^title:\s*\S/m);
    expect(text).toMatch(/^---\s*\n[\s\S]*?^description:\s*\S/m);
  });

  it("is linked from governance in the same language", () => {
    expect(read(`${docs}${dir}/governance.md`)).toContain(`/docs/${dir}/coordination-patterns/`);
  });

  it("presents the three groups in order and includes their patterns", () => {
    const groups = sections(read(page));
    expect(groups).toHaveLength(3);
    for (const [index, heading, patterns] of [[0, first, automatic], [1, second, requested], [2, third, absent]]) {
      expect(groups[index].split("\n")[0]).toMatch(heading);
      for (const pattern of patterns) expect(groups[index]).toMatch(pattern);
    }
  });

  it("names the commands and options for optional patterns in their group", () => {
    const group = sections(read(page))[1] ?? "";
    for (const command of ["kj hu add --from", "kj notebook", "kj tournament", "--score", "--judge", "--crown", "--design", "kj agent run", "kj audit --security"]) {
      expect(group, command).toContain(command);
    }
  });

  it("records the limits for reviews and consensus", () => {
    const groups = sections(read(page));
    expect(groups[0]).toMatch(/(?:3|three|tres)/i);
    expect(groups[0]).toMatch(/solomon/i);
    expect(groups[1]).toMatch(/(?:3|three|tres)/i);
  });

  it("avoids unmeasured figures and em dashes", () => {
    const text = read(page);
    expect(text).not.toMatch(/\d\s*%|\b\d+(?:[.,]\d+)?\s*(?:x|times|veces)\b/i);
    expect(text).not.toMatch(/—|&mdash;|&#8212;|&#x2014;/i);
  });
});

it("adds a translated entry beside gates and governance in the method menu", () => {
  const config = read("apps/landing/docs/astro.config.mjs");
  const group = config.split(/label:\s*['"]The method['"]/)[1]?.split(/\],/)[0] ?? "";
  expect(group).toMatch(/slug:\s*['"]v4\/gates['"]/);
  expect(group).toMatch(/slug:\s*['"]v4\/governance['"]/);
  expect(group).toMatch(/\{[^{}]*label:\s*['"][^'"]+['"][^{}]*slug:\s*['"]v4\/coordination-patterns['"][^{}]*translations:\s*\{\s*es:\s*['"][^'"]+['"]/);
});

it("uses the same kj commands and options in both translations", () => {
  const commands = (text) => [...text.matchAll(/`(kj [^`]+)`/g)].map((match) => match[1]).sort();
  expect(commands(read(`${docs}es/v4/coordination-patterns.md`))).toEqual(commands(read(`${docs}v4/coordination-patterns.md`)));
});
