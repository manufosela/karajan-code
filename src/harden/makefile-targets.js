/**
 * KJC-TSK-1506 (ADR 0051, #3763): a project that wraps its tools in a Makefile (PHP inside
 * Docker, say) runs them with `make <target>`. Those targets are its own interface, so the
 * hooks use them over the commands detected for the stack: lint (plus analyse or analyze),
 * test and format-check. Only the root Makefile counts.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// GNU make's own search order.
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];
// A rule line `name:`, `a b c:` or `name: deps`; `name := x` and `name ::= x` are variables,
// and special targets such as `.PHONY` start with a dot, so neither is read as a target.
const NAME = String.raw`[A-Za-z0-9][\w.-]*`;
const RULE = new RegExp(String.raw`^(${NAME}(?:[ \t]+${NAME})*)[ \t]*:(?![:=])`);

/** Each target of the root Makefile (the first one make itself would read) with its recipe lines. */
function makefileRecipes(projectDir) {
  const recipes = new Map();
  const file = MAKEFILES.map((name) => join(projectDir, name)).find((path) => existsSync(path));
  if (!file) return recipes;
  let current = [];
  for (const line of readFileSync(file, "utf8").replaceAll(/\\\r?\n[ \t]*/g, " ").split("\n")) {
    const rule = RULE.exec(line)?.[1];
    if (rule) {
      current = rule.split(/[ \t]+/);
      for (const target of current) if (!recipes.has(target)) recipes.set(target, []);
    } else if (line.startsWith("\t")) {
      for (const target of current) recipes.get(target).push(line);
    }
  }
  return recipes;
}

/** The targets the project's root Makefile defines. */
export const makefileTargets = (projectDir) => new Set(makefileRecipes(projectDir).keys());

// `docker compose` / `docker-compose`, with any global options before the subcommand.
const COMPOSE = String.raw`docker(?:-compose|[ \t]+compose)(?:[ \t]+-\S+(?:[ \t]+(?!(?:exec|run)\b)[^-\s]\S*)?)*[ \t]+`;
const IN_DOCKER = new RegExp(String.raw`\b(?:${COMPOSE}(?:exec|run)|docker[ \t]+exec)\b`);

// A command substitution or a separator: the line may run more than its first command.
const MAY_RUN_MORE = /\$\(|`|&&|[;|]/;

// A comment, or a line that only prints its text (`echo`, `printf`, `:`) and cannot run anything else.
const onlyMentions = (line) => {
  const command = line.replace(/^[\s@+-]+/, "");
  if (command.startsWith("#")) return true;
  return ["echo", "printf", ":"].includes(command.split(/\s/, 1)[0]) && !MAY_RUN_MORE.test(command);
};

/** Whether any recipe of the root Makefile runs its tool inside a container. */
export const makefileRunsInDocker = (projectDir) =>
  [...makefileRecipes(projectDir).values()].flat().some((line) => IN_DOCKER.test(line) && !onlyMentions(line));

// HU-5083: an exec call and its arguments, up to the next command on the line.
const DOCKER_EXEC = new RegExp(String.raw`\b(${COMPOSE}exec|docker[ \t]+exec)\b([^;&|]*)`, "g");
const OPTIONS_WITH_VALUE = new Set(["-e", "-u", "-w", "--env", "--user", "--workdir", "--index", "--env-file", "--detach-keys"]);
// In a cluster such as `-iu`, the next word is the value only when the first such letter ends it.
const takesValue = (option) => OPTIONS_WITH_VALUE.has(option) || /^-[^-euw]*[euw]$/.test(option);

/** The options of an exec call: what comes before the service or container name. */
function execOptions(args) {
  const words = args.trim().split(/[ \t]+/);
  const options = [];
  for (let i = 0; words[i]?.startsWith("-"); i += takesValue(words[i]) ? 2 : 1) options.push(words[i]);
  return options;
}

/** The fix for one exec call that needs a TTY, or null: compose allocates one unless told not to. */
function ttyFix([, call, args]) {
  const options = execOptions(args);
  if (call.includes("compose")) {
    return options.some((o) => o === "--no-TTY" || /^-[^-euw]*T/.test(o)) ? null : `add -T to \`${call}\``;
  }
  return options.some((o) => o === "--tty" || /^-[^-euw]*t/.test(o)) ? `remove -t from \`${call}\`` : null;
}

/** A warning for each exec call that needs a TTY in the targets these hook commands run from `dir`. */
function ttyWarnings(dir, commands) {
  const recipes = makefileRecipes(dir);
  const used = commands.flatMap((command) => Array.from(command?.matchAll(/\bmake ([A-Za-z0-9][\w.-]*)/g) ?? [], (m) => m[1]));
  return used.flatMap((target) => (recipes.get(target) ?? [])
    .filter((line) => !onlyMentions(line))
    .flatMap((line) => Array.from(line.matchAll(DOCKER_EXEC), ttyFix))
    .filter(Boolean)
    .map((fix) => `a git hook has no TTY: ${fix} in the ${target} target`));
}

const TARGET_OF_STEP = { lint: "lint", format: "format-check", test: "test" };

/** The PHP steps left out because the host cannot run them, with the target that brings each back. */
function missingTargets(projectDir, root, cmds) {
  if (root.language !== "php" || !makefileRunsInDocker(join(projectDir, root.dir))) return [];
  const where = root.dir === "." ? "" : `${root.dir}: `;
  return Object.entries(TARGET_OF_STEP)
    // A suite CI runs per PR is not a missing step.
    .filter(([step]) => !(root[step] ?? cmds[step]) && !(step === "test" && cmds.testSkippedByCi))
    .map(([step, target]) => `${where}the Makefile runs its tools in Docker, so the ${step} step does not run on the host: add a \`${target}\` target so the hook runs it where the project runs PHP`);
}

/** What kj harden says about the Makefiles behind the hook commands (per stack root, if any). */
export function makefileNotes(projectDir, cmds, language = null) {
  const roots = cmds.roots ?? [{ dir: ".", language }];
  // Top-level commands (all of them, or the pinned ones) run from the top; a root's own, from its dir.
  const sites = [{ ...cmds, dir: "." }, ...(cmds.roots ?? [])];
  const warnings = sites.flatMap((site) => ttyWarnings(join(projectDir, site.dir), [site.lint, site.format, site.test]));
  return [...new Set([...warnings, ...roots.flatMap((root) => missingTargets(projectDir, root, cmds))])];
}

/** The hook commands the Makefile gives, by step; a step it has no target for is left out. */
export function makefileCommands(projectDir) {
  const targets = makefileTargets(projectDir);
  const make = (...names) => names.filter((n) => targets.has(n)).map((n) => `make ${n}`);
  const lint = make("lint", targets.has("analyse") ? "analyse" : "analyze");
  const format = make("format-check");
  const test = make("test");
  return {
    ...(lint.length > 0 ? { lint: lint.join(" && ") } : {}),
    ...(format.length > 0 ? { format: format[0] } : {}),
    ...(test.length > 0 ? { test: test[0] } : {}),
  };
}
