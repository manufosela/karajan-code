import { describe, expect, it } from "vitest";
import { addedEntries, bareHeadings, insertEntries, leftUnreleased, publishesVersion } from "../../src/git/changelog-merge.js";

describe("HU-6355 changelog entry helpers", () => {
  it("returns added empty version and section headings with their locations", () => {
    const lines = ["# Changelog", "## [Unreleased]", "### Added", "## [1.0.0]", "### Fixed", "- MARKER_EXISTING"];
    expect(bareHeadings(lines, new Set([1, 2, 4]))).toEqual([
      { version: "unreleased", section: null, after: null, lines: ["## [Unreleased]"] },
      { version: "unreleased", section: "### Added", after: null, lines: ["### Added"] },
      { version: "## [1.0.0]", section: "### Fixed", after: null, lines: ["### Fixed"] },
    ]);
  });

  it("excludes headings containing added entries while retaining a different empty section", () => {
    const lines = ["## [Unreleased]", "### Added", "- MARKER_BRANCH", "### Fixed", "## [1.0.0]", "### Added"];
    expect(bareHeadings(lines, new Set([0, 1, 2, 3, 4, 5]))).toEqual([
      { version: "unreleased", section: "### Fixed", after: null, lines: ["### Fixed"] },
      { version: "## [1.0.0]", section: null, after: null, lines: ["## [1.0.0]"] },
      { version: "## [1.0.0]", section: "### Added", after: null, lines: ["### Added"] },
    ]);
  });

  it("locates added entries under their version and section, retaining continuation lines", () => {
    const lines = ["# Changelog", "## [Unreleased]", "### Fixed", "- MARKER_EXISTING", "- MARKER_BRANCH", "  MARKER_DETAIL", "### Added", "- MARKER_FEATURE"];
    expect(addedEntries(lines, new Set([4, 5, 6, 7]))).toEqual([
      { version: "unreleased", section: "### Fixed", after: "- MARKER_EXISTING", lines: ["- MARKER_BRANCH", "  MARKER_DETAIL"] },
      { version: "unreleased", section: "### Added", after: null, lines: ["- MARKER_FEATURE"] },
    ]);
  });

  it("creates a missing Unreleased section without changing the published version", () => {
    const base = ["# Changelog", "## [Unreleased]", "", "## [1.0.0]", "### Fixed", "- MARKER_RELEASE"];
    const entries = [{ version: "unreleased", section: "### Added", after: null, lines: ["- MARKER_BRANCH"] }];
    const result = insertEntries(base, entries, new Set());
    expect(result.join("\n")).toMatch(/## \[Unreleased\][\s\S]*### Added\n\n- MARKER_BRANCH/);
    expect(result.slice(result.indexOf("## [1.0.0]"))).toEqual(base.slice(base.indexOf("## [1.0.0]")));
  });

  it("keeps an entry in its own section even when the same text exists elsewhere", () => {
    const base = ["## [Unreleased]", "### Fixed", "- MARKER_SHARED", "### Added"];
    const entries = [{ version: "unreleased", section: "### Added", after: null, lines: ["- MARKER_SHARED"] }];
    const result = insertEntries(base, entries, new Set(["- MARKER_SHARED"]));
    expect(result.slice(result.indexOf("### Added") + 1)).toContain("- MARKER_SHARED");
  });

  it("detects an Unreleased entry placed in the wrong section", () => {
    const merged = ["## [Unreleased]", "### Fixed", "- MARKER_BRANCH", "### Added"];
    const entries = [{ version: "unreleased", section: "### Added", after: null, lines: ["- MARKER_BRANCH"] }];
    expect(leftUnreleased(merged, entries)).toBe(true);
  });

  it("recognizes a published version, but not a new Unreleased heading", () => {
    expect(publishesVersion(["## [Unreleased]", "## [1.0.0]"], new Set([1]))).toBe(true);
    expect(publishesVersion(["## [Unreleased]", "## [1.0.0]"], new Set([0]))).toBe(false);
  });
});
