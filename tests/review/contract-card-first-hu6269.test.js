import { beforeEach, describe, expect, it, vi } from "vitest";
import { isUnsealedContract } from "../../src/environment/contract-commit.js";
import { GATE_MARKER, KJ_CONTRACT, contractCardFirstExemption } from "../../src/review/contract-card-first.js";
import { runCommand } from "../../src/utils/process.js";
import { sealedFilesOf } from "../../src/policy/engine.js";
import { diffHash, loadVerdict } from "../../src/review/verdict-store.js";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/policy/engine.js", () => ({ sealedFilesOf: vi.fn(() => []) }));
vi.mock("../../src/review/verdict-store.js", () => ({ diffHash: vi.fn((diff) => diff), loadVerdict: vi.fn() }));

const projectDir = "/project";
const stage = (files, markerInHead = false) => {
  runCommand.mockImplementation(async (_command, args) => args[0] === "diff"
    ? { exitCode: 0, stdout: files.join("\n") }
    : { exitCode: markerInHead ? 0 : 1, stdout: "" });
};

beforeEach(() => {
  vi.clearAllMocks();
  sealedFilesOf.mockReturnValue([]);
  loadVerdict.mockResolvedValue(null);
});

describe("HU-6269 contract boundaries", () => {
  it("identifies contract files while excluding the person's files and files awaiting the seal", () => {
    expect(isUnsealedContract(".karajan/review-gate")).toBe(true);
    expect(isUnsealedContract("CLAUDE.md")).toBe(true);
    expect(isUnsealedContract("src/app.js")).toBe(false);
    expect(isUnsealedContract(".karajan/hooks/pre-commit")).toBe(false);
    expect(isUnsealedContract(".github/workflows/kj-policy.yml")).toBe(false);
    expect(isUnsealedContract("AGENTS.md", ["AGENTS.md"])).toBe(false);
  });

  it("names the gate marker and the verdict tag", () => {
    expect(GATE_MARKER).toBe(".karajan/review-gate");
    expect(KJ_CONTRACT).toBe("kj-contract");
  });

  it("exempts a contract-only staged diff when the marker is absent from HEAD", async () => {
    stage([GATE_MARKER, "CLAUDE.md"]);
    expect(await contractCardFirstExemption({ projectDir })).toMatchObject({ ok: true, mode: "exempt", contractCommit: false });
    expect(runCommand).toHaveBeenCalledWith("git", ["cat-file", "-e", `HEAD:${GATE_MARKER}`]);
  });

  it("does not exempt a mixed diff or an empty diff before the marker", async () => {
    stage(["CLAUDE.md", "src/app.js"]);
    expect(await contractCardFirstExemption({ projectDir })).toBeNull();
    stage([]);
    expect(await contractCardFirstExemption({ projectDir })).toBeNull();
  });

  it("does not exempt an ordinary contract-only review after the marker", async () => {
    stage(["CLAUDE.md"], true);
    expect(await contractCardFirstExemption({ projectDir })).toBeNull();
  });

  it("exempts kj's own contract review with history but not a mixed or sealed diff", async () => {
    stage(["CLAUDE.md"], true);
    expect(await contractCardFirstExemption({ projectDir, flags: { contractCommit: true } })).toMatchObject({ ok: true, mode: "exempt", contractCommit: true });
    stage(["CLAUDE.md", "src/app.js"], true);
    expect(await contractCardFirstExemption({ projectDir, flags: { contractCommit: true } })).toBeNull();
    stage(["CLAUDE.md", ".karajan/hooks/pre-commit"], true);
    expect(await contractCardFirstExemption({ projectDir, flags: { contractCommit: true } })).toBeNull();
  });

  it("honors files declared sealed by the project", async () => {
    stage(["AGENTS.md"]);
    sealedFilesOf.mockReturnValue(["AGENTS.md"]);
    expect(await contractCardFirstExemption({ projectDir })).toBeNull();
    expect(sealedFilesOf).toHaveBeenCalledWith(projectDir);
  });

  it("only exempts a check with an approved kj contract verdict for the exact diff", async () => {
    stage(["CLAUDE.md"], true);
    loadVerdict.mockResolvedValue({ verdict: "approved", cardFirst: KJ_CONTRACT });
    expect(await contractCardFirstExemption({ projectDir, flags: { check: true }, diff: "MARKER_DIFF_HU6269" })).toMatchObject({ ok: true, mode: "exempt" });
    expect(diffHash).toHaveBeenCalledWith("MARKER_DIFF_HU6269");
    expect(loadVerdict).toHaveBeenCalledWith(projectDir, "MARKER_DIFF_HU6269");
    loadVerdict.mockResolvedValue({ verdict: "rejected", cardFirst: KJ_CONTRACT });
    expect(await contractCardFirstExemption({ projectDir, flags: { check: true }, diff: "MARKER_DIFF_HU6269" })).toBeNull();
    loadVerdict.mockResolvedValue({ verdict: "approved" });
    expect(await contractCardFirstExemption({ projectDir, flags: { check: true }, diff: "MARKER_DIFF_HU6269" })).toBeNull();
  });

  it("does not exempt range reviews", async () => {
    stage(["CLAUDE.md"]);
    expect(await contractCardFirstExemption({ projectDir, flags: { range: "HEAD~1..HEAD" } })).toBeNull();
  });
});
