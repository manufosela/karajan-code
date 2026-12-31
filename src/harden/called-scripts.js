/** called-scripts — which package.json scripts the text of a script runs (HU-6336, HU-6341). */

// npm, pnpm, yarn and bun run one script, by its name (`bun test` is bun's own runner); the other three several, by patterns.
const SCRIPT_RUNNER = /\b(?:(npm|pnpm|yarn|bun(?! test(?!\S)))|npm-run-all|run-s|run-p)(?=\s([^;&|()`]+))/g;
// An option of those four and its value, the next word: neither is a script. Only npm's "-w" takes one, pnpm's is the workspace root.
const OPTION_WITH_VALUE = /(?<!\S)(--(?:filter|workspace|dir|prefix|cwd)|-[FCw])\s+[^\s-]\S*\s*/g;

// A segment of a script's name is no path: it is compared whole, and "*" is any text inside it. The pieces around each "*" come
// one after another; the ":" at both ends, which no segment contains, keeps the first and the last one in their place.
const matchesSegment = (part, segment) => `:${part}:`.split("*").reduce((rest, piece) => {
  const at = rest === null ? -1 : rest.indexOf(piece);
  return at === -1 ? null : rest.slice(at + piece.length); // null: a piece is missing
}, `:${segment}:`) !== null;

/** Whether an npm-run-all pattern takes a script, by the segments between ":": `*` stays in one, `**` is any number of them. */
function matchesPattern(pattern, name) {
  const segments = name.split(":");
  const counts = pattern.split(":").reduce((soFar, part) => { // how many segments the parts so far can take, the fewest first
    if (part === "**") return [...segments.keys(), segments.length].filter((count) => count >= soFar[0]);
    return soFar.filter((count) => count < segments.length && matchesSegment(part, segments[count])).map((count) => count + 1);
  }, [0]);
  return counts.includes(segments.length);
}

/** The names of the package.json scripts that a command runs: an option, its value or what follows `--` is no name. */
export function calledScripts(command, scripts) {
  return [...command.matchAll(SCRIPT_RUNNER)].flatMap(([, single, args]) => {
    const words = args.replaceAll(/(["'])([^\s"']+)\s.*?\1/g, "$2") // drops the arguments in a quoted "unit -- --watch"
      .replaceAll(OPTION_WITH_VALUE, (text, option) => (option === "-w" && single !== "npm" ? text : ""))
      .replace(/^\s*(?:-.*?\s)?run(?:-script)?\s/, "") // and the manager's own `run` with the options before it
      .split(/\s--(?=\s|$)/)[0].split(/[\s"']+/).filter((word) => /^[^-]/.test(word));
    return Object.keys(scripts).filter((name) => (single ? name === words[0] : words.some((word) => matchesPattern(word, name))));
  });
}

// A script's commands: the text between its separators; one inside quotes does not count. What echo and printf print is no command.
const COMMAND = /(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\\"';&|()`\n])+/g;
const PRINTS_ONLY = /^\s*(?:echo|printf)(?!\S)(?!.*(?:\$\(|`))/s; // with "$(" or a backtick inside its quotes, it runs something

/** The text of a script without the commands that only print. */
export const withoutPrinted = (text) => text.replaceAll(COMMAND, (call) => (PRINTS_ONLY.test(call) ? "" : call));
