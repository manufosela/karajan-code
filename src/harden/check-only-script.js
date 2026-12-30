// HU-6335 (#6303), HU-6341: the format and lint steps of the pre-commit write nothing in the working tree.

// A word of a single command: bare characters or quoted runs. Separators, redirects, substitutions and variables match nothing.
const WORD = /(?:"[^"$`\\]*"|'[^']*'|[^\s"'$`\\;&|<>()#])+/g;
const PRETTIER_WRITE = new Set(["--write", "-w"]);
const PRETTIER_CHECK = new Set(["--check", "-c", "--list-different", "-l"]);
const BIOME_READS = new Set(["format", "check", "lint", "ci"]);
const BIOME_WRITE = /^--(?:write|fix|apply)/;

const unquoted = (word) => word.replaceAll(/["']/g, "");
// HU-6341: the known fixing flags of each tool. "-w" is a fix for prettier only (pnpm, npm and turbo use it too).
const FIX_FLAGS = {
  eslint: ["--fix"],
  stylelint: ["--fix"],
  biome: ["--write", "--fix", "--apply", "--apply-unsafe"],
  oxlint: ["--fix", "--fix-suggestions", "--fix-dangerously"],
  ruff: ["--fix", "--unsafe-fixes"],
  prettier: ["--write", "-w"],
};
// Behind a wrapper or an unknown tool, any long flag of the table counts.
const LONG_FIX_FLAGS = Object.values(FIX_FLAGS).flat().filter((f) => f.startsWith("--"));
// An option that needs the fixing flag or writes by itself, or a value of the flag: removing the flag is not safe.
const NEEDS_FIX = /^(?:(?:--fix-type|--fix-only|--fix-dry-run|--unsafe|--exit-non-zero-on-fix)(?:=|$)|(?:true|strict|lax)$)/;
const PATTERN_RUNNERS = new Set(["run-s", "run-p", "npm-run-all"]);
const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", ...PATTERN_RUNNERS]);

const isFix = (word, flags) => flags.some((f) => word === f || (word.startsWith(`${f}=`) && word !== `${f}=false`));
// yarn runs a package.json script before a program of the same name.
const shadowed = (scripts, pm, tool) => pm.exec === "yarn" && Boolean(scripts[tool]);
// The commands of a script, as bare words: read only to find flags and called scripts.
const segments = (text) => String(text ?? "").split(/&&|\|\||[;|&\n()]/).map((s) => unquoted(s).split(/\s+/).filter(Boolean));

/** The words of a text that is one plain command; null with any doubt. */
function commandWords(text) {
  if (typeof text !== "string" || /[\r\n]/.test(text) || text.replaceAll(WORD, "").trim()) return null;
  return text.match(WORD);
}

function judgePrettier(args) {
  const writes = args.filter((a) => /^(?:--write|-[a-z]*w)/.test(a));
  if (writes.length === 0) return args.some((a) => PRETTIER_CHECK.has(a)) ? "checks" : "unknown";
  return writes.length === 1 && PRETTIER_WRITE.has(writes[0]) ? "prettier-write" : "unknown";
}

const JUDGES = {
  prettier: judgePrettier,
  biome: ([sub, ...args]) => (BIOME_READS.has(sub) && !args.some((a) => BIOME_WRITE.test(a)) ? "checks" : "unknown"),
  dprint: ([sub]) => (sub === "check" ? "checks" : "unknown"),
};

/** "checks", "prettier-write" or "unknown", from the text of a package.json script. */
export function judgeScript(text) {
  const [tool, ...args] = (commandWords(text) ?? []).map(unquoted);
  return Object.hasOwn(JUDGES, tool ?? "") ? JUDGES[tool](args) : "unknown";
}

/** The command that runs the "format" script as a check; null when it is not proven to only check. */
function formatCommand(scripts, pm) {
  const verdict = judgeScript(scripts.format);
  // A pre/post script runs along with it, and nothing says that one only checks.
  if (verdict === "checks" && !scripts.preformat && !scripts.postformat) return pm.run("format");
  if (verdict !== "prettier-write" || shadowed(scripts, pm, "prettier")) return null;
  const words = commandWords(scripts.format).map((w) => (PRETTIER_WRITE.has(unquoted(w)) ? "--check" : w));
  return `${pm.exec} ${words.join(" ")}`;
}

function segmentFixes(words) {
  const at = words.findIndex((w) => Object.hasOwn(FIX_FLAGS, w));
  const flags = at < 0 ? LONG_FIX_FLAGS : FIX_FLAGS[words[at]];
  return words.slice(at + 1).some((w) => isFix(w, flags));
}

/** The package.json scripts a script calls through a runner; "run-s lint:*" counts as every one that starts with "lint:". */
function calledScripts(text, scripts) {
  return segments(text).flatMap((words) => {
    const at = words.findIndex((w) => RUNNERS.has(w));
    if (at < 0) return [];
    const takesPatterns = words.some((w) => PATTERN_RUNNERS.has(w));
    const calls = (w, name) => w === name || (takesPatterns && w.includes("*") && name.startsWith(w.split("*")[0]));
    return Object.keys(scripts).filter((name) => words.slice(at + 1).some((w) => calls(w, name)));
  });
}

/** True when "lint", a script it ends up calling or the pre/post script of any of them carries a fixing flag. */
function lintFixes(scripts) {
  const names = new Set(["lint"]);
  // The loop also reaches the names added on the way, each one once: a cycle ends.
  for (const name of names) {
    const texts = [`pre${name}`, name, `post${name}`].map((n) => scripts[n]);
    if (texts.some((text) => segments(text).some(segmentFixes))) return true;
    for (const called of texts.flatMap((text) => calledScripts(text, scripts))) names.add(called);
  }
  return false;
}

/** The "lint" command without its fixing flags; null when that cannot be done safely. */
function unfixedCommand(scripts, pm) {
  const words = commandWords(scripts.lint);
  const [tool, ...args] = (words ?? []).map(unquoted);
  // prettier without --write only prints: it is no lint check.
  if (tool === "prettier" || !Object.hasOwn(FIX_FLAGS, tool ?? "")) return null;
  if (scripts.prelint || scripts.postlint || args.some((a) => NEEDS_FIX.test(a))) return null;
  const command = words.filter((w) => !isFix(unquoted(w), FIX_FLAGS[tool])).join(" ");
  if (tool === "ruff") return command; // not an npm program
  return shadowed(scripts, pm, tool) ? null : `${pm.exec} ${command}`;
}

// A step is its command, null when it is left out, undefined when there is no script.
function formatStep(scripts, pm) {
  if (scripts["format:check"]) return pm.run("format:check");
  return scripts.format ? formatCommand(scripts, pm) : undefined;
}

function lintStep(scripts, pm) {
  if (scripts["lint:check"]) return pm.run("lint:check");
  if (!scripts.lint) return undefined;
  return lintFixes(scripts) ? unfixedCommand(scripts, pm) : pm.run("lint");
}

/** The lint and format steps of a package.json; `leftOut` lists the steps left out, whose command is unset. */
export function checkSteps(scripts, pm) {
  const found = Object.entries({ lint: lintStep(scripts, pm), format: formatStep(scripts, pm) }).filter(([, cmd]) => cmd !== undefined);
  const steps = Object.fromEntries(found.map(([step, cmd]) => [step, cmd ?? undefined]));
  const leftOut = found.filter(([, cmd]) => cmd === null).map(([step]) => step);
  return leftOut.length ? { ...steps, leftOut } : steps;
}

const REASONS = {
  format: 'the "format" script is not proven to only check, and this step must not write. Add "format:check": "prettier --check ."',
  lint: 'the "lint" script carries a fixing flag, and this step must not write. Add "lint:check": "eslint ." (your linter, without the flag)',
};

/** The line kj harden prints for a step left out of the pre-commit of the stack root `dir`. */
export function leftOutNote(step, dir = ".") {
  const where = dir === "." ? "" : ` in ${dir.replaceAll(/[\r\n]/g, " ")}`;
  return `no ${step} step${where}: ${REASONS[step]} to package.json and run kj harden again.`;
}
