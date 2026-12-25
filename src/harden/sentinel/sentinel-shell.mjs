// The Sentinel's shell reader (KJC-TSK-0915, ADR 0014). A real module with no
// dependencies: kj harden copies it byte for byte into .karajan/harness as
// sentinel-shell.mjs, so the hooks stay autonomous and this code is unit-tested.
// It reads command TEXT; whatever it cannot read with certainty, the guards that
// use it treat as unknowable and deny.

/**
 * Simple commands as word lists, quote-aware: an operator or blank inside
 * quotes belongs to the word ('user;work.txt' is one path).
 * @param {string} cmd
 * @returns {string[][]}
 */
export const shellSegments = (cmd) => {
  const segs = [[]];
  let word = null;
  let quote = null;
  let escaped = false;
  let litDollar = false;
  const end = () => {
    if (word !== null) segs.at(-1).push(word);
    word = null;
  };
  for (const ch of String(cmd)) {
    // A backslash keeps the next char literal (an escaped blank joins the word),
    // except inside single quotes.
    if (escaped) { word += ch; escaped = false; litDollar = ch === "$"; continue; }
    // \$( is no substitution: the ( after an escaped dollar is a syntax error, nothing runs (it stays in the word).
    if (litDollar && ch === "(" && quote === null) { word += ch; litDollar = false; continue; }
    litDollar = false;
    if (ch === "\\" && quote !== "'") { escaped = true; word ??= ""; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; word ??= ""; continue; }
    // >| and >& are redirections, not a pipe or a fork.
    if ((ch === "|" || ch === "&") && word?.endsWith(">")) { word += ch; continue; }
    // x>file: end "x" and start the redirection word ">" (the target follows in it).
    if (ch === ">" && word !== null && !/^\d*>?$/.test(word)) { end(); word = ">"; continue; }
    // ( ) { } and backticks also cut: what runs inside $( ), a subshell or a group
    // is a command of its own. A backtick leaves "$" in the word it interrupts, as
    // $( does: that word is no longer readable.
    if (ch === "`") word = (word ?? "") + "$";
    if (";&|(){}\n`".includes(ch)) { end(); segs.push([]); continue; }
    if (ch.trim() === "") { end(); continue; }
    word = (word ?? "") + ch;
  }
  end();
  return segs.filter((s) => s.length);
};

const WRAPPERS = new Set(["command", "exec", "sudo", "doas", "nice", "nohup", "time", "env"]);

/**
 * Index of the command word. Skips NAME=value assignments AND wrappers (env,
 * sudo, command...) in any interleaving: env MODE=prod tee -> tee. After a
 * wrapper with options (sudo -u root, env -i FOO=1) the command is the first of
 * `heads`; none found means there is no command to read.
 * @param {string[]} words
 * @param {string[]} heads
 */
export const headIndex = (words, heads) => {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) || WRAPPERS.has(words[i].split("/").at(-1)))) i++;
  if (!words[i]?.startsWith("-")) return i;
  const k = words.slice(i).findIndex((x) => heads.includes(x.split("/").at(-1)));
  return k < 0 ? words.length : i + k;
};

/**
 * KJC-BUG-0306: a simple command that runs `gh ... issue create`, read by words
 * (quotes, escapes and newlines as the shell reads them), not by words anywhere.
 * @param {string} cmd
 */
export const isGhIssueCreate = (cmd) => shellSegments(cmd).some((words) => {
  const i = headIndex(words, ["gh"]);
  if (words[i]?.split("/").at(-1) !== "gh") return false;
  // The subcommand words, with every flag skipped together with a value that may
  // follow it (--repo x, --hostname y): what is left is "issue", then "create".
  const subcommand = [];
  let afterFlag = false;
  for (const w of words.slice(i + 1)) {
    if (w.startsWith("-")) { afterFlag = !w.includes("="); continue; }
    if (afterFlag && !["issue", "create"].includes(w)) { afterFlag = false; continue; }
    afterFlag = false;
    subcommand.push(w);
    if (subcommand.length === 2) break;
  }
  return subcommand[0] === "issue" && subcommand[1] === "create";
});

// KJC-BUG-0204: the real command puts flags between the verb's words
// (npm --prefix x publish), so they are read in order, not adjacent.
// KJC-BUG-0373: only a release of the package; a deploy (database rules, a site)
// is not one, and gating it kept an open database open.
const PUBLISH_VERBS = [["npm", "publish"], ["gh", "release", "create"]];
// Known options that take a separate value: that value is not a subcommand word
// (npm --tag publish test does not publish). An unknown option is not skipped, so
// a real publish behind it is still read (a false positive costs less than a miss).
const VALUE_OPTIONS = {
  npm: ["--prefix", "--tag", "--registry", "--userconfig", "--workspace", "-w", "--otp", "--access", "--cache", "--loglevel", "-C"],
  gh: ["--repo", "-R", "--hostname"],
};

/**
 * KJC-BUG-0333 (#2093): a simple command whose head is npm or gh and whose own
 * words then say publish/release create. Words inside a quoted
 * argument of another command (a kj rag query text, a commit message) are one
 * word of THAT command, so they never read as a publish.
 * @param {string} cmd
 */
export const isPublishCommand = (cmd) => shellSegments(cmd).some((words) => PUBLISH_VERBS.some(([head, ...rest]) => {
  const i = headIndex(words, [head]);
  if (words[i]?.split("/").at(-1) !== head) return false;
  let k = 0;
  let skipValue = false;
  for (const w of words.slice(i + 1)) {
    if (skipValue) { skipValue = false; continue; }
    if (VALUE_OPTIONS[head].includes(w)) { skipValue = true; continue; }
    if (w === rest[k] && ++k === rest.length) return true;
  }
  return false;
}));

