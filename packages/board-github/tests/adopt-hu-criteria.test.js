// HU-5906: the --ac criteria of kj hu adopt go into the issue's own Acceptance criteria section, the
// one the board reads (only the first), never into a second heading that would leave them unread.
import { describe, it, expect } from "vitest";
import { adoptHu } from "../src/github-board.js";

const REPO = "acme/app";
const LABELS = ["kj:hu", ...["pending", "running", "done", "failed", "skipped"].map((s) => `kj:${s}`), ...["trivial", "standard", "deep"].map((t) => `kj:tier:${t}`)].map((name) => ({ name }));

// Reads after an edit reflect the body and labels GitHub accepted.
function fakeGh(body) {
  let edited = null;
  let addedLabels = [];
  const run = async (_cmd, args) => {
    const key = args.slice(0, 2).join(" ");
    if (key.startsWith(`api repos/${REPO}/issues/`)) return { exitCode: 0, stdout: JSON.stringify({ number: 187, state: "open", title: "Headings", assignees: [], body: edited ?? body, labels: [{ name: "bug" }, ...addedLabels.map((name) => ({ name }))] }) };
    if (key === "label list") return { exitCode: 0, stdout: JSON.stringify(LABELS) };
    if (key === "issue edit") {
      edited = args[args.indexOf("--body") + 1];
      addedLabels = args.flatMap((arg, i) => arg === "--add-label" ? [args[i + 1]] : []);
      return { exitCode: 0, stdout: "" };
    }
    if (key === "issue list") {
      const rows = edited === null ? [] : [{ number: 187, title: "Headings", state: "OPEN", labels: [{ name: "kj:hu" }, { name: "kj:pending" }], assignees: [], body: edited }];
      return { exitCode: 0, stdout: JSON.stringify(rows) };
    }
    return { exitCode: 0, stdout: "" };
  };
  return { run, edited: () => edited };
}

describe("adoptHu with --ac criteria (HU-5906)", () => {
  it("fills the issue's empty Acceptance criteria section instead of adding a second one", async () => {
    const gh = fakeGh("Fix the headings.\n\n## Acceptance criteria\n\n## Notes\n- not a criterion");
    const card = await adoptHu({ repo: REPO, number: 187, acceptanceCriteria: ["Given A, then B", "Given C, then D"], run: gh.run });
    expect(card.acceptance_criteria).toEqual(["Given A, then B", "Given C, then D"]);
    expect(gh.edited()).toBe("Fix the headings.\n\n## Acceptance criteria\n- Given A, then B\n- Given C, then D\n\n## Notes\n- not a criterion\n\n<!-- kj:hu -->");
  });

  it("adds the criteria after the ones the issue's section already has", async () => {
    const gh = fakeGh("Fix the headings.\n\n## Acceptance criteria\n\n- Given the docs, then they match\n\nSee docs.");
    const card = await adoptHu({ repo: REPO, number: 187, acceptanceCriteria: ["Given A, then B"], run: gh.run });
    expect(card.acceptance_criteria).toEqual(["Given the docs, then they match", "Given A, then B"]);
    expect(gh.edited()).toBe("Fix the headings.\n\n## Acceptance criteria\n\n- Given the docs, then they match\n- Given A, then B\n\nSee docs.\n\n<!-- kj:hu -->");
  });

  it("adds the section at the end of the body when the issue has none", async () => {
    const gh = fakeGh("Fix the headings.\n\nSee docs.\n");
    const card = await adoptHu({ repo: REPO, number: 187, acceptanceCriteria: ["Given A, then B"], run: gh.run });
    expect(card.acceptance_criteria).toEqual(["Given A, then B"]);
    expect(gh.edited()).toBe("Fix the headings.\n\nSee docs.\n\n## Acceptance criteria\n- Given A, then B\n\n<!-- kj:hu -->");
  });
});
