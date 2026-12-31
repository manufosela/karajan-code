import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

function hasRecursiveRemoval(source) {
  const visit = (node) => {
    if (!node || typeof node !== "object") return false;
    if (node.type === "CallExpression") {
      const name = node.callee.type === "Identifier" ? node.callee.name : node.callee.property?.name;
      const options = node.arguments[1];
      if (["rmSync", "rm"].includes(name) && options?.type === "ObjectExpression" && options.properties.some(
        (property) => (property.key?.name ?? property.key?.value) === "recursive" && property.value?.value === true,
      )) return true;
    }
    return Object.values(node).some((value) => Array.isArray(value) ? value.some(visit) : visit(value));
  };
  return visit(parse(source, { sourceType: "unambiguous" }).program);
}

function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path) : /\.m?js$/.test(entry.name) ? [path] : [];
  });
}

describe("recursive folder cleanup", () => {
  it.each([
    ["fs.rmSync(dir, { recursive: true })", true],
    ["rmSync(\n dir,\n { force: true, recursive: true }\n)", true],
    ["await fsp.rm(dir, { recursive: true })", true],
    ["await rm(dir, { recursive: true })", true],
    ["fs.rmSync(file, { force: true }); fs.mkdirSync(dir, { recursive: true })", false],
    ["rmSync(file)", false],
    ["fs.rmSync(dir, { recursive: false })", false],
    ["// fs.rmSync(dir, { recursive: true })", false],
  ])("detects recursive removal in %s", (source, expected) => {
    expect(hasRecursiveRemoval(source)).toBe(expected);
  });

  it("uses removeFolder throughout e2e and scenarios", () => {
    const offenders = ["tests/e2e", "tests/scenarios"].flatMap(filesIn)
      .filter((file) => hasRecursiveRemoval(readFileSync(file, "utf8")));
    expect(offenders, `Use removeFolder in:\n${offenders.join("\n")}`).toEqual([]);
  });
});
