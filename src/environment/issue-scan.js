/**
 * HU-5205: the privacy scan `kj report-issue` runs before anything leaves the machine.
 * Same engines as `kj privacy scan` and the output guard; no pattern list of its own.
 */
import { CREDENTIAL_PATTERNS, scanDiff } from "../guards/output-guard.js";
import { loadPrivacyList, scanText } from "../privacy/scan.js";

const CREDENTIAL_IDS = new Set(CREDENTIAL_PATTERNS.map((p) => p.id));
/** Warnings elsewhere, blocking here: the target is public. */
const PUBLIC_BLOCKERS = new Set(["secret-assignment", "conn-string"]);

function privacyHits(text, source, list) {
  return scanText(text, { list, source })
    .filter((f) => f.severity === "block" || PUBLIC_BLOCKERS.has(f.type))
    // the scanner appends advice to some masked values: only the value is listed
    .map(({ type, line, masked }) => ({ type, line, masked: masked.split(" — ")[0] }));
}

/** scanDiff reads added lines: the space keeps a line starting with "++" from reading as a header. */
function credentialHits(text, source) {
  const lines = text.split("\n");
  const added = lines.map((line) => `+ ${line}`).join("\n");
  return scanDiff(`+++ b/${source}\n@@ -0,0 +1,${lines.length} @@\n${added}`).violations
    .filter((v) => CREDENTIAL_IDS.has(v.id))
    .map(({ id, line }) => ({ type: id, line, masked: "***" }));
}

function scanDraft({ title, body }, list) {
  return Object.entries({ title, body }).flatMap(([source, text]) =>
    [...privacyHits(text, source, list), ...credentialHits(text, source)]
      .map(({ type, line, masked }) => ({ type, where: source === "title" ? "title" : `body line ${line}`, masked })));
}

/**
 * What stops an issue from being published, masked; empty when nothing does.
 * Secrets are looked for in the raw draft too: sanitize() strips a URL's credentials, and
 * a report that carried some must be rewritten. The denylist judges only what would be
 * published (scanText blanks its values, secrets included, before looking for secrets).
 * A corrupt privacy.yml throws (loadPrivacyList): no list, no publishing.
 */
export function scanIssue({ raw, composed }, { list = loadPrivacyList() } = {}) {
  const hits = [...scanDraft(raw, { ...list, personal: [] }), ...scanDraft(composed, list)];
  return Object.values(Object.groupBy(hits, (h) => `${h.where}:${h.type}`)).map(([first]) => first);
}
