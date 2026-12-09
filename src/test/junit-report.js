// HU-5340: a generic JUnit XML reader. Pure, no dependency.
export const ATTRS = String.raw`(?:\s+[\w:.-]+="[^"]*")*`;
const TESTCASE = new RegExp(String.raw`<testcase\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</testcase>)`, "g");
const OUTCOME = new RegExp(String.raw`<(failure|error|skipped)\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</\1>)`);
const FAILURES = new RegExp(String.raw`<(failure|error)\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</\1>)`, "g");
const NAMED ={ quot: '"', lt: "<", gt: ">", amp: "&", apos: "'" };
const codePoint = (ref) => Number(ref[1] === "x" ? `0${ref.slice(1)}` : ref.slice(1));
export const decode = (text) => text.replaceAll(/&(quot|lt|gt|amp|apos|#\d+|#x[\da-fA-F]+);/g, (all, ref) => {
  if (!ref.startsWith("#")) return NAMED[ref];
  return codePoint(ref) <= 0x10ffff ? String.fromCodePoint(codePoint(ref)) : all;
});
const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const SET_ASIDE = /\u{FFFF}(\d+)\u{FFFF}/u; // U+FFFF is no XML character: a report never holds one of its own
// split() puts each set-aside CDATA's index at an odd index: its content, kept verbatim; the text around it is entity-decoded.
const content = (text, sections) => text.split(SET_ASIDE).map((part, i) => (i % 2 ? sections[part] : decode(part))).join("");
export const attributes = (text) => Object.fromEntries([...text.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]));

function testcase([, attrs, body = ""], sections) {
  const { file = "", classname = "", name = "" } = attributes(attrs);
  const [, outcome = "passed", details = "", text = ""] = OUTCOME.exec(body) ?? [];
  const { message = "", type } = attributes(details);
  const failures = [...body.matchAll(FAILURES)].map((found) => failure(found, sections));
  return { file, classname, name, outcome, message, type, text: content(text, sections), failures };
}

function failure([, , details, text = ""], sections) {
  const { message = "", type } = attributes(details);
  return { message, type, text: content(text, sections) };
}

/** The report's testcases as { file, classname, name, outcome: "passed"|"failure"|"error"|"skipped", message, type, text,
 * failures: [{ message, type, text }] (every failure and error element) }.
 * Each CDATA section is set aside first: a closing tag or a testcase written inside one is text, never markup. */
export function readTestcases(xml) {
  const sections = [];
  const markup = xml.replaceAll(CDATA, (_, text) => `\u{FFFF}${sections.push(text) - 1}\u{FFFF}`);
  return [...markup.matchAll(TESTCASE)].map((found) => testcase(found, sections));
}
