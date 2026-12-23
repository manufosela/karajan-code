import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every next 15 release pins postcss 8.4.31, which has known high vulnerabilities.
 * pnpm-workspace.yaml overrides it, and the image only gets the patched one if its
 * deps stage installs with that file in place. These cases go with the override,
 * once next no longer pins a vulnerable postcss.
 */
const PATCHED_POSTCSS = "8.5.23";

// This spec lives in src/test; the files it checks sit at the frontend root.
const frontendFile = (name: string): string => {
  const specDir = path.dirname(expect.getState().testPath as string);
  return readFileSync(path.join(specDir, "..", "..", name), "utf8");
};

const isPatched = (version: string): boolean => {
  const parts = version.split(".").map(Number);
  const floor = PATCHED_POSTCSS.split(".").map(Number);
  const first = parts.findIndex((part, index) => part !== floor[index]);
  return first < 0 || parts[first] > floor[first];
};

/** The instructions of one build stage, from its FROM line to the next one. */
const buildStage = (dockerfile: string, name: string): string[] => {
  const lines = dockerfile.split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) => line.startsWith("FROM ") && line.endsWith(` AS ${name}`));
  const end = lines.findIndex((line, index) => index > start && line.startsWith("FROM "));
  return start < 0 ? [] : lines.slice(start + 1, end < 0 ? undefined : end);
};

describe("the postcss under next", () => {
  it("is forced to the patched release by the workspace override", () => {
    const override = /^\s*"?next>postcss"?\s*:\s*"?[\^~>=]*(\d+\.\d+\.\d+)"?\s*$/m;
    const version = override.exec(frontendFile("pnpm-workspace.yaml"))?.[1];

    expect(version && isPatched(version)).toBe(true);
  });

  it("is locked at the patched release or newer, with no older copy left", () => {
    const entries = frontendFile("pnpm-lock.yaml").matchAll(/^ {2}postcss@(\d+\.\d+\.\d+):/gm);
    const locked = [...entries].map((entry) => entry[1]);

    expect(locked.length).toBeGreaterThan(0);
    expect(locked.filter((version) => !isPatched(version))).toEqual([]);
  });

  it("reaches the image, whose deps stage installs with the override in place", () => {
    const deps = buildStage(frontendFile("Dockerfile"), "deps");
    const copy = deps.findIndex((line) => /^COPY\s.*\bpnpm-workspace\.yaml\b/.test(line));
    const install = deps.findIndex((line) => /^RUN\s+pnpm install\b/.test(line));

    expect(copy).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(copy);
  });
});
