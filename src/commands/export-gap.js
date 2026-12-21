// HU-5953 (ADR 0090): new JS/TS exports no test file names, kept by the tester contract for kj test --retry.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { parseLoose } from "../steward/phantom-coverage.js";
import { treeChanges } from "../usage/tree-lines.js";
import { testFiles, workingTreeFiles } from "../test/contract.js";

const SOURCE = /(?<!\.d)\.[cm]?[jt]sx?$/;
const gapFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.gap.json`);

const bindings = (node) => {
  if (!node) return [];
  if (node.type === "Identifier") return [node.name];
  if (node.type === "ObjectPattern") return node.properties.flatMap((p) => bindings(p.value ?? p.argument));
  if (node.type === "ArrayPattern") return node.elements.flatMap(bindings);
  return bindings(node.left ?? node.argument);
};

/** The names a declaration binds: a variable declaration's patterns, any other declaration's id. */
const boundBy = (node) => (node.type === "VariableDeclaration" ? node.declarations.flatMap((d) => bindings(d.id)) : bindings(node.id));

// Runtime declarations named by their id: TS enums and namespaces are values, type aliases and interfaces are not.
const NAMED = new Set(["FunctionDeclaration", "ClassDeclaration", "TSEnumDeclaration", "TSModuleDeclaration"]);

const declared = (node) => {
  if (!node || node.declare) return [];
  return node.type === "VariableDeclaration" || NAMED.has(node.type) ? boundBy(node) : [];
};

// What compiling TS erases: types, overload signatures, `declare`d declarations and type imports.
const ERASED = new Set(["TSInterfaceDeclaration", "TSTypeAliasDeclaration", "TSDeclareFunction"]);
const isErased = (node) => Boolean(node.declare) || ERASED.has(node.type) || node.importKind === "type";

/** The local bindings a top-level statement makes, each marked when the compiled module keeps no value of it. */
const locals = (node) => {
  if (node.type === "ImportDeclaration") return node.specifiers.map((s) => ({ name: s.local.name, erased: isErased(node) || isErased(s) }));
  const decl = node.declaration ?? node;
  return boundBy(decl).map((name) => ({ name, erased: isErased(decl) }));
};

/** The module's top-level names only erased bindings make: an interface merged with a same-named value stays a value. */
function typeOnlyLocals(body) {
  const [erased, kept] = [new Set(), new Set()];
  for (const local of body.flatMap(locals)) (local.erased ? erased : kept).add(local.name);
  return erased.difference(kept);
}

/** A default export's names: its declaration's, or the local binding an identifier names unless it is type-only. */
const defaulted = (node, typeOnly) => {
  if (node.type !== "Identifier") return declared(node);
  return typeOnly.has(node.name) ? [] : [node.name];
};

/** A specifier's names: a local binding exported as default keeps its own, a default re-exported from another module is no binding of this file. */
const specified = (s, source) => {
  const name = s.exported.name ?? s.exported.value;
  if (name !== "default") return [name];
  return source ? [] : [s.local.name];
};

/** An export list's names but its type exports and its type-only locals; a re-export from another module is not resolved here. */
const listed = (node, typeOnly) => node.specifiers
  .filter((s) => node.exportKind !== "type" && s.exportKind !== "type" && (node.source || !typeOnly.has(s.local.name)))
  .flatMap((s) => specified(s, node.source));

// Only the module's top level exports: inside a TS namespace or an ambient block, `export` names a member.
function exportsOf(source, file) {
  const { body } = parseLoose(source, file).program;
  const typeOnly = typeOnlyLocals(body);
  const names = new Set();
  for (const n of body) {
    if (n.type === "ExportNamedDeclaration") [...declared(n.declaration), ...listed(n, typeOnly)].forEach((name) => names.add(name));
    if (n.type === "ExportDefaultDeclaration") defaulted(n.declaration, typeOnly).forEach((name) => names.add(name));
  }
  return names;
}

const headSource = (projectDir, file) => {
  try {
    return execFileSync("git", ["show", `HEAD:./${file}`], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch { return ""; } // not in HEAD: a new file, every export of it is added
};

function addedExports(projectDir, file, logger) {
  try {
    const before = exportsOf(headSource(projectDir, file), file);
    const after = exportsOf(fs.readFileSync(join(projectDir, file), "utf8"), file);
    return [...after.difference(before)].map((name) => ({ name, file }));
  } catch (err) {
    logger.warn(`export gap: ${file} skipped, it cannot be read (${err.message.split("\n")[0]})`);
    return [];
  }
}

/** The entries of `exports` whose name is no word of any test file of the tree. */
function unnamed(projectDir, contract, exports) {
  const words = new Set(testFiles(workingTreeFiles(projectDir), contract)
    .flatMap((file) => fs.readFileSync(join(projectDir, file), "utf8").match(/[\p{L}\p{N}_$]+/gu) ?? []));
  return exports.filter(({ name }) => !words.has(name));
}

function writeGap(projectDir, cardId, gap) {
  const file = gapFile(projectDir, cardId);
  if (!gap.length) return fs.rmSync(file, { force: true });
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(gap, null, 2)}\n`);
}

/** The recorded gap of the card, empty with none; a file kj cannot read throws. */
export function readGap(projectDir, cardId) {
  const file = gapFile(projectDir, cardId);
  if (!fs.existsSync(file)) return [];
  const gap = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(gap)) throw new Error(`the export gap of ${cardId} is not a list: run kj code --card ${cardId} again`);
  return gap;
}

const listGap = (gap) => gap.map(({ name, file }) => `${name} (${file})`).join(", ");
/** What the tester is asked about the gap; null with none. */
export const gapSection = (gap) => (gap.length ? `No test file names these new exports: ${listGap(gap)}. Write the tests that cover them.` : null);

/** kj code's check: records the card's gap afresh and returns what its notice says, "" with none. */
export function recordGap({ projectDir, contract, logger }) {
  try {
    const changed = treeChanges(projectDir, "HEAD").filter((c) => c.status !== "D").map((c) => c.path);
    const tests = new Set(testFiles(workingTreeFiles(projectDir), contract));
    const sources = changed.filter((path) => SOURCE.test(path) && !tests.has(path));
    const gap = unnamed(projectDir, contract, sources.flatMap((file) => addedExports(projectDir, file, logger)));
    writeGap(projectDir, contract.card, gap);
    return gap.length ? `No test names these new exports: ${listGap(gap)}. Next: kj test --card ${contract.card} --retry. ` : "";
  } catch (err) {
    logger.warn(`export gap: the new exports could not be checked (${err.message.split("\n")[0]})`);
    return "";
  }
}

/** After a recorded retry: the gap keeps only what no test file names yet. */
export function narrowGap({ projectDir, contract, logger }) {
  try {
    const gap = readGap(projectDir, contract.card);
    if (gap.length) writeGap(projectDir, contract.card, unnamed(projectDir, contract, gap));
  } catch (err) {
    logger.warn(`export gap: it could not be checked, it stays as it was (${err.message.split("\n")[0]})`);
  }
}
