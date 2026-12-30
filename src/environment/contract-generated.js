// HU-6294: the rules files kj init writes (.karajan/coder-rules.md, review-rules.md, atril.lock.json) travel with the repo.
// Where an earlier kj left them loose, one untracked that holds exactly what kj generates today for this project is kj's
// and goes into the contract commit; any other is the person's, left out and named. Judged beside contract-ownership.js,
// by both kj harden and kj env install.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBaseBranch } from "../config/base-branch.js";
import { installKarajanCommands } from "../commands/init-atril.js";
import { renderProjectCoderRules } from "../commands/init-coder-rules.js";
import { REVIEW_RULES_TEXT } from "../commands/init-review-rules.js";
import { contractChanges } from "./contract-commit.js";

const CODER_RULES = ".karajan/coder-rules.md";
const REVIEW_RULES = ".karajan/review-rules.md";
const ATRIL_LOCK = ".karajan/atril.lock.json";
const RULES_FILES = [CODER_RULES, REVIEW_RULES, ATRIL_LOCK];
const SILENT = { info() {}, warn() {} };

/** The bytes of a regular file as text, null for a link, a folder or what cannot be read. */
function textOf(projectDir, file) {
  try {
    return lstatSync(join(projectDir, file)).isFile() ? readFileSync(join(projectDir, file), "utf8") : null;
  } catch { return null; }
}

/**
 * The atril lock kj writes today: what installing kj's commands in a scratch folder leaves. Atril writes it with sorted
 * keys, no timestamp and no local path (its lock.js), so these are the bytes kj init writes in any project.
 */
function generatedLock() {
  const scratch = mkdtempSync(join(tmpdir(), "kj-atril-lock-"));
  try {
    installKarajanCommands({ projectDir: scratch, logger: SILENT, offerRulesync: false });
    return readFileSync(join(scratch, ATRIL_LOCK), "utf8");
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** What kj generates today for this project, per rules file. */
async function kjVersionOf(projectDir, file) {
  if (file === REVIEW_RULES) return REVIEW_RULES_TEXT;
  if (file === CODER_RULES) return renderProjectCoderRules({ base: await resolveBaseBranch(projectDir), projectDir });
  return generatedLock();
}

const isUntracked = (projectDir, file) => {
  try { execFileSync("git", ["-C", projectDir, "ls-files", "--error-unmatch", "--", file], { stdio: "ignore" }); return false; } catch { return true; }
};

const isInHead = (projectDir, file) => {
  try { execFileSync("git", ["-C", projectDir, "cat-file", "-e", `HEAD:${file}`], { stdio: "ignore" }); return true; } catch { return false; }
};

/**
 * Of the dirty contract files, the rules files that are kj's (untracked, holding what kj generates today) stop counting as dirty.
 * @param {string} projectDir
 * @param {Set<string>} dirty the contract files already changed before kj generated anything
 * @returns {Promise<{dirty: Set<string>, leftOut: string[]}>} leftOut: one line per rules file that stays out, with its reason
 */
export async function withoutKjRules(projectDir, dirty) {
  // The rules files git sees as changed now are judged whatever `dirty` said: a gitignore completed after it was taken exposes them.
  const now = contractChanges(projectDir);
  const rest = new Set([...dirty, ...RULES_FILES.filter((f) => now.has(f))]);
  const leftOut = [];
  for (const file of RULES_FILES.filter((f) => rest.has(f))) {
    const text = textOf(projectDir, file);
    const untracked = isUntracked(projectDir, file);
    const loose = untracked && !isInHead(projectDir, file);
    const kjs = text !== null && loose && text === (await kjVersionOf(projectDir, file));
    if (kjs) rest.delete(file);
    else if (untracked && !loose) leftOut.push(`${file} is left out of the contract commit: its deletion is staged, so it is yours`);
    else leftOut.push(`${file} is left out of the contract commit: it is not what kj generates for this project today, so it is yours`);
  }
  return { dirty: rest, leftOut };
}
