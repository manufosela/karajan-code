// HU-5833 (ADR 0087): a step the card's table refuses runs once with the user's exception (kj step-except), signed on the phone
// over card, step, tree diff and reason. Kept under .karajan, admitted only for that exact diff and a signer of the repo's
// roster, used once across all its worktrees and written with its reason to the governance log.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalPayload, readPasskeyCredentials, readSigners, verifySignedFiles } from "../harden/phone-sign.js";
import { recordGateDecision } from "../policy/decisions.js";

const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
// Ids or paths, a line per file at most (64 MiB: half a million), with only git's final newline cut: a path may end in a space.
const git = (projectDir, args, env = process.env, input = undefined) => execFileSync("git", args, { cwd: projectDir, env, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: "pipe" }).replace(/\n$/, "");
const dirOf = (projectDir) => join(projectDir, ".karajan", "step-exceptions");
const pathOf = (projectDir, card, step, diff) => join(dirOf(projectDir), `${assertCardId(card)}--${step}--${diff}.json`);

/** A card id that is safe as a file name; anything else throws. */
export function assertCardId(cardId) {
  if (!CARD_ID.test(String(cardId ?? ""))) throw new Error(`step-except: "${cardId}" is not a card id`);
  return cardId;
}

// The tree the copy holds, with kj's state taken out of the copy: an exclude pathspec in `git add` naming an ignored path fails.
const treeOf = (projectDir, env) => { git(projectDir, ["rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", ".kj", ".karajan"], env); return git(projectDir, ["write-tree"], env); };

/** The tree's work beyond HEAD, kj's state aside, by git's own ids (every mode, symlink and binary, of any size): HEAD's tree, the staged
 * one, the working one with its untracked files and its files' bytes as on disk, built in a throwaway copy of the index, never the user's. */
export function treeDiffHash(projectDir) {
  const [index, head] = git(projectDir, ["rev-parse", "--git-path", "index", "HEAD^{tree}"]).split("\n");
  const dir = mkdtempSync(join(tmpdir(), "kj-step-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    if (existsSync(resolve(projectDir, index))) copyFileSync(resolve(projectDir, index), env.GIT_INDEX_FILE);
    const staged = treeOf(projectDir, env);
    // A fresh index of the staged tree holds no stat cache and no assume-unchanged or skip-worktree mark, which git add
    // trusts without reading the file: every file is read for what it holds now, whatever the user's index says of it.
    git(projectDir, ["read-tree", staged], env);
    git(projectDir, ["add", "-A", "--", "."], env);
    const working = treeOf(projectDir, env);
    // A tree holds a submodule only as its commit: what still differs from this index is work inside one, edits or untracked
    // files no hash here holds, so it throws. --ignore-submodules=none: no submodule.*.ignore or diff.ignoreSubmodules hides it.
    const unheld = git(projectDir, ["diff-files", "--name-only", "--ignore-submodules=none"], env);
    if (unheld) throw new Error(`step-except: ${unheld.split("\n").join(", ")} holds uncommitted work no exception's diff can hold: commit it inside the submodule or set it aside`);
    // git add stores what a clean filter or an eol conversion leaves of a file: hash-object reads its bytes back by the quoted path.
    const files = git(projectDir, ["-c", "core.quotePath=true", "ls-files", "-s"], env).matchAll(/^100\d+ \S+ \d\t(.+)$/gm);
    const raw = git(projectDir, ["hash-object", "--no-filters", "--stdin-paths"], env, Array.from(files, ([, path]) => path).join("\n"));
    return sha256(`${head}\n${staged}\n${working}\n${raw}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the phone signs: one entry naming the card and step, whose hash binds the diff and the reason. */
export const stepExceptionFiles = ({ card, step, diff, why }) => [{ file: `step-exception/${card}/${step}`, sha256: sha256(`${card}\n${step}\n${diff}\n${why}`) }];

/** Keeps the signed exception for the card, the step and the diff it was signed for. */
export function saveStepException(projectDir, { card, step, diff, why, signature }) {
  mkdirSync(dirOf(projectDir), { recursive: true });
  const file = pathOf(projectDir, card, step, diff);
  writeFileSync(file, `${JSON.stringify({ v: 1, card, step, diff, why, signature }, null, 2)}\n`);
  return file;
}

// The replay id is what the signature authenticates, its canonical payload with the request's own cid and nonce, never the
// block as written: the same approval with its properties reordered or its signature re-encoded is the same exception.
const exceptionId = (block) => sha256(canonicalPayload({ ...block.signature, files: stepExceptionFiles(block) }));

// Each use is claimed in the repository's common git dir, which all its linked worktrees share, by a create that fails when
// the id is there: an exception put back after its use, copied into another worktree or consumed twice at once is admitted once.
function claimOnce(projectDir, id) {
  const dir = join(git(projectDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), "kj-step-exceptions");
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, id), "", { flag: "wx" }); return true; } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
}

function validException(projectDir, block, { card, step, diff }) {
  if (block?.card !== card || block.step !== step || block.diff !== diff || typeof block.why !== "string") return false;
  const signers = { keys: new Set(readSigners({ projectDir })), passkeys: readPasskeyCredentials({ projectDir }) };
  return verifySignedFiles({ sig: block.signature, files: stepExceptionFiles(block), ...signers }).ok;
}

const readBlock = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
// The tree is hashed only for a card and step with an exception waiting: a refusal with none reads no tree.
const waiting = (projectDir, card, step) => existsSync(dirOf(projectDir)) && readdirSync(dirOf(projectDir)).some((name) => name.startsWith(`${card}--${step}--`));

/** The exception for the card and step at the tree's current diff, signed by the roster: its block, read and never spent. */
export function findStepException(projectDir, { card, step }) {
  if (!CARD_ID.test(String(card ?? "")) || !waiting(projectDir, card, step)) return null;
  const diff = treeDiffHash(projectDir);
  const block = readBlock(pathOf(projectDir, card, step, diff));
  return block && validException(projectDir, block, { card, step, diff }) ? block : null;
}

/** Spends the exception found while the tree still hashes to its diff and no worktree used it: claims, logs `exempt`, removes it. {why}, else null. */
export function consumeStepException(projectDir, block) {
  const exception = block && exceptionId(block);
  // Hashed again: a tree that moved after the lookup (kj review's gates run in between) spends nothing.
  if (!exception || treeDiffHash(projectDir) !== block.diff || !claimOnce(projectDir, exception)) return null;
  const { card, step, diff, why, signature } = block;
  recordGateDecision(projectDir, { decision: "exempt", gate: "card-step", card, step, diff, why, signer: signature.signer ?? signature.credentialId ?? null, exception });
  rmSync(pathOf(projectDir, card, step, diff), { force: true });
  return { why };
}
