/**
 * Card-first gate (KJC-TSK-0686, MG-A of épica KJC-PCS-0068): the rule
 * that work starts from a card moves from playbook text into the gate.
 * hu-board → the branch must reference a LIVE card (block by default);
 * planning-game/external → a live HU on the HU Board first, else a card-shaped
 * reference (warn default, block via method_gates.card_first). Exemptions explicit and visible:
 * base branch and configured prefixes (releases). No escape (ADR 0015): a
 * gate an agent can switch off is a suggestion.
 */
import { listPlans, loadPlan } from "../plan/plan-store.js";
import { escapeRegExp } from "../utils/escape-regexp.js";
import { verifyCardAlive } from "./card-verify.js";
import { baseBranchFrom } from "../config/base-branch.js";
import { tierOfHu } from "../hu/hu-tier.js";

// KJC-BUG-0323: coding/reviewing are the run working the HU, certified is ready
// to run; the gate blocked the pipeline's own commit on its own HU.
const LIVE_STATUSES = new Set(["pending", "running", "failed", "certified", "coding", "reviewing"]);
// Card-shaped reference: LIN-123, bb-002 and multi-segment ids like
// KJC-TSK-0684 (optional middle segments) — tight enough to skip slugs.
// Shared with the method report (MG-D): one pattern, one truth.
// The lookahead keeps a version tail from reading as a card (KJC-BUG-0154):
// `chore/release-4.22.0` matched "release-4" at the dot's word boundary, and
// the board-sync gate then demanded moving a card that exists nowhere.
export const CARD_REF_RE = /\b[a-z][a-z0-9]{1,9}(?:-[a-z][a-z0-9]{1,9})*-\d{1,6}\b(?!\.\d)/i;
const DEFAULT_EXEMPT_PREFIXES = ["chore/release-"];

