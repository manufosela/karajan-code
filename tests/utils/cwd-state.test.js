import { afterEach, describe, expect, it, vi } from "vitest";
import { DELETED_CWD_REASON, currentDirOrNull, cwdExists, isDeletedCwdError, rethrowIfDeletedCwd } from "../../src/utils/cwd-state.js";

const enoent = (msg, syscall) => Object.assign(new Error(msg), { code: "ENOENT", syscall });
const uvCwdErr = enoent("ENOENT: no such file or directory, uv_cwd");
const fileErr = enoent("ENOENT: no such file or directory, open '/x/spec.md'", "open");
const spawnErr = enoent("spawn git ENOENT", "spawn git");
const failCwd = () => vi.spyOn(process, "cwd").mockImplementation(() => { throw uvCwdErr; });

describe("cwd-state (HU-6157)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("exposes a plain-words reason without uv_cwd", () => {
    expect(DELETED_CWD_REASON).toMatch(/no longer exists/i);
    expect(DELETED_CWD_REASON).toMatch(/\bcd\b/i);
  });

  it("isDeletedCwdError matches only uv_cwd errors", () => {
    expect(isDeletedCwdError(uvCwdErr)).toBe(true);
    expect(isDeletedCwdError(enoent("ENOENT", "uv_cwd"))).toBe(true);
    expect(isDeletedCwdError(fileErr)).toBe(false);
    expect(isDeletedCwdError(spawnErr)).toBe(false);
    expect(isDeletedCwdError(new Error("boom"))).toBe(false);
    expect(isDeletedCwdError(null)).toBe(false);
  });

  it("rethrowIfDeletedCwd rethrows uv_cwd only when cwd is gone", () => {
    expect(() => rethrowIfDeletedCwd(uvCwdErr)).not.toThrow();
    expect(() => rethrowIfDeletedCwd(fileErr)).not.toThrow();
    failCwd();
    expect(() => rethrowIfDeletedCwd(uvCwdErr)).toThrow(uvCwdErr);
    expect(() => rethrowIfDeletedCwd(fileErr)).not.toThrow();
    expect(() => rethrowIfDeletedCwd(new Error("boom"))).not.toThrow();
  });

  it("cwdExists and currentDirOrNull reflect whether process.cwd succeeds", () => {
    expect(cwdExists()).toBe(true);
    expect(currentDirOrNull()).toBe(process.cwd());
    failCwd();
    expect(cwdExists()).toBe(false);
    expect(currentDirOrNull()).toBeNull();
  });
});
