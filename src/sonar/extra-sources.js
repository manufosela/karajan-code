/**
 * HU-5163: which files outside sonar.sources kj may analyse too, and the
 * sonar.sources that results. Sources only grow; a file refused here stays
 * unindexed, so it keeps blocking. Reads, never writes.
 */
import fs from "node:fs";
import path from "node:path";
import { globToRegExp, parseSonarLayout, sonarListProperty } from "../review/sonar-layout.js";

// The scanner options string is split on spaces: a name must never add an option.
const UNSAFE = /[\s,"'`\\\p{Cc}]/u;
const isSafe = (p) => !UNSAFE.test(p) && !p.startsWith("-") && !path.isAbsolute(p) && !p.split("/").includes("..");

const isFile = (full) => fs.lstatSync(full, { throwIfNoEntry: false })?.isFile() === true;
const matches = (patterns, file) => patterns.some((p) => globToRegExp(p).test(file));
const isUnder = (entries, file) => entries.some((raw) => {
  const entry = raw.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return entry === "." || matches([entry, `${entry}/`], file);
});

const asList = (value) => String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

// The repo's properties own the layout when they exist; else what kj passes as -D.
function declaredLayout(cwd, existed, scanner) {
  if (existed) {
    const text = fs.readFileSync(path.join(cwd, "sonar-project.properties"), "utf8");
    return { ...parseSonarLayout(text), sources: sonarListProperty(text, "sonar.sources") };
  }
  return {
    sources: asList(scanner.sources),
    tests: asList(scanner.tests),
    testInclusions: asList(scanner.test_inclusions),
    exclusions: asList(scanner.exclusions),
  };
}

/**
 * @param {{cwd: string, existed: boolean, scanner: object, files: string[], bare?: boolean}} input files relative to cwd;
 *   bare (HU-5158): kj found no source folder, so sonar.sources is only what is added.
 * @returns {{added: string[], sources: string|null}}
 */
export function planExtraSources({ cwd, existed, scanner, files, bare = false }) {
  const none = { added: [], sources: null };
  if (files.length === 0) return none;
  const layout = declaredLayout(cwd, existed, scanner);
  const { tests, testInclusions, exclusions } = layout;
  const sources = bare ? [] : layout.sources;
  // No sonar.sources means the whole directory; an entry that cannot be passed back would be lost.
  if ((!bare && !sources?.length) || !sources.every(isSafe)) return none;
  const added = files.filter((f) => isSafe(f) && isFile(path.join(cwd, f))
    && !isUnder(sources, f) && !isUnder(tests, f) && !matches(testInclusions, f) && !matches(exclusions, f));
  return added.length ? { added, sources: [...sources, ...added].join(",") } : none;
}