// Token-boundary match: BB-002 must not satisfy a branch that actually
// references BB-0022 (reviewer catch — substring matching allowed work
// onto the wrong card).
export function refInBranch(ref, branchLower) {
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(String(ref).toLowerCase())}([^a-z0-9]|$)`).test(branchLower);
}

// HU-4285 (#4166): an adopted issue is named in a branch by its number: GH-187, or 187 right after
// the type prefix (feat/187-x). Only a whole token matches: 1870 and x-187 are other things.
function issueNumberInBranch(number, branchLower) {
  return refInBranch(`GH-${number}`, branchLower) || new RegExp(`^[a-z]+/${number}([^a-z0-9]|$)`).test(branchLower);
}

/** HU-6251: the reference by which the branch (lowercased) names the card, or null: its short or canonical id, a part of its external_ref, an adopted issue's number. */
export function cardRefInBranch(hu, branchLower) {
  // KJC-BUG-0353: an HU is also named by the id of its replica in an external tracker.
  // KJC-BUG-0443: a shared-board HU carries "repo#n · ref"; each part names it.
  return [hu.short_id, hu.id, ...String(hu.external_ref ?? "").split(" · ")].find((ref) => {
    const issue = /^[^\s#]+\/[^\s#]+#(\d+)$/.exec(ref ?? "")?.[1];
    return ref && (refInBranch(ref, branchLower) || (issue && issueNumberInBranch(issue, branchLower)));
  }) ?? null;
}

async function findLiveCardInBranch(projectDir, branch) {
  const needle = branch.toLowerCase();
  // Scan EVERY match before deciding: any live reference satisfies the
  // gate; a closed one is only reported when no live match exists
  // (reviewer catch — first-match could reject a branch that also
  // references a live card, depending on plan iteration order).
  let [closedHit, liveHit] = [null, null];
  const liveIds = [];
  for (const meta of await listPlans(projectDir)) {
    const plan = await loadPlan(projectDir, meta.planId);
    for (const h of plan.hus || []) {
      const ref = cardRefInBranch(h, needle);
      if (!ref) continue;
      // KJC-TSK-1885 (ADR 0073): the canonical id, which kj hu take resolves alone (a short id can repeat between plans).
      // HU-5414: the matched HU's tier (null: none); the board lookup cannot resolve an external ref.
      // HU-5708: huId, the HU's own id as kj notebook names its notebook (resolveCardContext), whichever alias the branch used.
      // HU-6251: every live card the branch names goes in liveIds, with both of its ids; the first is still the one callers get.
      if (LIVE_STATUSES.has(h.status)) {
        liveIds.push(h.short_id || h.id, h.id);
        liveHit ??= { ref, id: h.id, huId: h.short_id || h.id, live: true, status: h.status, tier: tierOfHu(h) };
      } else closedHit = { ref, id: h.id, live: false, status: h.status };
    }
  }
  return liveHit ? { ...liveHit, liveIds } : closedHit;
}

// A failed check under the effective policy: blocks, or passes with a warning.
const failedCheck = (effective, reason, extra = {}) => (effective === "block"
  ? { ok: false, mode: "block", reason, ...extra }
  : { ok: true, mode: "warn", reason, ...extra });

function exemption(config, branch, projectDir) {
  const exempt = config.method_gates?.card_first_exempt_branches || DEFAULT_EXEMPT_PREFIXES;
  if (exempt.some((p) => branch.startsWith(p))) {
    return { ok: true, mode: "exempt", reason: `branch prefix exempt (${branch.split("/")[0]}/…)` };
  }
  // The base branch belongs to the branch-first gate — card-first here
  // would only double-report (and HEAD covers detached checkouts in CI).
  if ([baseBranchFrom({ config, projectDir, announce: false }), "main", "master", "HEAD"].includes(branch)) {
    return { ok: true, mode: "exempt", reason: "base branch — the branch-first gate owns this case" };
  }
  return null;
}

async function huBoardCheck({ projectDir, branch, policy, all }) {
  const hit = await findLiveCardInBranch(projectDir, branch);
  if (hit?.live) return { ok: true, mode: "pass", ref: hit.ref, id: hit.id, huId: hit.huId, status: hit.status, tier: hit.tier, ...(all ? { huIds: hit.liveIds } : {}) };
  const reason = hit
    ? `branch references ${hit.ref} but its card is "${hit.status}" — card-first needs a live card (reopen it or create one: kj hu add)`
    : `no live card referenced in branch "${branch}" — create it first (kj hu add "…" --id <REF>) and name the branch after it`;
  return failedCheck(policy === "auto" ? "block" : policy, reason);
}

// A card-shaped reference in the branch, verified against the tracker when an adapter is declared.
async function trackerRefCheck({ config, projectDir, branch, deps, boardName, effective }) {
  const ref = branch.match(CARD_REF_RE)[0];
  const { verifyFn = verifyCardAlive } = deps;
  const v = await verifyFn({ ref, verifyCmd: config.board?.verify_cmd, projectDir });
  if (v.verified === false) {
    const reason = `branch references ${ref} but ${boardName} reports it "${v.status}" — card-first needs a live card in the tracker (create/reopen it there)`;
    return failedCheck(effective, reason, { level: v.level });
  }
  // KJC-TSK-0878 (issue #1371): "no he podido verificar" y "he verificado y
  // esta mal" no son lo mismo, y ambas pueden merecer una parada. El proyecto
  // decide si la primera para, y el mensaje dice cual de las dos es: un gate
  // que aprueba lo que no ha comprobado da una confianza que no ha ganado.
  // Sin adaptador declarado no hay nada que bloquear: la opcion no castiga a
  // quien aun no tiene verify_cmd.
  if (v.verified === null && config.board?.unverifiable === "block" && config.board?.verify_cmd) {
    return {
      ok: false, mode: "block", level: v.level,
      reason: `branch references ${ref} but the card could not be verified against ${boardName} — ${v.note} (board.unverifiable: block refuses to approve a check kj did not make)`,
    };
  }
  const huNote = `no live HU on the HU Board links ${ref}: kj hu add "…" --ref ${ref}`;
  return { ok: true, mode: "pass", ref, level: v.level, note: v.note ? `${v.note}; ${huNote}` : huNote };
}

// planning-game / external: presence check, upgraded to LIVENESS against
// the real tracker when board.verify_cmd declares an adapter
// (KJC-TSK-0732, issue #1371). Unverifiable degrades honestly — the
// result names its level so nobody mistakes branch-ref for tracker.
async function externalBoardCheck({ config, projectDir, branch, deps, backend, policy, all }) {
  const boardName = config.board?.name || backend;
  const effective = policy === "auto" ? "warn" : policy;
  // KJC-BUG-0353: the HU Board is always kj's board (KJC-BUG-0305) — a live HU
  // the branch names, or whose replica it names, is checked here, not guessed.
  const huHit = await findLiveCardInBranch(projectDir, branch);
  if (huHit?.live) return { ok: true, mode: "pass", ref: huHit.ref, id: huHit.id, huId: huHit.huId, status: huHit.status, level: "hu-board", tier: huHit.tier, ...(all ? { huIds: huHit.liveIds } : {}) };
  if (CARD_REF_RE.test(branch)) return trackerRefCheck({ config, projectDir, branch, deps, boardName, effective });
  const reason = `no card reference in branch "${branch}" — card-first on ${boardName}: create the card there and name the branch after it (e.g. feat/ABC-123-summary)`;
  return failedCheck(effective, reason);
}

// HU-6251: with `all`, a pass by a live HU also carries huIds, every live card the branch names (huId stays the first).
// `exemptions: false` asks whose the branch is, which the review gate's exemptions (release prefixes, the base branch) do not change.
export async function checkCardFirst({ config = {}, projectDir = process.cwd(), branch, deps = {}, all = false, exemptions = true }) {
  const exempt = exemptions ? exemption(config, branch, projectDir) : null;
  if (exempt) return exempt;
  const backend = config.state_backend || "hu-board";
  const policy = config.method_gates?.card_first || "auto";
  if (backend === "hu-board") return huBoardCheck({ projectDir, branch, policy, all });
  return externalBoardCheck({ config, projectDir, branch, deps, backend, policy, all });
}

/**
 * KJC-TSK-1885 (ADR 0073): a review on a branch whose card is still pending
 * takes it (kj hu take), or the card-first gate blocks with the reason.
 */
export async function takeIfPending({ config, card, hu }) {
  if (!card?.ok || card.status !== "pending" || !card.id) return card;
  try {
    // Dynamic import: the hu command loads only when there is a card to take.
    const huCommand = hu ?? (await import("../commands/hu.js")).huCommand;
    await huCommand({ config, action: "take", args: [card.id], flags: {} });
    return { ...card, status: "running" };
  } catch (err) {
    return { ok: false, mode: "block", ref: card.ref, reason: `${card.id} is pending and kj could not take it: ${err.message}` };
  }
}
