// HU-5340: a generic JUnit XML reader. Pure, no dependency.
const ATTRS = String.raw`(?:\s+[\w:.-]+="[^"]*")*`;
const TESTCASE = new RegExp(String.raw`<testcase\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</testcase>)`, "g");
const OUTCOME = new RegExp(String.raw`<(failure|error|skipped)\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</\1>)`);
const NAMED = { quot: '"', lt: "<", gt: ">", amp: "&", apos: "'" };
const codePoint = (ref) => Number(ref[1] === "x" ? `0${ref.slice(1)}` : ref.slice(1));
const decode = (text) => text.replaceAll(/&(quot|lt|gt|amp|apos|#\d+|#x[\da-fA-F]+);/g, (all, ref) => {
  if (!ref.startsWith("#")) return NAMED[ref];
  return codePoint(ref) <= 0x10ffff ? String.fromCodePoint(codePoint(ref)) : all;
});
const attributes = (text) => Object.fromEntries([...text.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]));

function testcase([, attrs, body = ""]) {
  const { file = "", classname = "", name = "" } = attributes(attrs);
  const [, outcome = "passed", details = "", text = ""] = OUTCOME.exec(body) ?? [];
  const { message = "", type } = attributes(details);
  return { file, classname, name, outcome, message, type, text: decode(text) };
}

/** The report's testcases as { file, classname, name, outcome: "passed"|"failure"|"error"|"skipped", message, type, text }. */
export const readTestcases = (xml) => [...xml.matchAll(TESTCASE)].map(testcase);
