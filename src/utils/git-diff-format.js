/**
 * KJC-BUG-0408 (#2560): kj reads the diffs git prints for it (privacy, sonar, review, guards),
 * and every parser expects `a/` and `b/`. A user's diff.mnemonicPrefix (c/, i/, w/), noprefix or
 * srcPrefix changed those headers: the suite went red on that machine and the privacy gate saw
 * no file and passed. kj pins the format of the git it runs through the environment (the
 * GIT_CONFIG_COUNT protocol, git >= 2.31), so every child inherits it and no parser depends on
 * the user's gitconfig. The pins are appended after whatever config the environment carries.
 */

// KJC-BUG-0415 (#2622): a verdict binds to the hash of the diff text, so every option that
// changes that text is pinned to git's default too, or the hash kj review --staged records on a
// machine with diff.algorithm=histogram is not the one CI recomputes.
export const PINS = [
  ["diff.mnemonicPrefix", "false"],
  ["diff.noprefix", "false"],
  ["diff.srcPrefix", "a/"],
  ["diff.dstPrefix", "b/"],
  ["diff.algorithm", "myers"],
  ["diff.context", "3"],
  ["diff.interHunkContext", "0"],
  ["diff.indentHeuristic", "true"],
  ["diff.suppressBlankEmpty", "false"],
  ["diff.renames", "true"],
  ["diff.relative", "false"],
  ["color.diff", "false"],
  // HU-6314: diff.submodule=log or diff prints the submodule's commits instead of its Subproject lines.
  ["diff.submodule", "short"],
];

// HU-6314: a pin of diff.ignoreSubmodules is not enough: submodule.<name>.ignore (.gitmodules or the
// config) wins over it, and only the command line option wins over both. Every diff a verdict hashes,
// the reviewer reads or a hash is compared with takes it: a moved submodule commit always shows, the
// files edited inside a submodule never do. HU-6315: so does what kj measures, publishes or splits.
export const SUBMODULE_DIFF_ARG = "--ignore-submodules=dirty";
// HU-6315: the edits inside a submodule show as the person's settings say (withMovedSubmodules), except to what watches an
// agent (a coder's tree stamp, the card cycle's snapshot): it takes this one, so work left there is never taken for no change.
export const SUBMODULE_TREE_ARG = "--ignore-submodules=none";

/**
 * HU-6315: a list of the tree for the person (what kj pr and kj commit refuse on, a card's lists): `ask(options)` lists it
 * with no option, so their settings say whether the edits inside a submodule show, and with SUBMODULE_DIFF_ARG, so a moved
 * one always does; joined, each path once (pathOf names an entry's path). An `ask` that answers promises gets a promise.
 */
export function withMovedSubmodules(ask, pathOf = (entry) => entry) {
  const once = (lists) => [...Map.groupBy(lists.flat(), pathOf).values()].map(([first]) => first);
  const lists = [ask([]), ask([SUBMODULE_DIFF_ARG])];
  return lists.every(Array.isArray) ? once(lists) : Promise.all(lists).then(once);
}
const PINNED = "KJ_GIT_DIFF_PINNED";

/** HU-6314: whether the last entries of `env`'s config are these pins; the flag alone survives a child that reset GIT_CONFIG_COUNT. */
function holdsPins(env, count) {
  const from = count - PINS.length;
  return from >= 0 && PINS.every(([key, value], i) => env[`GIT_CONFIG_KEY_${from + i}`] === key && env[`GIT_CONFIG_VALUE_${from + i}`] === value);
}

const configCount = (env) => Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;

/** The variables that give git the config `pairs` ([key, value]) after what `env` already carries: the last value of a key wins. */
export function gitConfigEnv(pairs, env = process.env) {
  const count = configCount(env);
  const added = pairs.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${count + i}`, key], [`GIT_CONFIG_VALUE_${count + i}`, value]]);
  return Object.fromEntries([...added, ["GIT_CONFIG_COUNT", String(count + pairs.length)]]);
}

/** Pin git's diff headers to a/ and b/ for every git that inherits `env`; idempotent. */
export function pinGitDiffFormat(env = process.env) {
  if (env[PINNED] && holdsPins(env, configCount(env))) return env;
  return Object.assign(env, gitConfigEnv(PINS, env), { [PINNED]: "1" });
}
