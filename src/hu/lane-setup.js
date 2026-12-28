/**
 * Lane setup (KJC-TSK-1371, #2852, step 6 of #2566): a lane `kj worktree start` creates is
 * ready on creation. Three things a fresh git worktree lacks, because git does not track them:
 * - the clone identity (.karajan/identity.local.yml), which the hooks read from the lane root
 *   so the identity lock knows who pushes; copied from the main checkout when it has one;
 * - the Sentinel wiring (.claude/settings.json hooks and .karajan/harness), installed in the
 *   lane with the same installers `kj harden` uses, so the first write there is governed.
 * - the operator's local kj config (.karajan/kj.config.yml), copied only when git ignores it in the
 *   main checkout and in the lane (#3554): a tracked one is the branch's, never injected.
 * - the operator's personal rules (.karajan/rules.local.yml, ADR 0017), on the same terms
 *   (KJC-BUG-0646): without them the Sentinel enforces no personal rule inside the lane.
 * A step that fails stops the start loudly, naming the step: never a half-set lane in silence.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { installSentinelHooks } from "../harden/sentinel-hooks.js";
import { installHarnessHooks } from "../harden/harness-hooks.js";
import { mainCheckout } from "../utils/main-checkout.js";
import { giveLaneHooks, isLaneHooksCopy, noHooksLine } from "./lane-hooks.js";

const IDENTITY = path.join(".karajan", "identity.local.yml");
const LOCAL_CONFIG = path.join(".karajan", "kj.config.yml");
const LOCAL_RULES = path.join(".karajan", "rules.local.yml");
const INHERITED = [LOCAL_CONFIG, LOCAL_RULES];
const INSTALLERS = { sentinel: installSentinelHooks, harness: installHarnessHooks };

/** What setupLane writes into a lane (and the Sentinel's runtime state): never the lane's work. */
// KJC-TSK-1444: the wiring lives in settings.local.json now; settings.json stays for lanes wired before.
export const isLaneSetupPath = (p) => p === IDENTITY || p === path.join(".claude", "settings.json") || p === path.join(".claude", "settings.local.json") || p.startsWith(path.join(".karajan", "harness") + path.sep);

/** The copy setupLane made: the lane's file still holds the main checkout's bytes. */
function inheritedCopy(lanePath, rel) {
  const source = path.join(mainCheckout(lanePath), rel);
  return fs.existsSync(source) && fs.readFileSync(path.join(lanePath, rel)).equals(fs.readFileSync(source));
}

/** A file setupLane left in the lane; the local config, rules and hooks (HU-6214) only as copies git ignores. */
export const isLaneSetupFile = (lanePath, rel, ignored) => isLaneSetupPath(rel) || (ignored && Boolean(lanePath) && ((INHERITED.includes(rel) && inheritedCopy(lanePath, rel)) || isLaneHooksCopy(lanePath, rel)));

