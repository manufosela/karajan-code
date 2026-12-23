// HU-6018: an accepted adoption may precede the label-filtered listing.
import { describe, expect, it } from "vitest";
import { adoptHu, listHus } from "../src/github-board.js";

const REPO = "acme/app";
const NUMBER = 187;
const MARKER_TITLE = "Repair headings";
const MARKER_REF = "TRACKER-42";
const MARKER_CRITERION = "Headings match the documentation";
const MARKER_READ_ERROR = "Unable to read the adopted issue";
const labels = (names) => names.map((name) => ({ name }));
const availableLabels = labels(["kj:hu", ...["pending", "running", "done", "failed", "skipped"].map((s) => `kj:${s}`), ...["trivial", "standard", "deep"].map((t) => `kj:tier:${t}`)]);

function fakeGh({ missingLabel = false, readFails = false } = {}) {
  let edited = false;
  let listingVisible = false;
  const issue = {
    number: NUMBER, title: MARKER_TITLE, state: "open",
    body: `## Acceptance criteria\n- ${MARKER_CRITERION}\n\nRef: ${MARKER_REF}\n\nTier: deep - Requires careful review`,
    labels: labels(["bug", "kj:tier:deep"]), assignees: [{ login: "reviewer" }],
  };
  const run = async (_cmd, args) => {
    const key = args.slice(0, 2).join(" ");
    if (key === "label list") return { exitCode: 0, stdout: JSON.stringify(availableLabels) };
    if (key === "issue edit") {
      edited = true;
      issue.body = args[args.indexOf("--body") + 1];
      issue.labels.push(...labels(missingLabel ? ["kj:pending"] : ["kj:hu", "kj:pending"]));
      return { exitCode: 0, stdout: "" };
    }
    if (key === "issue list") {
      const rows = listingVisible ? [{ ...issue, state: issue.state.toUpperCase() }] : [];
      return { exitCode: 0, stdout: rows.length ? JSON.stringify(rows) : "" };
    }
    if (key === `api repos/${REPO}/issues/${NUMBER}` || (key === "issue view" && args[2] === String(NUMBER))) {
      if (edited && readFails) return { exitCode: 1, stdout: "", stderr: MARKER_READ_ERROR };
      const result = key === "issue view" ? { ...issue, state: issue.state.toUpperCase() } : issue;
      return { exitCode: 0, stdout: JSON.stringify(result) };
    }
    throw new Error(`Unexpected gh call: ${args.join(" ")}`);
  };
  return { run, showInList: () => { listingVisible = true; } };
}

describe("adoptHu when the label-filtered listing lags (HU-6018)", () => {
  it("returns the same card the board lists once the issue becomes visible", async () => {
    const gh = fakeGh();
    const card = await adoptHu({ repo: REPO, number: NUMBER, run: gh.run });
    gh.showInList();
    const [listed] = await listHus({ repo: REPO, run: gh.run });
    expect(card).toEqual(listed);
    expect(card).toMatchObject({
      short_id: `HU-${NUMBER}`, number: NUMBER, title: MARKER_TITLE, status: "pending",
      ref: MARKER_REF, tier: { level: "deep", reason: "Requires careful review" },
      acceptance_criteria: [MARKER_CRITERION], claimed_by: "reviewer",
    });
  });

  it("still tells the user to check labels when the direct read lacks kj:hu", async () => {
    const gh = fakeGh({ missingLabel: true });
    await expect(adoptHu({ repo: REPO, number: NUMBER, run: gh.run })).rejects.toThrow(/check.*labels/i);
  });

  it("propagates a failure to read the adopted issue", async () => {
    const gh = fakeGh({ readFails: true });
    await expect(adoptHu({ repo: REPO, number: NUMBER, run: gh.run })).rejects.toThrow(MARKER_READ_ERROR);
  });
});
