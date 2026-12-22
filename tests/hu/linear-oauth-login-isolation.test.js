// HU-5995: static guard against fixed Linear login ports and host-lane retryBrief(".") in tests; product keeps port 41917.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const TESTS = resolve(import.meta.dirname, ".."), OAUTH = resolve(TESTS, "../packages/board-linear/src/oauth-login.js");
const FNS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const callee = (n) => (n?.type === "Identifier" ? n.name : n?.type === "MemberExpression" && !n.computed ? n.property?.name : null);
const keyOf = (p) => (!p.computed && p.key?.type === "Identifier" ? p.key.name : p.key?.type === "StringLiteral" ? p.key.value : null);
const prop = (o, k) => (o?.type === "ObjectExpression" ? o.properties.find((p) => p.type === "ObjectProperty" && keyOf(p) === k)?.value : null);
const unwrap = (p) => (p?.type === "AssignmentPattern" ? p.left : p);
const walk = (n, fn) => { if (!n || typeof n !== "object") return; fn(n); for (const v of Object.values(n)) for (const c of Array.isArray(v) ? v : [v]) if (c?.type) walk(c, fn); };
function flagged(source, file = "<inline>") {
  const ast = parse(source, { sourceType: "module" }), optFns = new Map(), portFns = new Map(), hits = [];
  walk(ast, (n) => {
    const [name, fn] = n.type === "FunctionDeclaration" ? [n.id?.name, n] : n.type === "VariableDeclarator" && n.id?.type === "Identifier" ? [n.id.name, n.init] : [];
    if (!name || !FNS.has(fn?.type)) return;
    walk(fn.body, (c) => {
      if (c.type !== "CallExpression" || callee(c.callee) !== "loginLinear") return;
      const arg = c.arguments[0], pv = prop(arg, "port");
      fn.params.map(unwrap).forEach((p, i) => {
        if (p?.type === "ObjectPattern") optFns.set(name, i);
        else if (p?.type === "Identifier" && pv?.type === "Identifier" && pv.name === p.name) portFns.set(name, i);
        else if (p?.type === "Identifier" && (arg?.name === p.name || pv?.object?.name === p.name || arg?.properties?.some((pr) => pr.type === "SpreadElement" && pr.argument?.name === p.name))) optFns.set(name, i);
      });
    });
  });
  walk(ast, (n) => {
    if (n.type !== "CallExpression") return;
    const name = callee(n.callee);
    const portArg = name === "loginLinear" ? prop(n.arguments[0], "port") : optFns.has(name) ? prop(n.arguments[optFns.get(name)], "port") : portFns.has(name) ? n.arguments[portFns.get(name)] : null;
    if (portArg?.type === "NumericLiteral") hits.push(`${name}(port=${portArg.value})`);
    if (name === "retryBrief" && prop(n.arguments[0], "projectDir")?.type === "StringLiteral" && prop(n.arguments[0], "projectDir").value === ".") hits.push('retryBrief(projectDir=".")');
  });
  return hits.map((h) => (file === "<inline>" ? h : `${file}: ${h}`));
}
describe("HU-5995: machine-state isolation guard and Linear default port", () => {
  it("no tests/**/*.test.js hardcodes a loginLinear port or calls retryBrief on projectDir '.'", () => {
    expect(readdirSync(TESTS, { recursive: true }).filter((f) => f.endsWith(".test.js")).sort().flatMap((f) => flagged(readFileSync(join(TESTS, f), "utf8"), f))).toEqual([]);
  });
  it.each([
    ["direct loginLinear", `loginLinear({ port: 41916 });`, ["loginLinear(port=41916)"]],
    ["member loginLinear", `linear.loginLinear({ port: 41917 });`, ["loginLinear(port=41917)"]],
    ["options helper", `const run = (o) => linear.loginLinear({ ...o }); run({ port: 41917 });`, ["run(port=41917)"]],
    ["positional helper", `const login = (fn, port) => loginLinear({ openBrowser: fn, port }); login(f, 41916);`, ["login(port=41916)"]],
    ["dynamic port", `const run = (o) => loginLinear({ port, ...o }); run({ env: {} }); loginLinear({ port });`, []],
    ["retryBrief dot", `retryBrief({ projectDir: ".", logger, run });`, ['retryBrief(projectDir=".")']],
    ["retryBrief tmpdir", `retryBrief({ projectDir: dir, logger, run });`, []],
  ])("pins detector on %s", (_label, src, expected) => expect(flagged(src)).toEqual(expected));
  it("keeps 41917 as the default port of loginLinear in packages/board-linear", () => {
    const { body } = parse(readFileSync(OAUTH, "utf8"), { sourceType: "module" }).program;
    const consts = new Map(body.filter((s) => s.type === "VariableDeclaration").flatMap((s) => s.declarations).filter((d) => d.id?.type === "Identifier" && d.init?.type === "NumericLiteral").map((d) => [d.id.name, d.init.value]));
    const fn = body.find((s) => s.type === "ExportNamedDeclaration" && s.declaration?.id?.name === "loginLinear")?.declaration;
    const p = unwrap(fn?.params[0])?.properties?.find((pr) => pr.type === "ObjectProperty" && keyOf(pr) === "port")?.value;
    expect(p?.type === "AssignmentPattern" ? (p.right.type === "NumericLiteral" ? p.right.value : consts.get(p.right.name)) : null).toBe(41917);
  });
});