/** A folder git lists whole (an ignored `.claude/`) is setup only when every file in it is. */
function onlySetup(lanePath, dir, ignored) {
  try {
    const files = fs.readdirSync(path.join(lanePath, dir), { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
    return files.every((d) => isLaneSetupFile(lanePath, path.relative(lanePath, path.join(d.parentPath, d.name)), ignored));
  } catch {
    return false;
  }
}

/** `git status --porcelain` lines that are the lane's own work, setup files left out. */
export const laneWork = (porcelain, lanePath) => porcelain.split("\n").filter(Boolean).filter((line) => {
  const p = line.slice(3);
  const ignored = line.startsWith("!! ");
  return !(isLaneSetupFile(lanePath, p, ignored) || (p.endsWith("/") && lanePath && onlySetup(lanePath, p, ignored)));
});

function step(name, fn) {
  try {
    return fn();
  } catch (err) {
    throw new Error(`lane setup failed at ${name}: ${err?.message || err}`, { cause: err });
  }
}

/** Whether git ignores `rel` in `dir` (a tracked file never is); a git that cannot answer is loud. */
function gitIgnores(dir, rel) {
  const r = spawnSync("git", ["-C", dir, "check-ignore", "-q", "--", rel], { encoding: "utf8" });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore failed in ${dir}: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.status === 0;
}

/** How the lane holds the file, for the log: "linked to" main's, or "copied from" it (the copy fallback). */
const linkedOrCopied = (lanePath, rel) => (fs.lstatSync(path.join(lanePath, rel)).isSymbolicLink() ? "linked to" : "copied from");

/**
 * HU-4757: the operator's local file is ONE file. Where git ignores it on both sides the lane gets a
 * symlink to the main checkout's, so a later change there (the panel's reviewer, say) is seen at once;
 * an older plain copy is replaced so lanes made before converge. Never a tracked file, never a lane
 * file git does not ignore. Where a symlink needs privileges (EPERM, Windows) a plain copy is made
 * instead; it is replaced by the link, or a fresh copy, the next time the lane is set up.
 * @returns {boolean} whether the lane's file was created or replaced
 */
function linkLocalFile(mainDir, lanePath, rel) {
  const source = path.join(mainDir, rel);
  const target = path.join(lanePath, rel);
  if (!fs.existsSync(source) || !gitIgnores(mainDir, rel) || !gitIgnores(lanePath, rel)) return false;
  const held = fs.lstatSync(target, { throwIfNoEntry: false });
  if (held?.isSymbolicLink() && fs.readlinkSync(target) === source) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { force: true });
  try {
    fs.symlinkSync(source, target);
  } catch (err) {
    if (err?.code !== "EPERM") throw err;
    fs.copyFileSync(source, target);
  }
  return true;
}

/** HU-6214: the main checkout's untracked hooks; a lane kj cannot give them to is said, with its fix. */
function laneHooks(mainDir, lanePath, logger) {
  let hooks;
  try { hooks = giveLaneHooks({ mainDir, lanePath }); } catch (err) { hooks = { given: [], missing: true, error: err.message }; }
  if (hooks.given.length > 0) logger.info?.(`  hooks: ${hooks.given.length} copied from the main checkout (git ignores them)`);
  if (hooks.missing) logger.warn?.(`! ${noHooksLine(lanePath)}${hooks.error ? ` (${hooks.error})` : ""}`);
}

/** @returns {Promise<{ identity: boolean, config: boolean, rules: boolean, wired: boolean }>} */
export async function setupLane({ mainDir, lanePath, logger = console, install = INSTALLERS }) {
  const source = path.join(mainDir, IDENTITY);
  const identity = step("the clone identity", () => {
    if (!fs.existsSync(source)) return false;
    fs.mkdirSync(path.join(lanePath, ".karajan"), { recursive: true });
    fs.copyFileSync(source, path.join(lanePath, IDENTITY));
    return true;
  });
  if (identity) logger.info?.(`  identity: ${IDENTITY} copied from the main checkout`);
  else logger.warn?.(`! no ${IDENTITY} in the main checkout: run kj identity set in the lane before pushing`);

  const config = step("the local kj config", () => linkLocalFile(mainDir, lanePath, LOCAL_CONFIG));
  if (config) logger.info?.(`  config: ${LOCAL_CONFIG} ${linkedOrCopied(lanePath, LOCAL_CONFIG)} the main checkout (git ignores it)`);

  const rules = step("the personal rules", () => linkLocalFile(mainDir, lanePath, LOCAL_RULES));
  if (rules) logger.info?.(`  rules: ${LOCAL_RULES} ${linkedOrCopied(lanePath, LOCAL_RULES)} the main checkout (git ignores it)`);

  step("the Sentinel wiring", () => {
    const quiet = { info: () => {}, warn: (m) => logger.warn?.(m) };
    // KJC-BUG-0537 (#3739): only the lane's ignored settings.local.json; the versioned settings.json
    // is the branch's, and editing it made the start reject the lane it had just created.
    const opts = { projectDir: lanePath, logger: quiet, moveShared: false };
    // HU-6168: in turn, so a Sentinel refused (its record not git-ignored) wires nothing more, and says why.
    for (const name of ["sentinel", "harness"]) {
      const r = install[name](opts);
      if (!r?.wired) throw new Error(`the hooks were not wired (${r?.reason ?? "unreadable .claude/settings.json?"})`);
    }
  });
  logger.info?.("  Sentinel: hooks wired in the lane");
  laneHooks(mainDir, lanePath, logger);
  return { identity, config, rules, wired: true };
}
