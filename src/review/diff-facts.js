/**
 * KJC-TSK-1380 (#3207): facts about a diff computed without a model, each with its
 * file:line where it has one. The reviewer starts from them and keeps the judgement;
 * they inform, they never block on their own.
 */
import { scanText, loadPrivacyList } from "../privacy/scan.js";
import { printable } from "../trust/sensitive.js";

const MAX_SIZE_FACTS = 10;
export const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const CODE_FILE = /\.([cm]?[jt]sx?|py|go|rb|java|rs|php|cs|kt|swift)$/;
const DYNAMIC_IMPORT = /await\s+import\(\s*["'`]([^"'`]+)["'`]\s*\)/;
const STATIC_IMPORT = /^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm;
const DEP_LINE = /^\s*"([^"]+)":\s*"([^"]*)"\s*,?\s*$/;
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const NOT_DEPS = new Set(["name", "version", "description", "main", "module", "types", "license", "type", "node", "npm"]);
const PLAIN_NEW_PATH = / b\/(.+)$/;
// HU-5926: git C-quotes a path it cannot write plain (quote.c): the b side then ends the header, its quotes escaped.
const QUOTED_NEW_PATH = / "b\/((?:[^"\\]|\\.)*)"$/;
const QUOTED_PART = /\\([0-3][0-7]{2})|\\([abfnrtv"\\])|([^"\\]+)/gy;
const ESCAPED_BYTE = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, "\\": 92 };
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * HU-5926: a C-quoted path back to its name, as git's unquote_c_style reads it: an octal escape is a byte, the bytes are
 * UTF-8 (one that is not reads as U+FFFD, as Node reads git's own output). Null for an escape git never writes.
 */
function unquotePath(body) {
  const parts = [...body.matchAll(QUOTED_PART)];
  if (parts.reduce((length, [part]) => length + part.length, 0) !== body.length) return null;
  const bytes = parts.flatMap(([, octal, letter, text]) => {
    if (octal) return [Number.parseInt(octal, 8)];
    return letter ? [ESCAPED_BYTE[letter]] : [...utf8Encoder.encode(text)];
  });
  return utf8Decoder.decode(Uint8Array.from(bytes));
}

/** The file a "diff --git" header names: its b side, plain (b/<path>) or C-quoted ("b/<path>"). */
export function newPath(header) {
  const quoted = QUOTED_NEW_PATH.exec(header);
  return quoted ? unquotePath(quoted[1]) : (PLAIN_NEW_PATH.exec(header)?.[1] ?? null);
}

// The header names both sides: one path when they are the same, else a rename, whose two paths have a line each.
const PATH_LINE = /^(?:diff --git (?:"a\/(.+)" "b\/\1"|a\/(.+) b\/\2)|rename (?:from|to) (?:"(.+)"|(.+)))$/s;

/** HU-6364: the paths a file's section of git's diff names, unquoted (both of a rename); its header line when kj cannot read them. */
export function sectionPaths(section) {
  const lines = section.split("\n");
  const paths = lines.map((line) => PATH_LINE.exec(line)).filter(Boolean).map(([, quoted, plain, quotedName, name]) => plain ?? name ?? unquotePath(quoted ?? quotedName));
  return paths.length && paths.every(Boolean) ? paths : [lines[0]];
}

/** Added lines (with their line in the new file) and removed counts, per file. */
function parseDiff(diff) {
  const files = new Map();
  let current = null;
  let line = 0;
  let baseLine = 0;
  let name;
  for (const raw of String(diff).split("\n")) {
    if (raw.startsWith("diff --git ")) {
      name = newPath(raw);
      current = name ? { added: [], removed: 0, removedLines: [], isNew: false } : null;
      if (current) files.set(name, current);
      line = 1;
    } else if (current && (raw.startsWith("new file mode") || raw === "--- /dev/null")) {
      current.isNew = true; // HU-4872: a new file has no base to weaken
    } else if (raw.startsWith("+++ ")) {
      continue; // file header, not an added line (the file was named by "diff --git")
    } else if (raw.startsWith("@@")) {
      line = Number(/\+(\d+)/.exec(raw)?.[1] ?? 1);
      baseLine = Number(/-(\d+)/.exec(raw)?.[1] ?? 1);
    } else if (current && raw.startsWith("+")) {
      current.added.push({ line, text: raw.slice(1) });
      line += 1;
    } else if (current && raw.startsWith("-") && !raw.startsWith("---")) {
      current.removed += 1;
      current.removedLines.push({ line: baseLine, text: raw.slice(1) });
      baseLine += 1;
    } else if (current && raw.startsWith(" ")) {
      line += 1;
      baseLine += 1;
    }
  }
  return files;
}

function declaredDeps(readFile, name) {
  try {
    const pkg = JSON.parse(readFile(name));
    return new Set(DEP_SECTIONS.flatMap((s) => Object.keys(pkg[s] || {})));
  } catch { return null; } // unreadable: fall back to the shape of the line
}

function dependencyFacts(name, added, readFile) {
  if (!/(^|\/)package\.json$/.test(name)) return [];
  const deps = readFile ? declaredDeps(readFile, name) : null;
  return added.flatMap(({ line, text }) => {
    const m = DEP_LINE.exec(text);
    if (!m) return [];
    const isDep = deps ? deps.has(m[1]) : !NOT_DEPS.has(m[1]) && /^[\^~<>=*\d]|^(npm|workspace|file|git)/.test(m[2]);
    return isDep ? [{ kind: "new-dependency", file: name, line, text: `adds dependency ${m[1]}@${m[2]}` }] : [];
  });
}

function dynamicImportFacts(name, added, readFile) {
  if (!readFile) return [];
  let content;
  try { content = readFile(name); } catch { return []; }
  const staticSpecs = new Set([...content.matchAll(STATIC_IMPORT)].map((m) => m[1]));
  return added.flatMap(({ line, text }) => {
    const spec = DYNAMIC_IMPORT.exec(text)?.[1];
    return spec && staticSpecs.has(spec) ? [{ kind: "redundant-dynamic-import", file: name, line, text: `await import("${spec}") of a module this file already imports statically` }] : [];
  });
}

function secretFacts(name, added, list) {
  return added.flatMap(({ line, text }) => scanText(text, { list, source: name })
    .filter((f) => f.severity === "block" || f.type === "secret-assignment")
    .map((f) => ({ kind: "secret-shape", file: name, line, text: `${f.type}: ${f.masked}` })));
}

const ASSERTION = /^\s*(?:await\s+)?(expect|assert(?:\.\w+|[A-Z]\w*)?)\s*\(/;

/** HU-4872: what an assertion is about: expect(<subject>) or the assert call with its first argument. */
function assertionSubject(text) {
  const m = ASSERTION.exec(text);
  if (!m) return null;
  let depth = 1;
  let end = m[0].length;
  for (; end < text.length && depth > 0; end += 1) {
    if ("([{".includes(text[end])) depth += 1;
    else if (")]}".includes(text[end])) depth -= 1;
    else if (text[end] === "," && depth === 1 && m[1] !== "expect") break;
  }
  return `${m[1]}(${text.slice(m[0].length, end)}`;
}

/**
 * HU-5498: the assertion without the arguments of the first call in its subject (the input it checks), or null
 * when there is no such call. Brackets inside string literals do not count.
 */
function assertionFrame(text) {
  const line = text.trim();
  const subject = assertionSubject(line);
  // A template literal may nest others, which the mask below cannot follow: the end is not certain.
  if (!subject || line.includes("`")) return null;
  const head = ASSERTION.exec(line)[0].length;
  const code = line.replaceAll(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, (s) => "_".repeat(s.length));
  const call = /[\w$]\(/.exec(code.slice(head, head + subject.length));
  if (!call) return null;
  const start = head + call.index + call[0].length;
  let depth = 1;
  for (let end = start; end < code.length; end += 1) {
    if (code[end] === "(") depth += 1;
    else if (code[end] === ")") depth -= 1;
    // A slash up to here may open a regex or a comment whose brackets are not code: the end is not certain.
    if (depth === 0) return code.slice(0, end).includes("/") ? null : `${line.slice(0, start)}${line.slice(end)}`;
  }
  return null;
}

/** HU-5498: takes from the pool the first added assertion that differs from the removed one only in its input. */
function takeNewInput(addedByFrame, text) {
  const frame = assertionFrame(text);
  return frame ? addedByFrame.get(frame)?.shift() : undefined;
}

/**
 * HU-4872: an assertion an existing test loses. Added back as is to any test file of the diff (kept), it moved: no fact.
 * Another one added on its subject in the same file rewrites it: assertion-rewritten, for the reviewer.
 * HU-5498: failing that, so does one that only changes its input. Each covers one removed assertion, and one on a subject
 * the diff removes is that assertion moved or rewritten, never another one's new input. Neither: test-weakened.
 */
function testWeakenedFacts(name, f, kept, removedSubjects) {
  if (!TEST_FILE.test(name) || f.isNew) return [];
  const addedBySubject = Map.groupBy(f.added, (a) => assertionSubject(a.text));
  const onNewSubject = f.added.filter((a) => !removedSubjects.has(assertionSubject(a.text)));
  const addedByFrame = Map.groupBy(onNewSubject, (a) => assertionFrame(a.text));
  return f.removedLines.flatMap(({ line, text }) => {
    const subject = assertionSubject(text);
    const removed = text.trim();
    if (!subject || kept.has(removed)) return [];
    const rewrite = (addedBySubject.get(subject)?.[0] ?? takeNewInput(addedByFrame, text))?.text.trim();
    if (rewrite) return [{ kind: "assertion-rewritten", file: name, line, text: `rewrites the assertion ${removed} as ${rewrite}` }];
    return [{ kind: "test-weakened", file: name, line, text: `removes the assertion ${removed}` }];
  });
}

/**
 * @param {string} diff unified diff
 * @param {{ readFile?: (path: string) => string, list?: object }} [opts] readFile reads a file as it is after the diff
 */
export function diffFacts(diff, { readFile = null, list } = {}) {
  const files = parseDiff(diff);
  const names = [...files.keys()];
  const privacy = list ?? loadPrivacyList(); // read once, not per added line
  const facts = [...files]
    .toSorted(([, a], [, b]) => (b.added.length + b.removed) - (a.added.length + a.removed))
    .slice(0, MAX_SIZE_FACTS)
    .map(([name, f]) => ({ kind: "size", file: name, text: `+${f.added.length} / -${f.removed}` }));
  const code = names.filter((n) => CODE_FILE.test(n) && !TEST_FILE.test(n));
  if (code.length > 0 && !names.some((n) => TEST_FILE.test(n))) {
    facts.push({ kind: "no-tests", text: `code changes in ${code.length} file(s) and no test file is touched` });
  }
  const testFiles = [...files].filter(([n]) => TEST_FILE.test(n)).map(([, f]) => f);
  const kept = new Set(testFiles.flatMap((f) => f.added.map((a) => a.text.trim())));
  const removedSubjects = new Set(testFiles.flatMap((f) => f.removedLines.map((r) => assertionSubject(r.text))));
  for (const [name, f] of files) {
    facts.push(...dependencyFacts(name, f.added, readFile), ...dynamicImportFacts(name, f.added, readFile),
      ...secretFacts(name, f.added, privacy), ...testWeakenedFacts(name, f, kept, removedSubjects));
  }
  return facts;
}

/** HU-5926: a fact on one line, its place first; a decoded path may hold a line break, escaped here so it opens none. */
export function factLine(f) {
  if (!f.file) return f.text;
  const line = f.line ? `:${f.line}` : "";
  return `${printable(f.file)}${line} ${f.text}`;
}

/** The facts as a prompt block, with an optional note; empty when there is neither. */
export function formatDiffFacts(facts, note = "") {
  if (!facts?.length) return note;
  return ["## Verified facts (computed without a model)",
    "Checked mechanically on this diff. Start from them; judging what they mean is yours.",
    ...(note ? [note] : []),
    ...facts.map((f) => `- ${factLine(f)}`)].join("\n");
}
