// HU-6195: ensure no versioned package.json declares a vitest range accepting < 4.1.11.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const FLOOR = [4, 1, 11];

function compareTuple(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function isWildcard(part) {
  return part === undefined || part === "x" || part === "X" || part === "*";
}

function parseNum(part) {
  return /^(0|[1-9]\d*)$/.test(part) ? Number(part) : null;
}

function parsePartial(token) {
  const plusIdx = token.indexOf("+");
  const withoutBuild = plusIdx === -1 ? token : token.slice(0, plusIdx);
  if (plusIdx !== -1 && !/^[0-9A-Za-z.-]+$/.test(token.slice(plusIdx + 1))) return null;

  const dashIdx = withoutBuild.indexOf("-");
  const core = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
  const prerelease = dashIdx !== -1;
  if (prerelease && !/^[0-9A-Za-z.-]+$/.test(withoutBuild.slice(dashIdx + 1))) return null;

  const parts = core.split(".");
  if (parts.length > 3) return null;

  const [rawMajor, rawMinor, rawPatch] = parts;
  if (isWildcard(rawMajor)) return null;
  const major = parseNum(rawMajor);
  if (major === null) return null;

  const minor = isWildcard(rawMinor) ? null : parseNum(rawMinor);
  if (!isWildcard(rawMinor) && minor === null) return null;

  const patch = isWildcard(rawPatch) ? null : parseNum(rawPatch);
  if (!isWildcard(rawPatch) && (minor === null || patch === null)) return null;

  if (prerelease && (minor === null || patch === null)) return null;
  return { major, minor, patch, prerelease };
}

function meetsLowerBound(op, p) {
  if (op === ">") {
    if (p.minor === null) return compareTuple([p.major + 1, 0, 0], FLOOR) >= 0;
    if (p.patch === null) return compareTuple([p.major, p.minor + 1, 0], FLOOR) >= 0;
    if (!p.prerelease) return compareTuple([p.major, p.minor, p.patch + 1], FLOOR) >= 0;
    const cmp = compareTuple([p.major, p.minor, p.patch], FLOOR);
    return cmp > 0;
  }
  const cmp = compareTuple([p.major, p.minor ?? 0, p.patch ?? 0], FLOOR);
  return p.prerelease ? cmp > 0 : cmp >= 0;
}

function respectsUpperBound(op, p) {
  if (op === "<") {
    return compareTuple([p.major, p.minor ?? 0, p.patch ?? 0], FLOOR) > 0;
  }
  if (p.minor === null) return compareTuple([p.major + 1, 0, 0], FLOOR) > 0;
  if (p.patch === null) return compareTuple([p.major, p.minor + 1, 0], FLOOR) > 0;
  const cmp = compareTuple([p.major, p.minor, p.patch], FLOOR);
  return p.prerelease ? cmp > 0 : cmp >= 0;
}

function branchMeetsFloor(branch) {
  const trimmed = branch.trim();
  if (!trimmed) return false;

  const hyphenMatch = /^([^\s<>=^~]+)\s+-\s+([^\s<>=^~]+)$/.exec(trimmed);
  if (hyphenMatch) {
    const low = parsePartial(hyphenMatch[1]);
    const high = parsePartial(hyphenMatch[2]);
    return Boolean(low && high && meetsLowerBound(">=", low) && respectsUpperBound("<=", high));
  }

  const tokens = trimmed.replaceAll(/([<>]=?|[=^~])\s+/g, "$1").split(/\s+/);
  let hasLowerBoundAtFloor = false;

  for (const token of tokens) {
    const match = /^(<=|<|>=|>|\^|~|=)?(.+)$/.exec(token);
    if (!match) return false;
    const op = match[1] ?? "=";
    const ver = parsePartial(match[2]);
    if (!ver) return false;

    if (op === "<" || op === "<=") {
      if (!respectsUpperBound(op, ver)) return false;
    } else if (meetsLowerBound(op, ver)) {
      hasLowerBoundAtFloor = true;
    }
  }

  return hasLowerBoundAtFloor;
}

function meetsVitestFloor(range) {
  if (typeof range !== "string" || !range.trim()) return false;
  const branches = range.split("||");
  return branches.length > 0 && branches.every(branchMeetsFloor);
}

function findTrackedManifests(rootDir) {
  const raw = execFileSync("git", ["-C", rootDir, "ls-files", "-z"], { encoding: "utf8" });
  return raw
    .split("\0")
    .filter(Boolean)
    .filter((relPath) => {
      const segments = relPath.split("/");
      if (segments.includes("node_modules")) return false;
      return relPath === "package.json" || relPath.endsWith("/package.json");
    });
}

function findVitestFloorOffenders(rootDir, manifestPaths) {
  const offenders = [];
  for (const relPath of manifestPaths) {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, relPath), "utf8"));
    for (const section of DEP_SECTIONS) {
      const range = pkg[section]?.vitest;
      if (range !== undefined && !meetsVitestFloor(range)) {
        offenders.push(`${relPath} (${section}): ${JSON.stringify(range)}`);
      }
    }
  }
  return offenders;
}

describe("deps/vitest-floor (HU-6195)", () => {
  it("refuses vitest ranges below 4.1.11 across all versioned package.json files and keeps story-contract peer optional", () => {
    for (const badRange of [
      "^4.0.0",
      "4",
      "4.x",
      "^4",
      ">=4",
      ">=4.x",
      "*",
      "",
      "latest",
      "4.0 - 4.5",
      "<5",
      "^4.1.0",
      ">=4.1.0",
      "~4.1.0",
      "~4.1.10",
      ">=4.1",
      "^4.1",
      "~4.1",
      "4.1.x",
      "4.1",
      ">4.0",
      "4.1 - 4.5",
      "^4.1.10",
    ]) {
      expect(meetsVitestFloor(badRange), `expected ${badRange} to be refused`).toBe(false);
    }
    for (const goodRange of [
      "^4.1.11",
      ">=4.1.11",
      "~4.1.11",
      "~4.1.12",
      "^4.1.12",
      ">4.1.10",
      "^4.2",
      ">4.1",
      "5",
      ">4",
      "4.2 - 4.5",
    ]) {
      expect(meetsVitestFloor(goodRange), `expected ${goodRange} to be accepted`).toBe(true);
    }

    const manifests = findTrackedManifests(REPO_ROOT);
    expect(manifests.length).toBeGreaterThan(0);

    const offenders = findVitestFloorOffenders(REPO_ROOT, manifests);
    expect(
      offenders,
      `Found vitest ranges accepting versions below 4.1.11:\n${offenders.join("\n")}`,
    ).toEqual([]);

    const storyContractPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "packages/story-contract/package.json"), "utf8"),
    );
    expect(storyContractPkg.peerDependenciesMeta?.vitest?.optional).toBe(true);
  });
});
