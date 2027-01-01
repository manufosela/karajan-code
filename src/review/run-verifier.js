/**
 * KJC-TSK-1195 (#2369, part 2): runs the finding verifier of a third-party review.
 * The verifier must be of another provider family than the reviewer (the same
 * family repeats the same blind spots); it is asked once, with every finding and
 * its hunk, and its answer goes through applyVerification. A verifier that fails
 * leaves the review as it was, every finding unverified, and says why.
 */
import { createAgent } from "../agents/index.js";
import { callLimits } from "../agents/call-limits.js";
import { applyVerification, buildVerifierPrompt } from "./finding-verifier.js";
import { runningFamily, withoutLegacyPin } from "./reviewer-backups.js";

/** HU-6104: the family of the model that runs (a dead or incompatible pin runs the default), as kj review judges cross review; null when unknown. */
export const familyOf = runningFamily;

/** The verdicts in the verifier's answer: the JSON array, even wrapped in prose or a fence; else none. */
export function parseVerdicts(text) {
  const raw = String(text ?? "");
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Throws when the verifier is the reviewer's family; warns when either family cannot be told. */
export function assertCrossFamily({ reviewer, reviewerModel = null, verifier, verifierModel = null, logger, flag = "--verifier" }) {
  const theirs = familyOf(reviewer, reviewerModel);
  const mine = familyOf(verifier, verifierModel);
  if (theirs && theirs === mine) {
    throw new Error(`${flag} ${verifier} is the same family (${mine}) as the reviewer ${reviewer}: it would repeat its blind spots; pick another family`);
  }
  if (!theirs || !mine) logger?.warn?.(`${flag}: the family of ${mine ? reviewer : verifier} cannot be told; make sure it differs from the reviewer's`);
}

/** The findings after the verifier, and the verification block. */
export async function verifyFindings({ findings, diff, verifier, model = null, config, logger, createAgentFn = createAgent }) {
  // HU-6104: the verifier runs its own model or its default, as assertCrossFamily judged it; never the declared reviewer's
  // legacy pin, which agy (models of several families) would take, running the reviewer's family behind the check.
  const cfg = withoutLegacyPin({ ...config, roles: { ...config?.roles, reviewer: { provider: verifier, model } } });
  let res;
  try {
    res = await createAgentFn(verifier, cfg, logger).reviewTask({ prompt: buildVerifierPrompt(findings, diff), role: "reviewer", ...callLimits(config) });
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  if (!res?.ok) {
    const out = applyVerification(findings, [], { verifier, model });
    const who = res?.timedOut ? `${verifier} did not answer: ` : "";
    return { ...out, verification: { ...out.verification, error: `${who}${res?.error ?? "the verifier gave no answer"}` } };
  }
  return applyVerification(findings, parseVerdicts(res.output), { verifier, model });
}
