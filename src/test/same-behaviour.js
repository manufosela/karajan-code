// HU-6127: decides from two versions of a test file whether the change only renames the content of literals. The text is split once into
// tokens: names, literals, punctuation, blanks, comments and the stretches copied whole because they are in doubt. A literal may change only
// when it is certain: it opens and closes on its line, its content holds no `{`, `$` or `\(` (what the languages kj runs use to put code inside
// a string), and its neighbours (the nearest tokens that are neither blank nor comment) and the brackets around it show it names no code.
const IDENT = /[\p{ID_Start}_$][\p{ID_Continue}$\u200C\u200D]*/uy; // a digit inside a name is never a number
const NUMBER = /\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/y;
const CODE_MARK = /[{$]|\\\(/;
const SIMPLE_INTERPOLATION = /\$\{[^`{}]*\}/g;
const EXTENDED_REGEX = /#+\//y; // Swift: `#/`, or more `#`, opens a regex that may span lines
const SCANNED = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py)$/i;
const TYPESCRIPT = /\.[cm]?tsx?$/i;
// a literal before one of them names a property or a method (`?`: an optional member of TypeScript), it is code; a ternary's first branch is copied too, on the strict side
const PROPERTY_MARKS = new Set([":", "=>", "(", "?"]);
const LONE_MARKS = new Set(["=", "!"]); // a literal before one of them, not followed by `=`, names a class field or a definite member of TypeScript; `==` and `!=` compare the value
const MEMBER_MARKS = new Set([")", "]", ".", "!"]); // a `[` after one of them (a call, a subscript, `?.`, TS `![`), or after any token but punctuation, reads a member
const SKIPPED = new Set(["blank", "comment"]); // the types of token a literal's neighbours are looked for past
const SWITCHES_OFF = new Set(["skip", "only", "todo", "fails", "skipif", "runif", "xit", "xdescribe", "fixme", "ignore", "disabled"]); // words that switch a test off or narrow the run, case aside
// a string after a word of MODULE_KEYWORDS names a module; any literal inside the parentheses of a call to one of CALLS_NAMING_CODE, or of a call with type
// arguments, may name code (a module, a member, a global): it is code. A common name such as `get` only makes the comparison stricter
const MODULE_KEYWORDS = new Set(["from", "import"]);
const CALLS_NAMING_CODE = new Set([
  "import", "require", "mock", "doMock", "unmock", "doUnmock", "importActual", "importOriginal", "importMock", "requireActual", "requireMock", "import_module",
  "patch", "__import__", "importorskip", "getattr", "setattr", "hasattr", "delattr", "object", "multiple", "dict", "setenv", "delenv", "setitem", "delitem",
  "spyOn", "stubGlobal", "stubEnv", "resolve", "createMockFromModule", "genMockFromModule", "setMock", "createRequire", "replaceProperty",
  "defineProperty", "defineProperties", "get", "set", "has", "deleteProperty", "method",
  "eval", "exec", "compile", "Function", "skipif", "skipIf", "runIf", "xfail", // HU-6127: they run a string as code, or take it as the condition that skips a test or expects it to fail
]);
const BLANK = /\s/;
const RELATIVE_PATH = /^\.\.?\//; // `./` or `../`: the value reads another file
const SPELLS_ITS_VALUE = /^(?:[^\\]|\\["'`\\])*$/; // each backslash escapes a quote or another backslash, so the text is the value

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
function leavesOpen(line, open, close) { // HU-6127: whether the line opens an `open` it does not close; a `close` of a bracket opened before the line is passed over
  let depth = 0;
  for (const c of line) {
    if (c === open) depth++;
    else if (c === close && depth > 0) depth--;
  }
  return depth > 0;
}
function lineRest(text, i) { // what the scanner cannot read for sure (a regex, a division, a comment, a private field, a string with code): the rest of its line is copied as it is
  const end = endAfter(text, "\n", i);
  const line = text.slice(i, end);
  const open = line.split("`").length % 2 === 0 || line.replaceAll(SIMPLE_INTERPOLATION, "").includes("${");
  const hidden = leavesOpen(line, "(", ")") || leavesOpen(line, "[", "]"); // HU-6127: a call or a subscript it opens would hide from the scanner what it holds below
  return open || hidden ? text.length : end; // an odd count of backticks, a nested template or a bracket left open may go on below: the rest of the text is copied
}
function slashOrHash(text, i, python) { // the comment, or the stretch in doubt (a regex, a division, a private field), that a `/` or a `#` at i opens
  const two = text.slice(i, i + 2);
  if (two === "//" || (python && text[i] === "#")) return { type: "comment", end: endAfter(text, "\n", i) }; // in Python `#` opens a comment
  if (two === "/*") return { type: "comment", end: endAfter(text, "*/", i + 2) };
  return { type: "doubt", end: matchAt(EXTENDED_REGEX, text, i) ? text.length : lineRest(text, i) }; // an extended regex may go on below: the rest of the text is copied
}
function quoted(text, i) { // the string or template literal opened at i: a literal when its content is certain, else a stretch in doubt
  const triple = text.slice(i, i + 3);
  if (triple === '"""' || triple === "'''") return { type: "doubt", end: endAfter(text, triple, i + 3) };
  const end = closeOnLine(text, i);
  if (end < 0) return { type: "doubt", end: text.length }; // it may go on below, code inside it too: the rest of the text is copied
  const value = text.slice(i + 1, end);
  if (CODE_MARK.test(value)) return { type: "doubt", end: lineRest(text, i) };
  return { type: "literal", end: end + 1, literal: { kind: text[i], value } };
}
function tokenAt(text, i, python) { // { type, end, literal? } of the token at i: a blank, a comment, a doubt, a name, a literal or a punctuation mark
  const c = text[i];
  if (BLANK.test(c)) return { type: "blank", end: i + 1 };
  if (c === "#" || (c === "/" && !python)) return slashOrHash(text, i, python); // HU-6127: in Python `/` and `//` divide, they open no comment and no regex
  if (c === "'" || c === '"' || c === "`") return quoted(text, i);
  const word = matchAt(IDENT, text, i);
  if (word) return { type: "name", end: i + word.length };
  const number = matchAt(NUMBER, text, i);
  if (number) return { type: "literal", end: i + number.length, literal: { kind: "n", value: number } };
  return { type: "punct", end: i + (text.startsWith("=>", i) ? 2 : 1) };
}
function tokenize(text, python) { // the tokens of the text in order: together they spell it whole
  const tokens = [];
  for (let i = 0; i < text.length;) {
    const token = tokenAt(text, i, python);
    tokens.push({ ...token, text: text.slice(i, token.end) });
    i = token.end;
  }
  return tokens;
}
function near(tokens, at, step) { // the index of the nearest token from at, toward step, that is neither blank nor comment
  let j = at + step;
  while (SKIPPED.has(tokens[j]?.type)) j += step;
  return j;
}
const readsMember = (token) => token !== undefined && (token.type !== "punct" || MEMBER_MARKS.has(token.text)); // HU-6127: a `[` after it reads a member
function namesCode(tokens, at, ts) { // HU-6127: the literal at `at` names a property, a member or a module, so it is code: another module makes the test exercise other code
  const next = near(tokens, at, 1);
  if (PROPERTY_MARKS.has(tokens[next]?.text)) return true;
  if (ts && tokens[next]?.text === "<") return true; // a generic member of TypeScript; in JavaScript and Python `<` compares the value
  if (LONE_MARKS.has(tokens[next]?.text) && tokens[next + 1]?.text !== "=") return true;
  return MODULE_KEYWORDS.has(tokens[near(tokens, at, -1)]?.text);
}
function holdsCode(tokens, at) { // HU-6127: whether what the `[` or `(` at `at` opens is code: a member read, or the arguments of a call that names code
  const before = tokens[near(tokens, at, -1)];
  if (tokens[at].text === "[") return readsMember(before);
  return before?.text === ">" || CALLS_NAMING_CODE.has(before?.text); // `>` closes type arguments: kj does not read them, so the call is not certain
}
// HU-6127: how the file at `path` is read; a file kj cannot name is read on the strict side: not Python, and `<` after a literal names a generic member
const languageOf = (path) => ({ python: /\.py$/i.test(path), ts: !path || TYPESCRIPT.test(path) });
function scan(text, { python, ts } = languageOf("")) { // the code with each value's content taken out (a value never spans lines, so lines still align), and those values in order
  const tokens = tokenize(text, python);
  const [values, opened] = [[], []]; // opened: for each `[` or `(` still open, whether what it opens is code; a literal anywhere inside one is no value
  let skeleton = "";
  for (const [at, token] of tokens.entries()) {
    if (token.text === "[" || token.text === "(") opened.push(holdsCode(tokens, at));
    if (token.text === "]" || token.text === ")") opened.pop();
    const value = token.literal && !opened.includes(true) && !namesCode(tokens, at, ts);
    if (value) values.push(token.literal);
    skeleton += value ? `\u0001${token.literal.kind}` : token.text;
  }
  return { skeleton, values };
}
// HU-6127: a changed value is refused when one side is empty, a relative path (it reads another file) or a text with an escape the scanner does not
// decode (its text is not its value), or when the new one is, whole, a word of SWITCHES_OFF (a constant holding it may name a method later in the file)
function refused(a, b) {
  const unsure = (value) => value === "" || RELATIVE_PATH.test(value) || !SPELLS_ITS_VALUE.test(value);
  return a.value !== b.value && (unsure(a.value) || unsure(b.value) || SWITCHES_OFF.has(b.value.toLowerCase()));
}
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
  const language = languageOf(path);
  const [a, b] = [scan(oldText, language), scan(newText, language)];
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
