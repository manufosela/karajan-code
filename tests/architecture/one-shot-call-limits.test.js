import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const root = join(process.cwd(), "src");
const forwards = new Set([
  "brain/with-brain-recovery.js", "commands/code.js",
  "mcp/handlers/direct-handlers.js", "hu/coder-runs.js",
]);

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (node.type) visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (["loc", "start", "end", "comments", "tokens"].includes(key)) continue;
    if (Array.isArray(value)) value.forEach((item) => walk(item, visit));
    else if (value && typeof value === "object") walk(value, visit);
  }
}

function missingLimits(source, file) {
  const ast = parse(source, { sourceType: "module", plugins: ["jsx"] });
  const declarations = new Map();
  walk(ast, (node) => {
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier") declarations.set(node.id.name, node.init);
  });
  const properties = (node, seen = new Set()) => {
    if (!node) return new Set();
    if (node.type === "Identifier" && !seen.has(node.name)) {
      seen.add(node.name);
      return properties(declarations.get(node.name), seen);
    }
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "callLimits") return new Set(["silenceTimeoutMs", "timeoutMs"]);
    if (node.type !== "ObjectExpression") return new Set();
    const found = new Set();
    for (const prop of node.properties) {
      if (prop.type === "SpreadElement") for (const name of properties(prop.argument, seen)) found.add(name);
      else if (!prop.computed) found.add(prop.key.name ?? prop.key.value);
    }
    return found;
  };
  const missing = [];
  walk(ast, (node) => {
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.callee.computed || !["runTask", "reviewTask"].includes(node.callee.property.name)) return;
    const arg = node.arguments[0];
    if (forwards.has(file) && arg?.type === "Identifier" && ["args", "taskArgs"].includes(arg.name)) return;
    const found = properties(arg);
    const absent = ["silenceTimeoutMs", "timeoutMs"].filter((name) => !found.has(name));
    if (absent.length) missing.push(`${file}:${node.loc.start.line}: missing ${absent.join(", ")}`);
  });
  return missing;
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : entry.name.endsWith(".js") ? [path] : [];
  });
}

describe("one-shot agent call limits", () => {
  it("reports the file, line and either missing limit", () => {
    const missing = missingLimits("agent.runTask({ timeoutMs: 42 });\nagent.reviewTask({ silenceTimeoutMs: 42 });", "example.js");
    expect(missing).toEqual(["example.js:1: missing silenceTimeoutMs", "example.js:2: missing timeoutMs"]);
  });

  it("requires both limits at every one-shot call in src", () => {
    const missing = files(root).flatMap((file) => missingLimits(readFileSync(file, "utf8"), relative(root, file)));
    expect(missing).toEqual([]);
  });
});
