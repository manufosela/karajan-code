// HU-6381: kj commit and kj pr judge a commit message by the project's commitlint config. The installed commitlint is the
// judge; without it, kj applies what it can read of that config, as commitlint 21 does. Project code is never executed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { findCommitlintConfig } from "../gates/project-conventions.js";
import { CONVENTIONAL_HEADER, CONVENTIONAL_TYPES } from "../harden/hook-templates.js";

const PRESET = "@commitlint/config-conventional";
const PARSER = "conventional-changelog-conventionalcommits"; // the preset's own: it reads the header as HEADER does
const UPPER_CASES = ["pascal-case", "sentence-case", "start-case", "upper-case"];
// Every error-level rule of the preset; its warnings refuse nothing.
const PRESET_RULES = {
  "type-enum": [2, "always", CONVENTIONAL_TYPES.split("|")],
  "type-case": [2, "always", "lower-case"],
  "type-empty": [2, "never"],
  "subject-empty": [2, "never"],
  "subject-case": [2, "never", UPPER_CASES],
  "subject-full-stop": [2, "never", "."],
  "header-max-length": [2, "always", 100],
  "header-trim": [2, "always"],
  "header-breaking-change": [2, "never"],
  "body-max-line-length": [2, "always", 100],
  "footer-max-line-length": [2, "always", 100],
};
// The hook's header pattern with any word as the type, as commitlint's parser: which types are allowed is type-enum's word.
const HEADER = new RegExp(CONVENTIONAL_HEADER.replace(`(${CONVENTIONAL_TYPES})`, String.raw`([\w\u0080-\uffff]+)`));
// Where commitlint's parser starts the footer: a BREAKING CHANGE note or a trailer (Token: value, Closes #1).
const FOOTER = /^(?:(?:\*\s+)?BREAKING[ -]CHANGE:|(?:BREAKING CHANGE|[\w-]+)(?::\s+|\s+#).)/i;
// What commitlint ignores whole, unless defaultIgnores is false (@commitlint/is-ignored): merges, reverts, fixups, and a release's bare version.
const IGNORED = [
  /^(Merge (pull request|branch |tag |remote-tracking branch|.* into )|Merged (.*in(to)? |PR .*: )|Automatic merge|Auto-merged .* into |[Rr]e(vert|apply) |(fixup|squash|amend)!)/,
  /^(chore(\([^)]+\))?: )?v?\d+(\.\d+){2}([-+]\S+)?$/,
];
// The long lines commitlint lets pass, as they cannot be wrapped: one with a URL, or a trailer with an email.
const UNWRAPPABLE = [/\bhttps?:\/\/\S/, /^[\w-]+:\s.*<[^<>\s@]+@[^<>\s@]+>\s*$/];

// commitlint judges the case of a subject that starts with one of these. Its sentence-case is upperFirst(text) === text (@commitlint/ensure):
// only that first letter counts, so "API responses are cached" is in it, and so is all that the other three cases of the preset match.
const CASED = /^[\p{Ll}\p{Lu}\p{Lt}]/iu;
const inSentenceCase = (text) => text.charAt(0).toUpperCase() === text.charAt(0);

const isLimit = (when, value) => when === "always" && Number.isInteger(value);
const overlong = (lines, max) => lines.some((line) => line.length > max && !UNWRAPPABLE.some((pattern) => pattern.test(line)));

// Each rule kj knows: whether it can judge that condition and value, and when a message breaks it.
const JUDGES = {
  "type-enum": { knows: (when, value) => when === "always" && Array.isArray(value), broken: ({ type }, types) => type !== "" && !types.includes(type), says: (types) => `the type must be one of ${types.join(", ")}` },
  "type-case": { knows: (when, value) => when === "always" && value === "lower-case", broken: ({ type }) => type !== type.toLowerCase(), says: () => "the type must be in lowercase" },
  "type-empty": { knows: (when) => when === "never", broken: ({ type }) => type === "", says: () => "the header needs a type (type(scope): subject)" },
  "subject-empty": { knows: (when) => when === "never", broken: ({ subject }) => subject === "", says: () => "the header needs a subject (type(scope): subject)" },
  "subject-case": { knows: (when, value) => when === "never" && Array.isArray(value) && value.toSorted().join() === UPPER_CASES.join(), broken: ({ subject }) => CASED.test(subject) && inSentenceCase(subject), says: () => "the subject must not start with an uppercase letter" },
  "subject-full-stop": { knows: (when, value) => when === "never" && value === ".", broken: ({ header }) => header.endsWith(".") && !header.endsWith("..."), says: () => "the subject must not end with a full stop" },
  "header-max-length": { knows: isLimit, broken: ({ header }, max) => header.length > max, says: (max) => `the header must be ${max} characters at most` },
  "header-trim": { knows: (when) => when === "always", broken: ({ header }) => header !== header.trim(), says: () => "the header must not start or end with a space" },
  "header-breaking-change": { knows: (when) => when === "never", broken: ({ header }) => /^BREAKING[ -]CHANGE:/.test(header), says: () => "the header must not start with BREAKING CHANGE: put ! after the type, or the note in the footer" },
  "body-max-line-length": { knows: isLimit, broken: ({ body }, max) => overlong(body, max), says: (max) => `the body's lines must be ${max} characters at most` },
  "footer-max-line-length": { knows: isLimit, broken: ({ footer }, max) => overlong(footer, max), says: (max) => `the footer's lines must be ${max} characters at most` },
};

/** The config's object, or a throw saying why kj cannot read it. */
function parseConfig(file, read) {
  if (/\.[cm]?[jt]s$/.test(file)) throw new Error("kj does not execute a JavaScript or TypeScript config");
  const inPackage = file.startsWith("package.json");
  const text = read(inPackage ? "package.json" : file);
  const parse = file.endsWith(".json") || inPackage ? JSON.parse : parseYaml;
  const parsed = inPackage ? parse(text).commitlint : parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("it does not hold a config object");
  return parsed;
}

/** The rules kj applies from the config, whether it skips the headers commitlint ignores by default, and what it leaves unchecked. */
function rulesOf(config) {
  const { defaultIgnores = true, parserPreset } = config;
  // With another parser or header pattern, the type and the subject are not the ones kj reads: it does not judge their rules.
  const ownHeader = (typeof parserPreset === "string" && parserPreset !== PARSER) || Boolean(parserPreset?.parserOpts?.headerPattern);
  const canJudge = (name) => Object.hasOwn(JUDGES, name) && !(ownHeader && /^type-|^subject-(empty|case)$/.test(name));
  const presets = [config.extends ?? []].flat();
  const unread = presets.filter((name) => name !== PRESET).map((name) => `the preset ${name} (kj does not know it)`);
  unread.push(...["parserPreset", "plugins", "ignores"].filter((key) => key in config && config[key] !== PARSER).map((key) => `${key} (kj does not apply it)`));
  if (typeof defaultIgnores !== "boolean") unread.push("defaultIgnores (it is neither true nor false)");
  const rules = [];
  const merged = { ...(presets.includes(PRESET) ? PRESET_RULES : {}), ...config.rules };
  for (const [name, entry] of Object.entries(merged)) {
    const [level, when = "always", value] = Array.isArray(entry) ? entry : [];
    if (level === 0 || level === 1) continue;
    if (level === 2 && canJudge(name) && JUDGES[name].knows(when, value)) rules.push({ name, value });
    else unread.push(`the rule ${name} (kj cannot judge it)`);
  }
  return { rules, skipsIgnored: defaultIgnores !== false, unread };
}

function readRules(file, read) {
  try {
    return rulesOf(parseConfig(file, read));
  } catch (err) {
    return { rules: [], skipsIgnored: true, unread: [`any of its rules (it cannot be read: ${err.message.split("\n")[0]})`] };
  }
}

/** The message as commitlint's parser splits it: header (its type and subject "" when it has none), and the lines of body and footer. */
function partsOf(message) {
  const [header, ...rest] = message.replace(/^[\r\n]+/, "").split(/\r?\n/);
  const match = HEADER.exec(header);
  const footerAt = rest.findIndex((line) => FOOTER.test(line));
  const body = footerAt === -1 ? rest : rest.slice(0, footerAt);
  return { header, type: match?.[1] ?? "", subject: match ? header.slice(match[0].length - 1) : "", body, footer: rest.slice(body.length) };
}

function messageProblems(message, { rules, skipsIgnored }) {
  const parts = partsOf(message);
  if (skipsIgnored && IGNORED.some((pattern) => pattern.test(parts.header))) return [];
  return rules.filter(({ name, value }) => JUDGES[name].broken(parts, value)).map(({ name, value }) => `${name}: ${JUDGES[name].says(value)}`);
}

function runCommitlint(bin, projectDir, message) {
  const dir = mkdtempSync(join(tmpdir(), "kj-commitlint-"));
  try {
    const file = join(dir, "COMMIT_MSG");
    writeFileSync(file, message);
    execFileSync(bin, ["--edit", file], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    return [];
  } catch (err) {
    const output = [err.stdout, err.stderr].map((text) => String(text ?? "").trim()).filter(Boolean).join("\n");
    return [`commitlint: ${output || err.message}`];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The project's judge of commit messages. `config` names its commitlint config (null: kj finds none); `installed` says whether its
 * own commitlint judges; `unread` says what kj could not check ("" when nothing); `judge(message)` answers the problems. With no
 * config kj has no rule to apply, and that is said when `convention`, the project's commit-convention, is its commitlint: kj's own
 * pattern judges `conventional`, and `free` asks for none.
 */
export function headerLint(projectDir, convention) {
  const read = (rel) => readFileSync(join(projectDir, rel), "utf8");
  const config = findCommitlintConfig(read);
  const missing = !config && convention === "project" ? "the commit convention is the project's commitlint config, but kj finds none here: it has no rule to judge commit messages by" : "";
  const bin = join(projectDir, "node_modules", ".bin", "commitlint");
  const installed = existsSync(bin);
  if (installed) return { config, installed, unread: missing, judge: (message) => runCommitlint(bin, projectDir, message) };
  if (!config) return { config, installed, unread: missing, judge: () => [] };
  const { rules, skipsIgnored, unread } = readRules(config, read);
  const note = unread.length > 0 ? `commitlint is not installed, and kj did not check from ${config}: ${unread.join("; ")}` : "";
  return { config, installed, unread: note, judge: (message) => messageProblems(message, { rules, skipsIgnored }) };
}