// KJC-BUG-0286: a $ expands only when something expandable follows it ($x, ${x},
// $(cmd), $1, $@...). A lone "$ " in a grep pattern is a literal dollar sign.
const LIVE_EXPANSION = /\$(?=[A-Za-z0-9_{(@*#?$!-])|`/;

/**
 * KJC-BUG-0243: blank the quoted text that cannot run: single-quoted spans, and
 * double-quoted spans with no live $ or backtick. What remains is what the shell
 * can still expand or execute, so operator and substitution checks read only that.
 * @param {string} cmd
 */
export const stripInertQuotes = (cmd) => {
  let out = "";
  for (let i = 0; i < cmd.length; i++) {
    const q = cmd[i];
    if (q !== "'" && q !== '"') { out += q; continue; }
    let j = i + 1;
    while (j < cmd.length && cmd[j] !== q) j += q === '"' && cmd[j] === "\\" ? 2 : 1;
    if (j >= cmd.length) return out + cmd.slice(i); // unclosed: left as is, for the caller to deny
    const body = cmd.slice(i + 1, j);
    out += q === "'" || !LIVE_EXPANSION.test(body) ? q + q : q + body + q;
    i = j;
  }
  return out;
};

// Options whose value is prose, never a path (gh, git, kj).
// KJC-BUG-0306: --error and --command of kj report-issue, --scope and --tests of kj hu add.
// KJC-BUG-0366: --why of kj handoff add.
const TEXT_OPTIONS = new Set(["--title", "--body", "--message", "-m", "--notes", "--description", "--ac", "--criteria", "--reason", "--decision", "--context", "--consequences", "--position", "--error", "--command", "--scope", "--tests", "--why"]);
const QUOTED_OPTION_VALUE = /(^|\s)(--?[a-z]+)(=|\s+)("[^"$`\\]*"|'[^']*')/g;
// KJC-BUG-0306: the title kj hu add and kj adr add take as their first argument, at the start of a segment.
// KJC-BUG-0366: and the command kj handoff add stores for the human.
const KJ_TITLE = /(^|[;&|]\s*)(kj\s+(?:hu|adr|handoff)\s+add\s+)("[^"$`\\]*"|'[^']*')/g;

/** KJC-BUG-0243: blank the inert quoted value of a text option (--title "a/b c"): prose, not a path. */
export const stripTextOptionValues = (cmd) => cmd
  .replace(KJ_TITLE, (m, pre, head, val) => `${pre}${head}${val[0]}${val[0]}`)
  .replace(QUOTED_OPTION_VALUE, (m, pre, opt, sep, val) => (TEXT_OPTIONS.has(opt) ? `${pre}${opt}${sep}${val[0]}${val[0]}` : m));

// KJC-BUG-0354: commands that only STORE their text: there, a quoted text value
// is never run. Anywhere else it may be (flock --command '...'), so it stays.
// git's global options that only pick where and how it runs may precede commit.
const GIT_GLOBAL_WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source", "--super-prefix"]);
const GIT_GLOBAL_FLAG = /^(?:--no-pager|--(?:git-dir|work-tree|namespace)=\S+)$/;

const isGitCommit = (words) => {
  let i = 1;
  while (i < words.length) {
    if (GIT_GLOBAL_WITH_VALUE.has(words[i])) i += 2;
    else if (GIT_GLOBAL_FLAG.test(words[i])) i += 1;
    else break;
  }
  return words[0] === "git" && words[i] === "commit";
};

// KJC-BUG-0425: gh pr/issue/release commands only publish their text to GitHub.
const isTextOnlyHead = (seg) => /^kj\s+(?:hu|adr|handoff)\s+add\b/.test(seg) || /^gh\s+(?:pr|issue|release)\s+(?:create|edit|comment|review)\b/.test(seg) || isGitCommit(seg.split(/\s+/));

// KJC-BUG-0425: a heredoc whose delimiter is quoted expands nothing; read from stdin
// by a text-only command, it is the text stored or published. The FIRST line equal to
// the delimiter must be the last one, or the shell would run what follows it.
const HEREDOC_HEAD = /^([^\n]*?)[ \t]*<<(-?)[ \t]*(['"])([A-Za-z_]\w*)\3[ \t]*$/;
const READS_STDIN = /(^|\s)(?:--body-file|--notes-file|--file|-F)(?:=|\s+)-(?=\s|$)/;
const quotedHeredocHead = (cmd) => {
  const lines = cmd.replace(/\n$/, "").split("\n");
  const m = lines.length > 1 ? HEREDOC_HEAD.exec(lines[0]) : null;
  if (!m) return null;
  const [, head, dash, , delim] = m;
  const end = lines.findIndex((l, i) => i > 0 && (dash ? l.replace(/^\t+/, "") : l) === delim);
  return end === lines.length - 1 && READS_STDIN.test(head) ? head : null;
};

/**
 * KJC-BUG-0354: blank the quoted text values (stripTextOptionValues) only when the
 * whole input is a text-only command, so the human-act guards stop reading a
 * title or a commit message that merely mentions a guarded command.
 * @param {string} cmd
 */
export const stripTextOnlyCommandValues = (cmd) => {
  // Only a whole input that is ONE simple text-storage command: a chained
  // segment could follow a shell function that turns the stored text into code.
  const line = quotedHeredocHead(cmd) ?? cmd;
  const bare = stripInertQuotes(line);
  if (splitOutsideQuotes(line).length !== 1 || /[(){}<>`$\n]/.test(bare) || !isTextOnlyHead(line.trim())) return cmd;
  return stripTextOptionValues(line);
};

/** Segments and the ; && || | between them, cut only outside quotes (the pieces join back to cmd). */
export function splitOutsideQuotes(cmd) {
  const parts = [];
  let start = 0;
  let quote = null;
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    const op = quote ? null : /^(?:&&|\|\||;|\|)/.exec(cmd.slice(i))?.[0];
    if (quote) {
      // inside double quotes a backslash escapes the next character
      if (c === "\\" && quote === '"') i += 1;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (op) {
      parts.push(cmd.slice(start, i), op);
      start = i + op.length;
      i = start;
      continue;
    }
    i += 1;
  }
  parts.push(cmd.slice(start));
  return parts;
}

/**
 * KJC-BUG-0245: the values of the named options, read by the shell reader, so a
 * `;`, `&&` or `|` right after a path ends the word instead of joining it.
 * Covers `--opt value` and `--opt=value`.
 * @param {string} cmd
 * @param {string[]} names
 * @returns {string[]}
 */
export const optionValues = (cmd, names) => shellSegments(cmd).flatMap((words) => words.flatMap((w, i) => {
  if (names.includes(w) && i + 1 < words.length) return [words[i + 1]];
  const eq = w.indexOf("=");
  return eq > 0 && names.includes(w.slice(0, eq)) ? [w.slice(eq + 1)] : [];
}));

/**
 * KJC-BUG-0268: the words of a simple command without its redirections (2>&1,
 * >file, < file, >> log...) and the operand a detached operator takes. A
 * redirection is where output goes, never an argument of the command.
 * @param {string[]} words
 */
export const withoutRedirections = (words) => {
  const rest = [];
  let operand = false; // the previous word was a bare operator: this one is its target
  for (const word of words) {
    if (operand) operand = false;
    else if (!/^\d*[<>]/.test(word)) rest.push(word);
    else operand = /^\d*(<{1,3}|>>?|>[|&])$/.test(word);
  }
  return rest;
};

// KJC-BUG-0429 (ADR 0036): the guards decide by write verb. These readers were picked
// because no option of theirs writes a file or runs a program; a command made only of
// them, with output to the session, /dev/null or another descriptor, writes nothing.
// KJC-BUG-0437: never git, whose reads run what its config names (filters, textconv,
// diff.external, fsmonitor); the Read tool reads those files instead.
const READERS = new Set(["cat", "head", "tail", "grep", "egrep", "fgrep", "ls", "wc", "diff", "cmp", "stat", "jq", "sha256sum", "sha1sum", "md5sum"]);

const REDIRECTION = /^(\d*)(>>|>&|>\||>|<)(.*)$/;
const quietRedirections = (words) => words.every((w, i) => {
  const m = REDIRECTION.exec(w);
  if (!m) return true;
  const [, , op, glued] = m;
  const target = glued || words[i + 1] || "";
  if (op === "<") return target !== "";
  if (op === ">&") return /^\d$/.test(target);
  return (op === ">" || op === ">>") && target === "/dev/null";
});

/**
 * Whether the command only reads: every simple command is a known reader and no
 * output goes to a file. Substitution, subshells, heredocs, expansion, newlines
 * or assignments are not provably that.
 * @param {string} cmd
 */
export const isReadOnlyCommand = (cmd) => {
  const bare = stripInertQuotes(String(cmd));
  if (/[(){}`\n]|<</.test(bare) || LIVE_EXPANSION.test(bare)) return false;
  const segs = shellSegments(cmd);
  return segs.length > 0 && segs.every((words) => {
    const rest = withoutRedirections(words);
    return quietRedirections(words) && READERS.has(rest[0]);
  });
};

// HU-5241: onlyReads proves that every part of a command reads. The proof is small
// enough to trust (ADR 0014): whatever is not listed here is a no.
const no = () => { throw new Error("not proven"); };
const need = (ok) => ok || no();
const TOKENS = [
  ["escape", /\\([^])/y], ["literal", /'([^']*)'/y], ["blank", /([ \t]+)/y], ["quote", /(")/y], ["close", /(\))/y],
  ["redir", /(&>>?|>>|>&|>(?![>|(])|<(?![<>(]))/y], ["op", /(&&|\|\|?|;(?!;)|\n)/y], ["sub", /(\$\((?!\())/y],
  ["param", /(\$(?:[a-z_]\w*|\d))/iy], ["param", /(\$\{(?:[a-z_]\w*|\d+)\})/iy], ["text", /([^\\'"$`<>&|;() \t\n])/y],
];

const tokenAt = (src, at) => {
  for (const [kind, re] of TOKENS) {
    re.lastIndex = at;
    const m = re.exec(src);
    if (m) { return { kind, text: m[1], next: re.lastIndex }; }
  }
  return no();
};

/** Tokens from `at`; inside $( ) it stops at ")". Substitutions are proven as they are read. */
const lex = (src, at = 0, nested = false) => {
  const tokens = [];
  let word = null;
  let quoted = false;
  let i = at;
  const add = (v, flags) => { word = { ...word, ...flags, v: (word?.v ?? "") + v }; };
  const end = () => { if (word) { tokens.push(word); } word = null; };
  while (i < src.length) {
    if (quoted && src[i] !== "$" && src[i] !== "`") {
      if (src[i] === '"') { quoted = false; }
      else {
        if (src[i] === "\\" && '$`"\\'.includes(src[i + 1])) { i += 1; }
        add(src[i]);
      }
      i += 1;
      continue;
    }
    const { kind, text, next } = tokenAt(src, i);
    i = next;
    if (kind === "blank") { end(); }
    else if (kind === "op") { end(); tokens.push({ op: text }); }
    else if (kind === "redir") {
      need(!word?.v.endsWith("}")); // {name}>file assigns the descriptor to name
      if (word && !word.q && /^\d+$/.test(word.v)) { word = null; } // 2> : the fd number
      end();
      tokens.push({ redir: text });
    } else if (kind === "close") {
      need(nested);
      end();
      return { tokens, next };
    } else if (kind === "sub") {
      const inner = lex(src, next, true);
      proveReads(inner.tokens);
      i = inner.next;
      add("$", { exp: true });
    } else if (kind === "param") { add("$", { exp: true }); }
    else if (kind === "quote") { quoted = true; add("", { q: true }); }
    else if (kind === "text") {
      need(word || text !== "#"); // no comments
      add(text, /[*?[{]/.test(text) ? { glob: true } : {});
    } else { add(text, { q: true }); }
  }
  need(!quoted && !nested);
  end();
  return { tokens };
};

const PLAIN = new Set([...READERS, "tr", "cut", "basename", "dirname", "pwd", "true", "echo"]);
// No git here: it runs what its config names (diff.external, textconv, fsmonitor), as in READERS.
const FORMS = {
  cd: (args) => args.length === 1 && !args[0].v.startsWith("-"),
  sed: ([flag, script, ...files]) => flag?.v === "-n" && /^[0-9$,;p ]+$/.test(script?.v) && files.every((w) => !w.v.startsWith("-")),
};
const proveCommand = ([name, ...args]) => need(PLAIN.has(name.v)
  || (Object.hasOwn(FORMS, name.v) && args.every((w) => !w.exp && !w.glob) && FORMS[name.v](args)));

// A lowercase name cannot be PATH, SECONDS or any other variable that changes what runs.
const proveForHeader = ([, name, keyword, ...items]) => need(/^[a-z]\w*$/.test(name?.v) && keyword?.v === "in" && items.every((w) => !w.exp));

/** One command, or the header of a loop that then waits for its "do". */
const proveClause = (words, loops) => {
  if (!words.length) { return; }
  if (words[0].v !== "for" || words[0].q) { proveCommand(words); }
  else { proveForHeader(words); loops.awaitsDo = true; }
};

/** "do" and "done" count only where a command starts; any other word joins the command. */
const readWord = (token, words, loops) => {
  const first = !words.length && !token.q ? token.v : undefined;
  if (first === "do") {
    need(loops.awaitsDo);
    loops.awaitsDo = false;
    loops.open += 1;
    return;
  }
  need(!loops.awaitsDo);
  if (first !== "done") { words.push(token); return; }
  need(loops.open > 0);
  loops.open -= 1;
};

// Quiet only: input from a literal file, another descriptor, or /dev/null.
const proveRedirection = (op, target) => {
  need(target?.v !== undefined && !target.exp);
  if (op === ">&") { need(/^\d$/.test(target.v)); }
  else if (op !== "<") { need(target.v === "/dev/null"); }
};

const proveReads = (tokens) => {
  const loops = { open: 0, awaitsDo: false };
  let words = [];
  let redirection = null;
  for (const token of tokens) {
    if (redirection) {
      proveRedirection(redirection, token);
      redirection = null;
    } else if (token.redir) { redirection = token.redir; }
    else if (token.op) {
      proveClause(words, loops);
      words = [];
    } else { readWord(token, words, loops); }
  }
  need(!redirection);
  proveClause(words, loops);
  need(!loops.open && !loops.awaitsDo);
};

/**
 * HU-5241: whether every part of the command is proven to only read. Yes only on proof.
 * @param {string} cmd
 */
export const onlyReads = (cmd) => {
  const src = String(cmd);
  if (src.includes("\\\n")) { return false; } // a continuation joins what is read apart here
  try {
    const { tokens } = lex(src);
    proveReads(tokens);
    return tokens.some((t) => t.v !== undefined);
  } catch {
    return false; // unknown syntax, or too deeply nested to read: not proven
  }
};

/** Short flags of a cluster stop at "e": the rest is -e's value (-fen = -f -e n). */
export const shortOpts = (a) => (/^-[a-zA-Z]/.test(a) ? a.slice(1).split("e")[0] : "");

// KJC-BUG-0455 (#2933): a commit that stages in the same command commits a diff nobody
// could have reviewed yet: the verdict is checked against what is staged BEFORE it runs.
const COMMIT_VALUE_OPTS = new Set(["-m", "-F", "-C", "-c", "-t", "--message", "--file", "--reuse-message", "--reedit-message", "--template", "--author", "--date", "--cleanup", "--fixup", "--squash", "--trailer", "--pathspec-from-file"]);
const COMMIT_VALUE_SHORT = new Set(["m", "F", "C", "c", "t"]);
const INDEX_VERBS = new Set(["add", "rm", "mv", "stage", "restore", "reset", "apply", "update-index"]);

/** Where `git` is in a segment and its verb, skipping git's global options; null when not git. */
const gitVerbOf = (words) => {
  if (words[0]?.slice(words[0].lastIndexOf("/") + 1) !== "git") return null;
  let i = 1;
  let dir = null;
  while (i < words.length) {
    const w = words[i];
    if (GIT_GLOBAL_WITH_VALUE.has(w)) {
      if (w === "-C") dir = words[i + 1] ?? null;
      i += 2; // the option and its value
    } else if (GIT_GLOBAL_FLAG.test(w)) {
      i += 1;
    } else {
      break;
    }
  }
  return { verb: words[i], at: i, dir };
};

/** How many words a git commit argument takes, and whether it makes the commit stage on its own. */
const commitArg = (a) => {
  if (a === "--all") return { stages: true, words: 1 };
  if (a.startsWith("--")) {
    // --message=x carries its value; --message x takes the next word.
    return { stages: false, words: COMMIT_VALUE_OPTS.has(a) ? 2 : 1 };
  }
  if (/^-[a-zA-Z]/.test(a)) {
    const cluster = a.slice(1);
    const valueAt = [...cluster].findIndex((c) => COMMIT_VALUE_SHORT.has(c));
    const flags = valueAt < 0 ? cluster : cluster.slice(0, valueAt);
    if (flags.includes("a")) return { stages: true, words: 1 };
    // -m x takes the next word; -mx carries its value.
    return { stages: false, words: valueAt === cluster.length - 1 ? 2 : 1 };
  }
  return { stages: true, words: 1 }; // a pathspec
};

// KJC-BUG-0524 (HU-3629): an fd number or & then the operator, then the target glued or nothing.
const COMMIT_REDIRECTION = /^(?:\d+|&)?(?:>>|>&|>\||<<<|<<|<&|>|<)(.*)$/;
/** Words a redirection takes (0: not one): 1 with its target glued, 2 when the target is the next word. */
const redirectionWords = (a) => {
  const m = COMMIT_REDIRECTION.exec(a);
  if (!m) return 0;
  return m[1] ? 1 : 2;
};

/** -a/--all, or a path (with or without --), makes git commit stage on its own; a redirection is not an argument. */
const commitStagesItself = (args) => {
  let i = 0;
  while (i < args.length) {
    if (args[i] === "--") return i + 1 < args.length;
    const redirection = redirectionWords(args[i]);
    if (redirection) { i += redirection; continue; }
    const { stages, words } = commitArg(args[i]);
    if (stages) return true;
    i += words;
  }
  return false;
};

/** Does the command run git commit, and does it stage in the same command? → { commits, stages, dir } */
export const commitStaging = (cmd) => {
  const gits = shellSegments(cmd).map((words) => ({ words, g: gitVerbOf(words) })).filter((s) => s.g);
  const commits = gits.filter((s) => s.g.verb === "commit");
  if (commits.length === 0) return { commits: false, stages: false, dir: null };
  const stages = gits.some((s) => INDEX_VERBS.has(s.g.verb)) || commits.some((s) => commitStagesItself(s.words.slice(s.g.at + 1)));
  return { commits: true, stages, dir: commits[0].g.dir };
};

// MONO-0 (KJC-TSK-0737): absolute, ~/, dot-relative AND bare dir/x tokens; a false
// token (s/a/b/) is harmless, the callers judge only where each one lands.
// A word starts the command or follows one of \s " ' = ; ( > <, and runs up to \s " ' ` ; | & ).
const WORD = /(?<=^|[\s"'=;(><])[^\s"'`;|&)]+/g;
// Where a path starts (sticky): dot-relative, absolute, ~/ or a bare dir/x.
const PATH_AT = /\.\.?\/|~?\/.|[\w.@-]+\/./y;

/** The token a word holds: from its start or after one of its = ( > < (x=./a), the first path. → [token] or [] */
const pathIn = (word) => {
  for (const at of [0, ...word.matchAll(/[=(><]/g).map((m) => m.index + 1)]) {
    PATH_AT.lastIndex = at;
    if (PATH_AT.test(word)) return [word.slice(at)];
  }
  return [];
};

/** The path-like tokens of a command, ~/ expanded with home (ADR 0055 shares it). → [{ token, path }] */
export const pathTokens = (cmd, home) => [...String(cmd).matchAll(WORD)].flatMap((m) => pathIn(m[0]))
  .map((token) => ({ token, path: token.startsWith("~/") ? (home || "~") + token.slice(1) : token }));

// HU-5943 (ADR 0090): the variables that load code into Node or the shell before kj or git runs, so a preload can answer for
// the review: the Sentinel refuses them set for git or kj; the hooks unset them for what they start (kj, the chained hooks).
// It does not see a script file a shell runs, nor a variable whose name an expansion builds ($NAME=x): there the hooks, which
// unset the variables, are what protects the commit. Nor what a git subcommand runs from its arguments (rebase --exec,
// bisect run, submodule foreach): there too the hooks protect the commit.
export const INJECTED_VARIABLES = new Set(["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV"]);
const GOVERNED_COMMANDS = new Set(["git", "kj"]);
const DECLARERS = new Set(["export", "declare", "typeset", "local", "readonly"]);
// Reserved words that open a compound command: the simple command after them is still read (then git commit).
const KEYWORDS = new Set(["!", "if", "then", "else", "elif", "do", "while", "until"]);
// What runs the command named after it, in the environment it got: headIndex's wrappers, xargs and timeout.
const RUNNERS = new Set([...WRAPPERS, "xargs", "timeout"]);
// Shells run a string as commands with -c; these options of theirs take the next word.
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const SHELL_VALUE_OPTIONS = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);
// command -v and -V only say what a name is; -p alone still runs it.
const LOOKUP = /^-p*[vV][pvV]*$/;
// NAME=value or NAME+=value, before a command or alone: the name, the + of an append, the value.
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/;
// env's options taking a value, GNU's and the BSDs': the first in a cluster takes its rest or the next word.
const ENV_SHORT_VALUE = /^-[^aCLPSUu]*([aCLPSUu])([\s\S]*)$/;
const ENV_LONG_VALUE = { argv0: "a", chdir: "C", "split-string": "S", unset: "u" };
// A function the command itself defines can run git or kj: calling it counts as running them.
const FUNCTION_DEFINITION = /(?:^|[\s;&|(){}])(?:function[ \t]+([A-Za-z_][\w.:-]*)|([A-Za-z_][\w.:-]*)[ \t]*\([ \t]*\))/g;
// Strings run as commands are read inside one another up to this depth; deeper, they count as running git or kj.
const MAX_DEPTH = 4;
// HU-5943: NAME= surely empties NAME only among the plain assignments (alone or after export, declare, typeset) that open
// the command, each ended by ; or a newline, the last maybe by &&; behind a quote, an operator or another command it may not run here.
const PLAIN_PREFIX = /^(?:[\w \t=+./:-]*[;\n])*(?:[\w \t=+./:-]*&&)?/;
const plainAssignments = (words) => words.every((word, i) => ASSIGNMENT.test(word) || (i === 0 && ["export", "declare", "typeset"].includes(word)));
// Whether the assignments in `words` leave each name they assign set, as the last one says: NAME+= with nothing changes nothing.
const leftSet = (words) => new Map(words.map((word) => ASSIGNMENT.exec(word)).filter((m) => m && (m[3] || !m[2])).map((m) => [m[1], m[3] !== ""]));
const commandName = (word) => (word === undefined ? null : word.slice(word.lastIndexOf("/") + 1));
// A word that names git, kj or something that runs a command (a blank or an assignment in it: no command name).
const launches = (word) => {
  if (/\s/.test(word) || ASSIGNMENT.test(word)) return false;
  const name = commandName(word);
  return GOVERNED_COMMANDS.has(name) || RUNNERS.has(name) || SHELLS.has(name) || name === "eval";
};

/** Push the name of a non-empty assignment into `sets`. → whether `word` is an assignment at all */
const assigns = (word, sets) => {
  const match = ASSIGNMENT.exec(word);
  if (match && match[3] !== "") sets.push(match[1]);
  return Boolean(match);
};

/** The words from `at` on, none when at < 0; the assignments before them go into `sets` (sudo -E NAME=value git). */
const runFrom = (words, at, sets) => {
  for (const word of at < 0 ? words : words.slice(0, at)) assigns(word, sets);
  return at < 0 ? [] : words.slice(at);
};

// The tokens of an env -S string, GNU's and the BSDs' grammar: a single- or double-quoted piece, an escape, a blank, a character.
const SPLIT_TOKEN = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|\\(.?)|([ \t\n\v\f\r])|(.)/gs;
// In double quotes a backslash keeps the next character and \_ is a blank; in single ones only \\ and \' escape.
const doubleQuoted = (text) => text?.replaceAll(/\\(.)/gs, (_, ch) => (ch === "_" ? " " : ch));

/** The words env -S makes of `text`: blanks and \_ part them, \c or a # opening a word ends it; ${NAME} stays unread. */
const splitString = (text) => {
  const words = [];
  let word = null;
  for (const [, single, double, escaped, blank, ch] of text.matchAll(SPLIT_TOKEN)) {
    if (escaped === "c" || (ch === "#" && word === null)) break;
    const parts = blank !== undefined || escaped === "_";
    if (parts && word !== null) words.push(word);
    word = parts ? null : (word ?? "") + (single?.replaceAll(/\\([\\'])/g, "$1") ?? doubleQuoted(double) ?? escaped ?? ch);
  }
  return word === null ? words : [...words, word];
};

/** An env option word → [the option that takes a value, that value glued or taken from `queue`], [] for one taking none. */
const envOption = (word, queue) => {
  const long = /^--([^=]+)(=?)([\s\S]*)$/.exec(word);
  const short = long ? null : ENV_SHORT_VALUE.exec(word);
  if (short) return [short[1], short[2] || queue.shift()];
  const option = long && Object.keys(ENV_LONG_VALUE).find((name) => name.startsWith(long[1]));
  return option ? [ENV_LONG_VALUE[option], long[2] ? long[3] : queue.shift()] : [];
};

/** What env runs (its assignments into `sets`): options read as getopt does, -S strings split in place; any word with = assigns. */
const envRuns = (args, sets) => {
  let words = [...args];
  while (words[0]?.startsWith("-") && words[0] !== "-") {
    const word = words.shift();
    if (word === "--") break;
    const [option, value] = envOption(word, words);
    if (option === "S") words = [...splitString(value ?? ""), ...words];
  }
  if (words[0] === "-") words.shift();
  return runFrom(words, words.findIndex((word) => !word.includes("=")), sets);
};

/** The words `command [-p] [--] name` runs; none for a lookup (-v, -V). */
const commandRuns = (args) => {
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    if (args[i] === "--") return args.slice(i + 1);
    if (LOOKUP.test(args[i])) return [];
  }
  return args.slice(i);
};

/**
 * What a shell (bash, zsh...) runs: the string `-c` gives (payload; undefined without -c: a script the Sentinel cannot
 * read) and whether it reads its commands from its input (stdin): with no script file, or with -s, and no -c.
 */
const shellPayload = (args) => {
  let reads = false;
  let piped = false;
  for (let i = 0; i < args.length; i += SHELL_VALUE_OPTIONS.has(args[i]) ? 2 : 1) {
    if (SHELL_VALUE_OPTIONS.has(args[i])) continue;
    if (!/^[-+]/.test(args[i])) return { payload: reads ? args[i] : undefined, stdin: piped && !reads };
    if (/^-[a-zA-Z]*c/.test(args[i])) reads = true;
    if (/^-[a-zA-Z]*s/.test(args[i])) piped = true;
  }
  return { payload: undefined, stdin: !reads };
};

// A piece that is git or kj, or a path to one: tests/git, kj-report.mjs and --message=git are not.
const GOVERNED_PIECE = /^(?:git|kj|(?:\/|\.\/|\.\.\/|~\/)(?:.*\/)?(?:git|kj))$/;

/** Whether a word of a program the reader does not know names git or kj as a command (find -exec, busybox sh -c...). */
const namesGoverned = (args) => args.some((word) => word.split(/[\s'"`;&|<>()]+/).some((piece) => GOVERNED_PIECE.test(piece)));

/**
 * The guarded variables a command of an unknown program gives a value to, before a piece that names git or kj: whatever
 * its wrappers are, `mywrapper --env NAME=x git commit` hands NAME to the run. Programs that read or print, and git, kj
 * and gh, take text as arguments.
 */
const valuesBeforeGoverned = (words) => {
  const clean = withoutRedirections(words);
  const at = clean.findIndex((word) => !ASSIGNMENT.test(word));
  const head = at < 0 ? null : commandName(clean[at]);
  if (head === null || PLAIN.has(head) || ["printf", "git", "kj", "gh"].includes(head)) return [];
  const names = [];
  for (const command of clean.slice(at).join(" ").split(/[;&|\n]+/)) {
    const pieces = command.split(/[\s'"`<>()]+/);
    const named = pieces.findLastIndex((piece) => GOVERNED_PIECE.test(piece));
    for (const piece of pieces.slice(0, Math.max(named, 0))) {
      const [, name, , value] = ASSIGNMENT.exec(piece) ?? [];
      if (value && INJECTED_VARIABLES.has(name)) names.push(name);
    }
  }
  return names;
};

/** What git runs from its arguments (an alias with !, an editor, a pager): each -c value before the subcommand, git config's arguments. */
const gitRunsText = (args) => {
  const text = [];
  let i = 0;
  for (; args[i]?.startsWith("-"); i += GIT_GLOBAL_WITH_VALUE.has(args[i]) ? 2 : 1) {
    const [key, value = ""] = args[i] === "-c" ? (args[i + 1] ?? "").split(/=(.*)/s) : [];
    if (key !== undefined && configValueRuns(key, value)) text.push(withoutShellMark(value));
  }
  return args[i] === "config" ? [...text, ...configRunsText(args.slice(i + 1))] : text;
};

/** Whether git may run the value of `key`: user.*, author.* and committer.* hold data, alias.* runs only with a leading !. */
const configValueRuns = (key, value) => {
  const section = key.split(".")[0].toLowerCase();
  if (["user", "author", "committer"].includes(section)) return false;
  // Any other key is read: git runs many values (core.pager, diff.external, filter.*.clean...) and adds more.
  return section !== "alias" || /^\s*!/.test(value);
};

/** An alias value opens with ! (and blanks before it) to run as a shell command: the mark is not part of the command. */
const withoutShellMark = (value) => value.replace(/^\s*!\s*/, "");

const CONFIG_READS = new Set(["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l", "--unset", "--unset-all"]);
const CONFIG_VALUE_OPTIONS = new Set(["-f", "--file", "--blob", "--type", "--comment", "--value", "--default"]);

/** What `git config <args>` may run: nothing for an operation that writes no value, else the value its key runs. */
const configRunsText = (args) => {
  const words = [];
  for (let i = 0; i < args.length; i += CONFIG_VALUE_OPTIONS.has(args[i]) ? 2 : 1) {
    if (CONFIG_READS.has(args[i])) return [];
    if (!args[i].startsWith("-")) words.push(args[i]);
  }
  if (["get", "list", "unset"].includes(words[0])) return [];
  const [key, ...value] = words[0] === "set" ? words.slice(1) : words;
  if (key === undefined) return args;
  return configValueRuns(key, value.join(" ")) ? value.map((word, n) => (n === 0 ? withoutShellMark(word) : word)) : [];
};

/** Where exec's command starts: its options (-a NAME takes a word, -c and -l none, -- ends them) come first. -1 for none. */
const execCommandAt = (args) => {
  let i = 0;
  while (/^-./.test(args[i] ?? "")) {
    if (args[i++] === "--") break;
    if (/^-[cl]*a$/.test(args[i - 1])) i++;
  }
  return i < args.length ? i : -1;
};

/** The words exec runs: its options (-a NAME=x names argv[0]) set nothing; none when it has no command. */
const execRuns = (args) => {
  const at = execCommandAt(args);
  return at < 0 ? [] : args.slice(at);
};

/** The words to look for values before a git or kj piece in: exec's own options are no assignments. */
const wordsAfterExec = (commandWords) => (commandName(commandWords[0]) === "exec" ? execRuns(commandWords.slice(1)) : commandWords);

/** What `words` runs through env, command and the other runners (what they set goes into `sets`): its name, or the string a shell or eval runs. */
const runsThrough = (words, sets) => {
  let rest = words;
  while (rest.length > 0) {
    let i = 0;
    while (i < rest.length && assigns(rest[i], sets)) i++;
    const head = commandName(rest[i]);
    const args = rest.slice(i + 1);
    if (head === "eval") return { payload: (args[0] === "--" ? args.slice(1) : args).join(" ") };
    if (SHELLS.has(head)) return { runs: head, ...shellPayload(args) };
    if (head === "env") rest = envRuns(args, sets);
    else if (head === "command") rest = commandRuns(args);
    else if (head === "exec") rest = execRuns(args);
    else if (RUNNERS.has(head)) rest = runFrom(args, args.findIndex(launches), sets);
    // Programs that only read or print take text as arguments: a word `git` there is not a run of it.
    // The arguments go with the program itself, not with one counted as git because its words name it.
    else {
      const runs = !PLAIN.has(head) && head !== "printf" && namesGoverned(args) ? "git" : head;
      return runs === head ? { runs, args } : { runs };
    }
  }
  return { runs: null };
};

/** The character after `i` and its place: bash joins the lines first, so backslash-newline pairs between them are nothing. */
const nextAt = (text, i) => {
  let at = i + 1;
  while (text[at] === "\\" && text[at + 1] === "\n") at += 2;
  return [text[at], at];
};

/** Where the body of a substitution opened at `i` starts: after $( or ` (<( and >( only outside double quotes); -1 for none. */
const bodyStart = (text, i, quoted) => {
  if (text[i] === "`") return i + 1;
  const [next, at] = nextAt(text, i);
  return next === "(" && (text[i] === "$" || (!quoted && (text[i] === "<" || text[i] === ">"))) ? at + 1 : -1;
};

// The quoted part of a $'...' piece, read from the quote after the `$`.
const ANSI_C_PIECE = /'((?:[^'\\]|\\[\s\S])*)'/y;
const ANSI_C_ESCAPE = /\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|c[\s\S]|[\s\S])/g;
const ANSI_C_SIMPLE = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };

const decodeAnsiCEscape = (whole, code) => {
  if (code in ANSI_C_SIMPLE) return ANSI_C_SIMPLE[code];
  if (code === "c?") return "\x7f";
  if (code.length === 2 && code[0] === "c") return String.fromCharCode(code.charCodeAt(1) & 0x1f);
  const value = /^[xuU]./.test(code) ? Number.parseInt(code.slice(1), 16) : /^[0-7]/.test(code) ? Number.parseInt(code, 8) & 0xff : -1;
  return value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : whole;
};

/** A decoded $'...' piece as the single-quoted text the shell reads: bash cuts it at the first NUL. */
const requoteAnsiC = (body) => {
  const decoded = body.replace(ANSI_C_ESCAPE, decodeAnsiCEscape);
  const nul = decoded.indexOf("\0");
  return `'${(nul < 0 ? decoded : decoded.slice(0, nul)).replaceAll("'", "'\\''")}'`;
};

/** Bash takes the backslash off \$, \` and \\ before it reads a backtick body: what is nested in it is read as written then. */
const unescapeTick = (body, tick) => (tick ? body.replace(/\\([$`\\])/g, "$1") : body);

/** The word a $( body ends: `case` where a command starts opens one (its subject and `in` follow), `esac` there or among patterns closes one. */
const endWord = (frame) => {
  const word = frame.word;
  frame.word = "";
  if (word === "") return;
  if (frame.want > 0) frame.pat = --frame.want === 0;
  else if (word === "esac" && frame.cases > 0 && (frame.cmd || frame.pat)) Object.assign(frame, { cases: frame.cases - 1, pat: false, cmd: false });
  else if (frame.pat) return;
  else if (word === "case" && frame.cmd) Object.assign(frame, { cases: frame.cases + 1, want: 2, cmd: false });
  else frame.cmd = KEYWORDS.has(word) || word === "{";
};

/** An unquoted character of a $( body, read by the shell's grammar: → whether it is the `)` that closes the body. A pattern's `)` closes nothing. */
const closesBody = (frame, text, i) => {
  const ch = text[i];
  if (!/[\s;&|()<>]/.test(ch)) { frame.word += ch; return false; }
  const glued = frame.word !== "";
  endWord(frame);
  // In a pattern, an extglob group like @(x|y) is closed by its own `)`: only one outside any group ends the pattern.
  if (ch === "(" && frame.pat && glued) frame.grp++;
  else if (ch === ")" && frame.pat && frame.grp > 0) frame.grp--;
  else if (ch === ")" && frame.pat) Object.assign(frame, { pat: false, cmd: true });
  // A stray `)` inside an open case is a syntax error in bash: it closes nothing, so the arm's commands stay in the body.
  else if (ch === ")") { if (frame.open === 0) return frame.cases === 0; frame.open--; }
  else if (ch === "(" && !frame.pat) Object.assign(frame, { open: frame.open + 1, cmd: true });
  else if (ch === ";" && frame.cases > 0 && /[;&]/.test(text[i + 1] ?? "")) frame.pat = true;
  else if (/[\n;&|]/.test(ch) && !frame.pat) frame.cmd = true;
  return false;
};

// A heredoc opening (`<<` or `<<-`, never the `<<<` of a here-string) and its delimiter: quoted anywhere, the body expands nothing.
const HEREDOC_OPEN = /(?<!<)<<(?!<)-?[ \t]*([^\s;&|<>()]*)/g;
// An arithmetic context: $(( )), (( )) or $[ ].
const ARITHMETIC_OPEN = /\(\(|\$\[/;

/** Whether the text holds a context where what looks like a comment is data: an expanding heredoc or arithmetic. */
const expandsComments = (text) => ARITHMETIC_OPEN.test(text) || [...text.matchAll(HEREDOC_OPEN)].some(([, word]) => !/['"\\]/.test(word));

const bodyFrame = (from, tick) =>({ from, tick, quoted: false, open: 0, params: 0, word: "", cmd: true, cases: 0, want: 0, pat: false, grp: 0, cuts: [] });

/**
 * A text read once as the shell does. → { text, bodies }. `bodies`: the raw bodies of the substitutions it runs, never
 * the ones nested in them (read with their body). `text`: as written, but each $'...' of the outer level outside double
 * quotes is its decoded single-quoted piece, each $" opening there is ", and each body is left as a mark \0<n>\0 (n its
 * index in `bodies`, a text no command holds): its quotes are its own, and the words around it are read without them. A backslash skips the next character;
 * outside double quotes '...' holds text and $'...' ends at its first unescaped '. Inside a $( body quotes start afresh
 * and parentheses nest, a backtick body ends at the next backtick; one left open runs to the end. The open bodies are
 * a stack, each with its own quotes: a quote inside one never moves the state outside it.
 */
const readText = (text, asData = false) => {
  const bodies = [];
  const frames = [bodyFrame(0, false)];
  let out = "";
  let at = 0;
  const swap = (from, to, piece) => { out += text.slice(at, from) + piece; at = to; };
  // A joined line or a comment is left out of the text, or of the outer body it is in; a comment's newline stays.
  const cut = (from, to) => (frames.length === 1 ? swap(from, to, "") : frames[1].cuts.push([from, to]));
  const close = (i) => {
    const frame = frames.pop();
    if (frames.length !== 1) return;
    let kept = "";
    let from = frame.from;
    for (const [a, b] of frame.cuts) { kept += text.slice(from, a); from = b; }
    bodies.push(unescapeTick(kept + text.slice(from, i), frame.tick));
    const mark = `\0${bodies.length - 1}\0`;
    // A backtick pair is read as the $( ) it stands for: a leftover backtick would cut the command in two.
    if (frame.tick) swap(frame.from - 1, Math.min(i + 1, text.length), `$(${mark})`);
    else swap(frame.from, i, mark);
  };
  for (let i = 0; i < text.length; i++) {
    const top = frames.at(-1);
    const ch = text[i];
    // Read as data (a heredoc's body), the outer level has no quotes nor comments: only a backslash, a $( and a backtick count there.
    const data = asData && frames.length === 1;
    // A backslash before a newline is nothing: it leaves the word as it was, before any mark is added.
    if (ch === "\\" && text[i + 1] === "\n") { cut(i, i + 2); i++; continue; }
    const from = top.tick ? -1 : bodyStart(text, i, top.quoted || data);
    const outer = frames.length === 1 && !top.quoted;
    const [next, after] = nextAt(text, i);
    ANSI_C_PIECE.lastIndex = after;
    const piece = !top.tick && !top.quoted && ch === "$" && next === "'" && ANSI_C_PIECE.exec(text);
    // Every frame, the outer one too, follows its words: a # where one starts opens a comment up to its newline.
    const words = !top.tick && !top.quoted;
    // A word with a quoted, escaped or expanded part is no keyword.
    if (words && /[\\$'"`]/.test(ch)) top.word += "\0";
    // Inside a ${...} a # opens no comment: each frame counts the expansions open in it.
    if (words && ch === "$" && next === "{") top.params++;
    else if (words && ch === "}" && top.params > 0) top.params--;
    if (ch === "\\") i++;
    else if (top.tick) { if (ch === "`") close(i); }
    // Read as data, a $(( )) is arithmetic: its text stays at the outer level, where a # or a quote opens nothing.
    else if (data && ch === "$" && next === "(" && nextAt(text, after)[0] === "(") i = nextAt(text, after)[1];
    else if (from >= 0) {
      if (words) top.word += "\0";
      for (let j = i + 1; j < from - 1; j += 2) cut(j, j + 2);
      frames.push(bodyFrame(from, ch === "`"));
      i = from - 1;
    }
    else if (data && /['"$]/.test(ch)) continue;
    else if (piece) { if (outer) swap(i, after + piece[0].length, requoteAnsiC(piece[1])); i = after + piece[0].length - 1; }
    else if (ch === "$" && outer && next === '"') { swap(i, after, ""); i = after - 1; }
    else if (ch === "$" && !top.quoted && next === "'") i = text.length;
    else if (ch === "'" && !top.quoted) i = text.includes("'", i + 1) ? text.indexOf("'", i + 1) : text.length;
    else if (ch === '"') top.quoted = !top.quoted;
    else if (!data && words && ch === "#" && top.word === "" && top.params === 0) { const nl = text.indexOf("\n", i); const end = nl < 0 ? text.length : nl; cut(i, end); i = end - 1; }
    else if (words && closesBody(top, text, i) && frames.length > 1) close(i);
  }
  if (frames.length > 1) { frames.length = 2; close(text.length); }
  // A heredoc's body or an arithmetic expansion runs its substitutions whatever its quotes or # marks, which this reader
  // does not follow: with one in the text, the whole text is read once more as data, and the doubt refuses.
  if (!asData && expandsComments(text)) {
    const given = new Set(bodies);
    for (const body of readText(text, true).bodies) if (!given.has(body)) bodies.push(body);
  }
  return { text: out + text.slice(at), bodies };
};

/** The guarded names `export NAME` and its kin leave set with no value: they export what another command gave them; -n stops it. */
const bareNames = (args) => (args.some((word) => /^-[a-zA-Z]*n/.test(word)) ? [] : args.filter((word) => INJECTED_VARIABLES.has(word)));

/** How many of `words` are the options of the reserved word time (-p, --). */
const timeOptions = (words) => { let n = 0; while (words[n] === "-p" || words[n] === "--") n++; return n; };

// Commands that fill the names among their words: read NAME, for NAME in, getopts a NAME.
const FILLERS = new Set(["read", "mapfile", "readarray", "getopts", "for", "select"]);
const FILLED_BY_EXPANSION = /\$\{([A-Za-z_]\w*):?=/g;

/** The guarded names a command may fill: a filler's words, printf -v NAME or -vNAME. */
const filledNames = (commandWords) => {
  const [head, ...args] = commandWords;
  // -v is printf's option only as its first argument: after the format or after -- it is text.
  const [first = "", second] = args;
  const printed = head === "printf" && first.startsWith("-v") ? [first === "-v" ? second : first.slice(2)] : [];
  return [...(FILLERS.has(head) ? args : []), ...printed].filter((name) => INJECTED_VARIABLES.has(name));
};

/** The guarded names a command's ${NAME:=value} or ${NAME=value} fill before it runs: those whole in its words, and the one
 * the segments cut at its brace (its last word ends with `$`, the next segment opens with `NAME:=` or `NAME=`). */
const expansionFills = (words, next = []) => {
  const opened = words.at(-1)?.endsWith("$") ? /^([A-Za-z_]\w*):?=/.exec(next[0] ?? "")?.[1] : undefined;
  const whole = words.flatMap((word) => [...word.matchAll(FILLED_BY_EXPANSION)].map((m) => m[1]));
  return [...whole, opened].filter((name) => INJECTED_VARIABLES.has(name));
};

/** One simple command: the names it leaves set in the shell, the names set for the command it runs, and that command or string. */
const readCommand = (allWords) => {
  const words = withoutRedirections(allWords);
  const local = [];
  let i = 0;
  // time, with -p and --, is a reserved word too: what follows it runs in this shell (time export NAME=value).
  while (KEYWORDS.has(words[i]) || words[i] === "time") i += words[i] === "time" ? 1 + timeOptions(words.slice(i + 1)) : 1;
  while (i < words.length && assigns(words[i], local)) i++;
  // builtin and command run the builtin named after them in this shell: read what follows as if they were not there.
  for (;;) {
    const left = words[i] === "command" ? commandRuns(words.slice(i + 1)).length : 0;
    if (words[i] === "builtin") i += words[i + 1] === "--" ? 2 : 1;
    else if (left > 0) i = words.length - left;
    else break;
  }
  const head = commandName(words[i]);
  // Alone, or with export and its kin, an assignment stays in the shell for the commands after it.
  if (head === null || DECLARERS.has(head)) {
    const args = words.slice(i + 1);
    for (const word of args) assigns(word, local);
    return { persists: local, local: [], bare: head === null ? [] : bareNames(args), commandWords: [] };
  }
  return { persists: [], local, commandWords: words.slice(i), ...runsThrough(words.slice(i), local) };
};

// The judge of a string run as commands. A shell's -c string runs in a child shell: it starts with what this
// one holds, and what it sets stays in it; what it finds is still found. eval runs in this shell.
const nestedJudge = (judge, runs) => (SHELLS.has(runs) ? { ...judge, shell: new Set(judge.shell) } : judge);

/** At depth 0, read into `shell` in order the plain assignments that open the command. → the commands after them */
const afterPlainRun = (text, shell, emptied, depth) => {
  const segments = shellSegments(text);
  const sure = depth === 0 ? shellSegments(PLAIN_PREFIX.exec(text)[0]).length : 0;
  let run = 0;
  for (; run < sure && plainAssignments(segments[run]); run++) {
    for (const [name, set] of leftSet(segments[run])) {
      shell[set ? "add" : "delete"](name);
      emptied[set ? "delete" : "add"](name);
    }
  }
  return segments.slice(run);
};

const BODY_MARK = /\0(\d+)\0/g;
// Takes off the mark and leaves the substitution as `$()`: a program name it builds keeps its `$`, so it counts as one that may be git or kj (`judge.governs`).
const unmarked = (word) => word.replaceAll(BODY_MARK, "");

/** Each simple command in order: a git or kj run, or a string nested too deep to read, gets what the shell holds and what was set for it. */
const scan = (cmd, outer, judge, depth) => {
  const { text, bodies } = readText(cmd);
  // A shell reading its commands from its input (a heredoc, <<< or a pipe): any word of the whole command naming git or kj counts.
  const everyWord = [...shellSegments(text).flat().map(unmarked), ...bodies];
  const read = new Set();
  // A body nested too deep to read that names git or kj counts as running them, with what the shell holds, outer and set inside it.
  const unreadBody = (body, env) => {
    if (!namesGoverned([body])) return;
    const inside = [...body.matchAll(/(?:^|\W)([A-Za-z_]\w*)\+?=/g)].map((m) => m[1]);
    for (const name of [...judge.shell, ...env, ...inside]) if (INJECTED_VARIABLES.has(name)) judge.found.add(name);
  };
  // A substitution body is a command of its own, in a child shell that starts with what this one holds when its command expands it.
  const readBodies = (marks, env = outer) => {
    for (const [, n] of marks.matchAll(BODY_MARK)) {
      if (read.has(n)) continue;
      read.add(n);
      if (depth >= MAX_DEPTH) { if (bodies[n] !== undefined) unreadBody(bodies[n], env); continue; }
      if (bodies[n] !== undefined) scan(bodies[n], env, nestedJudge(judge, "sh"), depth + 1);
    }
  };
  const segments = afterPlainRun(text, judge.shell, judge.emptied, depth);
  for (const [k, raw] of segments.entries()) {
    // The assignments that open a command run left to right: each word's bodies are read with the names given before it.
    const end = raw.findIndex((word) => !ASSIGNMENT.test(word));
    const heads = end < 0 ? raw : raw.slice(0, end);
    const before = [];
    for (const word of heads) {
      readBodies(word, [...outer, ...before]);
      const sets = [];
      assigns(unmarked(word), sets);
      for (const name of sets) before.push(name);
      if (end < 0) for (const name of sets) judge.shell.add(name);
    }
    readBodies(raw.slice(heads.length).join(" "));
    const words = raw.map(unmarked);
    const { persists, local, runs, args, payload, stdin, bare, commandWords } = readCommand(words);
    // read NAME, printf -v NAME, for NAME in: a command that is no declarer and has the name as a word may fill it.
    if (bare === undefined) for (const word of words) judge.emptied.delete(word);
    // A filled name stays set in the shell, and it may already be exported: in doubt the guard refuses.
    for (const name of filledNames(commandWords)) judge.shell.add(name);
    for (const name of expansionFills(words, segments[k + 1]?.map(unmarked))) judge.shell.add(name);
    for (const name of persists) judge.shell.add(name);
    for (const name of bare ?? []) if (!judge.emptied.has(name)) judge.shell.add(name);
    const env = [...outer, ...local];
    if (payload !== undefined && depth < MAX_DEPTH) { scan(payload, env, nestedJudge(judge, runs), depth + 1); continue; }
    // What git runs from its configuration is a script of its own, each value in a child shell.
    for (const value of runs === "git" && args ? gitRunsText(args) : []) {
      if (depth < MAX_DEPTH) scan(value, env, nestedJudge(judge, "sh"), depth + 1);
      else unreadBody(value, env);
    }
    // Only a string that is not read as commands: inside a read payload an echo is text.
    for (const name of valuesBeforeGoverned(wordsAfterExec(commandWords))) judge.found.add(name);
    const reads = stdin && namesGoverned(everyWord);
    if (payload === undefined && !reads && !judge.governs(runs)) continue;
    for (const name of [...judge.shell, ...env]) if (INJECTED_VARIABLES.has(name)) judge.found.add(name);
  }
  // A body whose mark is in no command is read at the end: none is left unread.
  readBodies(bodies.map((_, n) => `\0${n}\0`).join(""));
};

/** The injected variables a command gives a value for a git or kj run. → names in the order met, [] when none */
export const injectedVariables = (rawCmd) => {
  const cmd = String(rawCmd);
  const functions = new Set([...String(cmd).matchAll(FUNCTION_DEFINITION)].map((m) => m[1] ?? m[2]));
  // A command name with an expansion in it ($GIT, $(which kj)) cannot be read: it may be git or kj.
  const governs = (runs) => GOVERNED_COMMANDS.has(runs) || functions.has(runs) || Boolean(runs?.includes("$"));
  const judge = { shell: new Set(), emptied: new Set(), found: new Set(), governs };
  scan(String(cmd), [], judge, 0);
  return [...judge.found];
};
