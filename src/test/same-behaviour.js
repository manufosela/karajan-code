// HU-6127: decides from two versions of a test file whether the change only renames the content of literals.
// A literal may change only when it is certain: it opens and closes on its line, names no property and its content holds no `{`, `$` or `\(`
// (what the languages kj runs use to put code inside a string). Anything else is copied as it is.
const IDENT = /[\p{ID_Start}_$][\p{ID_Continue}$\u200C\u200D]*/uy; // a digit inside a name is never a number
const NUMBER = /\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/y;
const CODE_MARK = /[{$]|\\\(/;
const SIMPLE_INTERPOLATION = /\$\{[^`{}]*\}/g;
const EXTENDED_REGEX = /#+\//y; // Swift: `#/`, or more `#`, opens a regex that may span lines
const BEFORE_MEMBER = /[)\].!"'`\p{ID_Continue}$\u200C\u200D]$/u; // a name, a call, a subscript, `?.`, `![` (TS) or a string
const BRACKET_DEPTH = new Map([["[", 1], ["]", -1]]);
const SCANNED = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py)$/i;
const NAMES_PROPERTY = /\s*(?::|=>)/y; // a literal before `:` or `=>` names a property, it is code; a ternary's first branch is copied too, on the strict side
const SWITCHES_OFF = new Set(["skip", "only", "todo", "fails", "skipif", "runif", "xit", "xdescribe", "fixme", "ignore", "disabled"]); // words that switch a test off or narrow the run, case aside

function matchAt(re, text, i) {
  re.lastIndex = i;
  return re.exec(text)?.[0] ?? null;
}
function endAfter(text, mark, from) { // the index just past the first mark found from `from`, or the end of the text
  const at = text.indexOf(mark, from);
  return at < 0 ? text.length : at + mark.length;
}
function closeOnLine(text, i) { // index of the quote that closes, on its own line, the literal opened at i, or -1
  const eol = endAfter(text, "\n", i);
  for (let j = i + 1; j < eol; j++) {
    if (text[j] === "\\") j++; // an escaped quote never closes it; a backslash before the newline does not carry it to the next line
    else if (text[j] === text[i]) return j;
  }
  return -1;
}
function lineRest(text, i) { // what the scanner cannot read for sure (a regex, a division, a comment, a private field, a string with code): the rest of its line is copied as it is
  const end = endAfter(text, "\n", i);
  const line = text.slice(i, end);
  const open = line.split("`").length % 2 === 0 || line.replaceAll(SIMPLE_INTERPOLATION, "").includes("${");
  return open ? text.length : end; // an odd count of backticks, or a nested template, may go on below: the rest of the text is copied
}
function quoted(text, i) { // a string or template literal opened at i: its content may change only when it is certain
  const end = closeOnLine(text, i);
  if (end < 0) return { end: text.length }; // it may go on below, code inside it too: the rest of the text is copied
  const value = text.slice(i + 1, end);
  if (CODE_MARK.test(value)) return { end: lineRest(text, i) };
  return matchAt(NAMES_PROPERTY, text, end + 1) ? { end: end + 1 } : { end: end + 1, literal: { kind: text[i], value } }; // HU-6127: a property name is copied as it is
}
function readsMember(text, i) { // HU-6127: a `[` after one of BEFORE_MEMBER, spaces aside, reads a member: a literal inside it names what is read, it is no value
  let j = i;
  while (text[j - 1] === " " || text[j - 1] === "\t") j--;
  return BEFORE_MEMBER.test(text.slice(Math.max(0, j - 2), j));
}
function bracketEnd(text, i) { // the index just past the `]` that closes the `[` at i, nested brackets included, or the end of the text
  for (let j = i, depth = 0; j < text.length;) {
    depth += BRACKET_DEPTH.get(text[j]) ?? 0;
    if (depth === 0) return j + 1;
    j = BRACKET_DEPTH.has(text[j]) ? j + 1 : spanAt(text, j).end; // a string holding a bracket never closes it
  }
  return text.length;
}
function spanAt(text, i) { // { end, literal? } of the token at i: a literal's content is what may change, anything else is copied as it is
  const [c, next, triple] = [text[i], text[i + 1], text.slice(i, i + 3)];
  if (c === "/" && next === "/") return { end: endAfter(text, "\n", i) };
  if (c === "/" && next === "*") return { end: endAfter(text, "*/", i + 2) };
  if (matchAt(EXTENDED_REGEX, text, i)) return { end: text.length }; // it may go on below: the rest of the text is copied
  if (c === "/" || c === "#") return { end: lineRest(text, i) };
  if (c === "[" && readsMember(text, i)) return { end: bracketEnd(text, i) };
  if (triple === '"""' || triple === "'''") return { end: endAfter(text, triple, i + 3) };
  if (c === "'" || c === '"' || c === "`") return quoted(text, i);
  const word = matchAt(IDENT, text, i);
  if (word) return { end: i + word.length };
  const number = matchAt(NUMBER, text, i);
  return number ? { end: i + number.length, literal: { kind: "n", value: number } } : { end: i + 1 };
}
function scan(text) { // the code with each literal's content taken out (a literal never spans lines, so lines still align), and those contents in order
  const values = [];
  let skeleton = "";
  for (let i = 0; i < text.length;) {
    const { end, literal } = spanAt(text, i);
    if (literal) values.push(literal);
    skeleton += literal ? `\u0001${literal.kind}` : text.slice(i, end);
    i = end;
  }
  return { skeleton, values };
}
// a value emptied, filled from empty, or become, whole, a word of SWITCHES_OFF (HU-6127: a constant holding it may name a method later in the file)
const refused = (a, b) => a.value !== b.value && (a.value === "" || b.value === "" || SWITCHES_OFF.has(b.value.toLowerCase()));
const keyOf = (v) => `${v.kind}:${v.value}`;
function mapsOneToOne(before, after) { // an old value becomes one new value everywhere, and two old values never become one
  const [forward, backward] = [new Map(), new Map()];
  return before.every((a, i) => {
    const [from, to] = [keyOf(a), keyOf(after[i])];
    if (refused(a, after[i]) || (forward.get(from) ?? to) !== to || (backward.get(to) ?? from) !== from) return false;
    forward.set(from, to);
    backward.set(to, from);
    return true;
  });
}
/** True when the two texts differ only in the content of literals, mapped one to one over the whole file; `path`, optional, names the file. */
export function isRename(oldText, newText, path = "") {
  if (path && !SCANNED.test(path)) return false; // only JavaScript, TypeScript and Python: each language has literals of its own that this scanner does not read
  const [a, b] = [scan(oldText), scan(newText)];
  return a.skeleton === b.skeleton && oldText !== newText && mapsOneToOne(a.values, b.values);
}
function take(counts, key) { // uses up one count of the key; false when none is left
  const left = counts.get(key) ?? 0;
  if (left <= 0) return false;
  counts.set(key, left - 1);
  return true;
}
/** The lines of oldText whose code, literals aside, has no counterpart left in newText. */
export function lostLines(oldText, newText) {
  const count = (items) => items.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map());
  const lines = (text) => text.split("\n").map((l) => l.trim());
  const [byText, byKey] = [count(lines(newText)), count(lines(scan(newText).skeleton))];
  const keys = lines(scan(oldText).skeleton);
  const olds = lines(oldText).map((text, at) => ({ text, key: keys[at], at })).filter((l) => l.key);
  const unmatched = olds.filter((l) => !(take(byText, l.text) && take(byKey, l.key))); // an unchanged line pairs with itself first
  const seen = (l) => scan(l.text).values.filter((v) => newText.includes(v.value)).length; // the line whose values are gone from the new file is the one lost
  const lost = [...Map.groupBy(unmatched, (l) => l.key)].flatMap(([key, group]) => group.toSorted((a, b) => seen(a) - seen(b)).slice(0, Math.max(0, group.length - (byKey.get(key) ?? 0))));
  return lost.toSorted((a, b) => a.at - b.at).map((l) => l.text);
}
