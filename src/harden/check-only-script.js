// HU-6335 (#6303): the format step of the pre-commit writes nothing in the working tree.

// A word of a single command: bare characters or quoted runs. Separators, redirects, substitutions and variables match nothing.
const WORD = /(?:"[^"$`\\]*"|'[^']*'|[^\s"'$`\\;&|<>()#])+/g;
const PRETTIER_WRITE = new Set(["--write", "-w"]);
const PRETTIER_CHECK = new Set(["--check", "-c", "--list-different", "-l"]);
const BIOME_READS = new Set(["format", "check", "lint", "ci"]);
const BIOME_WRITE = /^--(?:write|fix|apply)/;

const unquoted = (word) => word.replaceAll(/["']/g, "");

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
  if (verdict !== "prettier-write") return null;
  const words = commandWords(scripts.format).map((w) => (PRETTIER_WRITE.has(unquoted(w)) ? "--check" : w));
  return `${pm.exec} ${words.join(" ")}`;
}

/** The format step of a package.json: its `format` command, or `leftOut` naming the step when its script may write. */
export function checkSteps(scripts, pm) {
  if (scripts["format:check"]) return { format: pm.run("format:check") };
  if (!scripts.format) return {};
  const format = formatCommand(scripts, pm);
  return format ? { format } : { leftOut: "format" };
}

/** The line kj harden prints for the format step left out of the pre-commit of the stack root `dir`. */
export function leftOutNote(step, dir = ".") {
  const where = dir === "." ? "" : ` in ${dir.replaceAll(/[\r\n]/g, " ")}`;
  return `no ${step} step${where}: the "${step}" script is not proven to only check, and this step must not write. Add "${step}:check": "prettier --check ." to package.json and run kj harden again.`;
}
