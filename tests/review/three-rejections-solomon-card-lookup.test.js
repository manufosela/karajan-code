// HU-5988: guard against Vitest's async vi.mock + concurrent Promise.all(import(...)) race.
import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const TESTS_DIR = path.resolve(import.meta.dirname, "..");
const FN_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const isCall = (n, o, p) => n?.type === "CallExpression" && n.callee?.type === "MemberExpression" && !n.callee.computed && n.callee.object?.name === o && n.callee.property?.name === p;
const dynImportArg = (n) => (n?.type === "ImportExpression" ? n.source : n?.type === "CallExpression" && n.callee?.type === "Import" ? n.arguments[0] : null);
const importSpec = (n) => { const a = dynImportArg(n); return a?.type === "StringLiteral" ? a.value : null; };
const propName = (k, comp) => (!comp && k?.type === "Identifier" ? k.name : k?.type === "StringLiteral" ? k.value : null);
const isViFn = (n) => isCall(n, "vi", "fn") || (n?.type === "CallExpression" && n.callee?.type === "MemberExpression" && isViFn(n.callee.object));
const assignPair = (n) => (n.type === "VariableDeclarator" ? [n.id, n.init] : n.type === "AssignmentExpression" ? [n.left, n.right] : []);

function walk(node, visit, stopAtFn = false) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const val of Object.values(node)) {
    for (const c of Array.isArray(val) ? val : [val]) if (c?.type && !(stopAtFn && FN_TYPES.has(c.type))) walk(c, visit, stopAtFn);
  }
}

function flagged(source, file = "<inline>") {
  let ast;
  try { ast = parse(source, { sourceType: "module" }); }
  catch (err) { throw new Error(`Parse error in ${file}: ${err.message}`, { cause: err }); }
  let concurrent = false;
  const asyncInline = [], taken = new Map(), namespaces = new Map();
  const addTaken = (spec, name) => { if (spec && name) (taken.get(spec) ?? taken.set(spec, new Set()).get(spec)).add(name); };
  const bindPat = (pat, spec) => {
    if (pat?.type === "ObjectPattern") pat.properties.forEach((p) => p.type === "ObjectProperty" && addTaken(spec, propName(p.key, p.computed)));
    else if (pat?.type === "Identifier" && spec) namespaces.set(pat.name, spec);
  };
  walk(ast, (n) => {
    if (isCall(n, "Promise", "all") && n.arguments[0]?.type === "ArrayExpression") {
      let imports = 0;
      walk(n.arguments[0], (c) => { if (dynImportArg(c)) imports += 1; });
      if (imports >= 2) concurrent = true;
    }
    if (isCall(n, "vi", "mock") && n.arguments[1]?.async && FN_TYPES.has(n.arguments[1].type)) {
      const spec = n.arguments[0]?.type === "StringLiteral" ? n.arguments[0].value : importSpec(n.arguments[0]);
      const body = n.arguments[1].body;
      const objs = body?.type === "ObjectExpression" ? [body] : [];
      if (body?.type === "BlockStatement") walk(body, (r) => { if (r.type === "ReturnStatement" && r.argument?.type === "ObjectExpression") objs.push(r.argument); }, true);
      for (const o of objs) for (const p of o.properties) if (p.type === "ObjectProperty" && isViFn(p.value)) {
        const name = propName(p.key, p.computed);
        if (spec && name) asyncInline.push([spec, name]);
      }
    }
    if (n.type === "ImportDeclaration" && n.source?.type === "StringLiteral") for (const s of n.specifiers) {
      if (s.type === "ImportSpecifier") addTaken(n.source.value, s.imported.name ?? s.imported.value);
      else if (s.type === "ImportDefaultSpecifier") addTaken(n.source.value, "default");
      else if (s.type === "ImportNamespaceSpecifier") namespaces.set(s.local.name, n.source.value);
    }
    const [lhs, rhs] = assignPair(n), awaited = rhs?.type === "AwaitExpression" ? rhs.argument : null;
    if (lhs && awaited && importSpec(awaited)) bindPat(lhs, importSpec(awaited));
    else if (lhs?.type === "ArrayPattern" && isCall(awaited, "Promise", "all") && awaited.arguments[0]?.type === "ArrayExpression") {
      lhs.elements.forEach((el, i) => bindPat(el, importSpec(awaited.arguments[0].elements[i])));
    }
    if (n.type === "MemberExpression" && n.object?.type === "AwaitExpression" && importSpec(n.object.argument)) {
      addTaken(importSpec(n.object.argument), propName(n.property, n.computed));
    }
  });
  if (!concurrent || !asyncInline.length) return [];
  if (namespaces.size) walk(ast, (n) => {
    if (n.type === "MemberExpression" && n.object?.type === "Identifier" && namespaces.has(n.object.name)) addTaken(namespaces.get(n.object.name), propName(n.property, n.computed));
    const [lhs, rhs] = assignPair(n);
    if (lhs?.type === "ObjectPattern" && rhs?.type === "Identifier" && namespaces.has(rhs.name)) bindPat(lhs, namespaces.get(rhs.name));
  });
  return [...new Set(asyncInline.filter(([spec, name]) => taken.get(spec)?.has(name)).map(([, name]) => name))];
}

describe("async vi.mock factory with concurrent Promise.all imports guard (HU-5988)", () => {
  it("no tests/**/*.test.js creates an inline vi.fn() inside an async vi.mock factory while importing concurrently", () => {
    const hits = fs.readdirSync(TESTS_DIR, { recursive: true }).filter((f) => f.endsWith(".test.js")).sort()
      .flatMap((file) => flagged(fs.readFileSync(path.join(TESTS_DIR, file), "utf8"), file).map((name) => `${file}: ${name}`));
    expect(hits, "Make these mocks in vi.hoisted() and return them from the async vi.mock factory").toEqual([]);
  });
  it.each([
    ["flagged (dynamic)", `vi.mock("./a.js", async (o) => ({ ...(await o()), fnA: vi.fn() })); const [{ fnA }] = await Promise.all([import("./a.js"), import("./b.js")]);`, ["fnA"]],
    ["flagged (static)", `import { fnA } from "./a.js"; vi.mock("./a.js", async (o) => ({ ...(await o()), fnA: vi.fn() })); await Promise.all([import("./b.js"), import("./c.js")]);`, ["fnA"]],
    ["hoisted mock", `const { fnA } = vi.hoisted(() => ({ fnA: vi.fn() })); vi.mock("./a.js", async (o) => ({ ...(await o()), fnA })); const [{ fnA: m }] = await Promise.all([import("./a.js"), import("./b.js")]);`, []],
    ["sync factory", `vi.mock("./a.js", () => ({ fnA: vi.fn() })); const [{ fnA }] = await Promise.all([import("./a.js"), import("./b.js")]);`, []],
    ["mock never taken", `vi.mock("./a.js", async (o) => ({ ...(await o()), fnA: vi.fn() })); await Promise.all([import("./a.js"), import("./b.js")]);`, []],
    ["no concurrent import", `vi.mock("./a.js", async (o) => ({ ...(await o()), fnA: vi.fn() })); const { fnA } = await import("./a.js");`, []],
  ])("flagged() pins %s", (_label, source, expected) => { expect(flagged(source)).toEqual(expected); });
  it("fails and names the file on a parse error", () => { expect(() => flagged("import {{{", "MARKER_BROKEN.test.js")).toThrow(/MARKER_BROKEN\.test\.js/); });
});
