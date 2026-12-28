// HU-6251: the one place that decides whether a card goes on in the checked-out branch. Built on checkCardFirst, the answer kj review --staged uses,
// without its exemptions (release prefixes, card_first_exempt_branches): they are the review gate's, and do not change whose the branch is.
// Refused: a branch that names another live card and not this one, and the base branch. Any other branch (none that names a card kj can follow,
// another tracker's card, a closed card, a detached HEAD, a card kj does not hold) is not this gate's to refuse.
import { execFileSync } from "node:child_process";
import { baseBranchFrom } from "../config/base-branch.js";
import { cardRefInBranch, checkCardFirst } from "../review/card-first.js";
import { branchOf } from "../review/correction-rounds.js";
import { HU_BOARD_ID, planHu } from "./board-lookup.js";

const git = (projectDir, args) => execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Local branches that name the card, by the matching findLiveCardInBranch uses (cardRefInBranch: HU-70 is not HU-7); a card no plan holds, by its own id. */
async function ownBranches(projectDir, cardId) {
  const hu = (await planHu(projectDir, cardId)) ?? { id: cardId };
  const names = git(projectDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n").filter(Boolean);
  return names.filter((name) => cardRefInBranch(hu, name.toLowerCase()));
}

/** The folder of another worktree where `branch` is checked out, or null. */
function laneFolder(projectDir, branch) {
  const here = git(projectDir, ["rev-parse", "--show-toplevel"]).trim();
  const entries = git(projectDir, ["worktree", "list", "--porcelain"]).split("\n\n");
  for (const entry of entries) {
    const [dir, ref] = [/^worktree (.+)$/m.exec(entry)?.[1], /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1]];
    if (dir && ref === branch && dir !== here) return dir;
  }
  return null;
}

/** How the card goes on: its own branch here, the folder where that branch is checked out, else kj hu start. */
async function wayOnFor(projectDir, cardId) {
  const [own] = await ownBranches(projectDir, cardId);
  if (!own) return `kj hu start ${cardId}`;
  const folder = laneFolder(projectDir, own);
  return folder ? `cd ${folder}` : `git switch ${own}`;
}

/** The owner of the branch (another live card), or null when it names none. A branch naming this card among others is its own: returns undefined. */
async function ownerOf({ projectDir, cardId, config, branch }) {
  const found = await checkCardFirst({ config, projectDir, branch, all: true, exemptions: false });
  const ids = found.huIds ?? (found.huId ? [found.huId] : []);
  if (ids.some((id) => id.toLowerCase() === cardId.toLowerCase())) return undefined;
  return ids[0] ?? null;
}

/**
 * null when the card may go on in the checked-out branch, else { branch, owner, wayOn, reason }: owner is the other live card whose
 * branch it is, or null for the base branch. `base` is the command's --base, refused as the configured base is.
 */
export async function cardBranch({ projectDir, cardId, config = {}, base = null }) {
  if (!HU_BOARD_ID.test(cardId ?? "")) return null;
  const branch = await branchOf(projectDir);
  if (!branch || branch === "HEAD") return null;
  const isBase = [base, baseBranchFrom({ config, projectDir, announce: false }), "main", "master"].includes(branch);
  const owner = isBase ? null : await ownerOf({ projectDir, cardId, config, branch });
  if (owner === undefined || (!isBase && owner === null)) return null;
  const wayOn = await wayOnFor(projectDir, cardId);
  const whose = isBase ? "the base branch" : `${owner}'s`;
  return { branch, owner, wayOn, reason: `the branch ${branch} is ${whose}, not ${cardId}'s: go on with ${wayOn}` };
}
