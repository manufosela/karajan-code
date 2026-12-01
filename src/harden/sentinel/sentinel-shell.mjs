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
  const end = () => {
    if (word !== null) segs.at(-1).push(word);
    word = null;
  };
  for (const ch of String(cmd)) {
    // A backslash keeps the next char literal (an escaped blank joins the word),
    // except inside single quotes.
    if (escaped) { word += ch; escaped = false; continue; }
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
const GIT_GLOBAL_WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace"]);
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
function splitOutsideQuotes(cmd) {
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
  const end = () => {
    if (word) { tokens.push(word); }
    word = null;
  };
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
const GIT_WRITES = ["--output", "--ext-diff", "--textconv"]; // git takes them abbreviated too
const gitWrites = (v) => GIT_WRITES.some((o) => v.startsWith(o) || (v.length > 3 && o.startsWith(v.split("=")[0])));
// The only commands whose arguments are checked: no expansion and no glob reaches them.
const FORMS = {
  cd: (args) => args.length === 1 && !args[0].v.startsWith("-"),
  sed: ([flag, script, ...files]) => flag?.v === "-n" && /^[0-9$,;p ]+$/.test(script?.v) && files.every((w) => !w.v.startsWith("-")),
  git: (args) => /^(?:log|show|diff|status|blame)$/.test(args[0]?.v) && !args.some((w) => gitWrites(w.v)),
};
const proveCommand = ([name, ...args]) => need(PLAIN.has(name.v)
  || (Object.hasOwn(FORMS, name.v) && args.every((w) => !w.exp && !w.glob) && FORMS[name.v](args)));

// A lowercase name cannot be PATH, SECONDS or any other variable that changes what runs.
const proveForHeader = ([, name, keyword, ...items]) => need(/^[a-z]\w*$/.test(name?.v) && keyword?.v === "in" && items.every((w) => !w.exp));

/** One command, or the header of a loop that then waits for its "do". */
const proveClause = (words, loops) => {
  if (!words.length) { return; }
  if (words[0].v !== "for" || words[0].q) { proveCommand(words); }
  else {
    proveForHeader(words);
    loops.awaitsDo = true;
  }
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

/** Throws unless every command in the tokens is proven to read, and every loop closes. */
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
