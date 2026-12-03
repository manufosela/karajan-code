// Trust-boundary inventory for `kj audit` (HU-5292): where the code meets the outside world. Deterministic, no LLM, never throws.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parse } from "@babel/parser";

const MAX_FILE_BYTES = 256 * 1024, MAX_DEPTH = 8, MAX_SNIPPET = 160, MAX_UNREADABLE_KEPT = 20;
const JS_SOURCE = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]), HASH_COMMENT = new Set([".py", ".rb", ".php"]), SOURCE_EXT = JS_SOURCE.union(new Set([".go", ...HASH_COMMENT])); // `#` elsewhere: a private field
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", "vendor", ".kj", "tests", "test", "__tests__"]);
const TEST_FILE = /(\.(test|spec)\.[^.]+$)|(_test\.go$)|(^test_.*\.py$)/;
const SUBPROCESS_CALL = /\b(spawn|spawnSync|execFile|execFileSync|execa|execSync)\(|(\b(child_process|childProcess|cp)\.|(?<![\w$.]))exec\(/; // `/x/.exec(s)` is RegExp
const BOUNDARY_RULES = [ // `line` matches the line; `near`, if set, that line or one of the next `window`
  { kind: "network-listener", line: /\.listen\(|createServer\(|new WebSocketServer\(|http\.Server\(|\bapp\.run\(|http\.ListenAndServe\(/ },
  { kind: "subprocess", line: /\b(spawn|spawnSync|execFile|execFileSync|execa|execSync)\(|(\b(child_process|childProcess|cp)\.|(?<![\w$.]))exec\(|child_process|\bsubprocess\.|os\/exec/ },
  { kind: "subprocess-env", line: SUBPROCESS_CALL, near: /\benv\s*:|extendEnv/, window: 3 },
  { kind: "executed-config", line: /\.(ya?ml|json)['"`]/, near: /\b(command|cmd|script|hook|endpoint|url|webhook)s?\b/i, window: 3 },
  { kind: "write-outside-repo", line: /\b(writeFile|appendFile|mkdir|rename|rm|copyFile)(Sync)?\(/, near: /homedir\(|\bHOME\b|['"`]~|tmpdir\(|\/tmp\b|\/etc\b/, window: 0 },
  { kind: "hook-install", line: /core\.hooksPath|\.git\/hooks|settings\.json.*\bhooks\b|\bhooks\b.*settings\.json/ },
  { kind: "decision-asset", line: /\b(readFile|writeFile)(Sync)?\(|\bexistsSync\(|JSON\.parse\(\s*read|\bopen(Sync)?\(/, near: /verdict|seal|trust|approv|allow(list)?|deny|policy|provenance|signature|token|secret|credential|hooks?|settings\.json|permission|lock/i, window: 2 }, // HU-5306: a file that gates decisions
  { kind: "user-input", line: /process\.argv|\breadline\b|process\.stdin|\breq\.(body|query|params)\b|\brequest\.form\b|\binput\(/ },
];

export async function collectTrustBoundaries(rootDir, logger = null) {
  try {
    if (!rootDir || !(await readdir(rootDir).then(() => true, () => false))) return { available: false, reason: `not a readable directory: ${rootDir}` };
    const boundaries = [], unreadable = []; // what could not be read is counted, never passed off as empty
    const files = await listSourceFiles(rootDir, 0, unreadable), unreadableDirs = unreadable.length;
    for (const file of files) {
      const content = await safeRead(file, unreadable);
      if (content !== null) boundaries.push(...scanContent(content, path.relative(rootDir, file)));
    }
    return { available: true, scanned: files.length - (unreadable.length - unreadableDirs), boundaries, byKind: countByKind(boundaries), unreadable: unreadable.slice(0, MAX_UNREADABLE_KEPT).map((p) => path.relative(rootDir, p)), unreadableCount: unreadable.length };
  } catch (err) {
    logger?.warn?.(`trust-boundaries collector failed: ${err.message}`); return { available: false, reason: `collector failed: ${err.message}` };
  }
}

function scanContent(content, file) {
  const raw = content.split("\n"), lines = blankComments(content, path.extname(file));
  return lines.flatMap((_, i) => BOUNDARY_RULES.filter((rule) => matchesRule(rule, lines, i))
    .map((rule) => ({ kind: rule.kind, file, line: i + 1, snippet: raw[i].trim().slice(0, MAX_SNIPPET) })));
}

const matchesRule = (rule, lines, i) => rule.line.test(lines[i]) && (!rule.near || lines.slice(i, i + rule.window + 1).some((l) => rule.near.test(l)));
function blankComments(content, ext) { // may over-report a commented call, never drops real code: no block-comment regex
  if (JS_SOURCE.has(ext)) return blankParsedComments(content).split("\n"); // a parser: `"/api/*"` in a string is no comment
  const lead = [...(ext === ".go" || ext === ".php" ? ["//"] : []), ...(HASH_COMMENT.has(ext) ? ["#"] : [])];
  return content.split("\n").map((text) => (lead.some((mark) => text.trimStart().startsWith(mark)) ? "" : text));
}
function blankParsedComments(content) { // unparseable: kept whole, over-reporting a commented call beats missing a real one
  let comments;
  try { comments = parse(content, { sourceType: "unambiguous", errorRecovery: true, plugins: ["typescript", "jsx"] }).comments; } catch { return content; }
  return comments.reduce((text, c) => text.slice(0, c.start) + text.slice(c.start, c.end).replaceAll(/[^\n]/g, " ") + text.slice(c.end), content);
}
const countByKind = (boundaries) => Object.fromEntries(Object.entries(Object.groupBy(boundaries, (b) => b.kind)).map(([kind, list]) => [kind, list.length]));
async function listSourceFiles(dir, depth, unreadable) {
  if (depth > MAX_DEPTH) { unreadable.push(`${dir} (depth limit)`); return []; } // dropped: the inventory is incomplete
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => { unreadable.push(dir); return []; }), out = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) out.push(...(await listSourceFiles(abs, depth + 1, unreadable)));
    else if (entry.isFile() && SOURCE_EXT.has(path.extname(entry.name)) && !TEST_FILE.test(entry.name)) out.push(abs);
  }
  return out;
}
async function safeRead(file, unreadable) { // too big or unreadable: null, counted in `unreadable`, never in `scanned`
  const text = await stat(file).then((s) => (s.size > MAX_FILE_BYTES ? null : readFile(file, "utf8"))).catch(() => null);
  if (text === null) unreadable.push(file);
  return text;
}
