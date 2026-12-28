// HU-5339: the tester's recorded tests (kj test --card) are the coder's contract. Reads it and says which files drifted.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";

export const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
/** A contract path kj can trust: a non-empty relative path that stays inside the project. */
export const insideProject = (path) => typeof path === "string" && path !== "" && !isAbsolute(path) && !normalize(path).startsWith("..");

/**
 * The bytes of `path` at `rev` as git would check them out (`cat-file --filters`: eol and smudge filters applied, as the
 * contract hashes the file on disk), null when git cannot give them (never decoded as text). `./`: the path is read from
 * projectDir, which may sit inside the repository, not from its root.
 */
export const bytesAt = (projectDir, rev, path) => {
  try {
    return execFileSync("git", ["-C", projectDir, "cat-file", "--filters", `${rev}:./${path}`], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};

const isTestName = (name) => [".test.", ".spec.", "_test.", "_spec."].some((part) => name.includes(part)) || (name.startsWith("test_") && name.endsWith(".py"));
const TEST_DIRS = new Set(["test", "tests", "Tests", "spec"]);
// Directories that only ever hold tests, wherever they are: Jest's __tests__, Android's androidTest*, a .NET *.Tests project.
const isTestOnlyDir = (dir) => dir === "__tests__" || dir.startsWith("androidTest") || /\.Tests?$/.test(dir);
const JVM_TEST_SOURCES = /(?:^|\/)src\/test\/(?:java|kotlin|scala|groovy|resources)\//;
const dirsOf = (path) => path.split("/").slice(0, -1);
// Every directory above a path, as a prefix: src/tests/fixtures/x.json gives src, src/tests and src/tests/fixtures.
const prefixesOf = (path) => dirsOf(path).map((_, i, dirs) => dirs.slice(0, i + 1).join("/"));
const testDirsAbove = (path) => prefixesOf(path).filter((prefix) => TEST_DIRS.has(prefix.split("/").at(-1)));

/** HU-5935: every path git lists, tracked or new and not ignored, on disk or not (a dangling symlink is one). */
export function gitListedFiles(projectDir) {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(listed.split("\0"))].filter(Boolean);
}

/** HU-5949: the tracked and the new not-ignored files that are on disk; a tracked file deleted from the tree is not one. */
export function workingTreeFiles(projectDir) {
  return gitListedFiles(projectDir).filter((path) => fs.existsSync(join(projectDir, path)));
}

// The test/, tests/, Tests/ and spec/ directories the tree proves hold tests: a test-named or a contract file lies inside.
const evidenceTestDirs = (files, contract) => {
  const named = files.filter((path) => isTestName(path.split("/").at(-1)));
  const recorded = (contract?.files ?? []).map((file) => file?.path).filter(insideProject);
  return new Set([...named, ...recorded].flatMap(testDirsAbove));
};

const isCreatedTest = (path, evidence) => isTestName(path.split("/").at(-1)) || dirsOf(path).some(isTestOnlyDir)
  || JVM_TEST_SOURCES.test(path) || TEST_DIRS.has(dirsOf(path)[0]) || prefixesOf(path).some((prefix) => evidence.has(prefix));

/** HU-5953: which of the tree's files are test files, by the same rule as the created ones. */
export function testFiles(files, contract) {
  const evidence = evidenceTestDirs(files, contract);
  return files.filter((path) => isCreatedTest(path, evidence));
}

/** HU-5949: the test files the coder created: on disk now, absent from filesBefore. A file that was there is never one, and a
 * test/ inside src/ counts only when the tree proves it holds tests, so kj's own src/test/ stays production code. */
export function createdTestFiles(projectDir, filesBefore, contract) {
  const filesAfter = workingTreeFiles(projectDir);
  const created = filesAfter.filter((path) => !filesBefore.has(path));
  if (created.length === 0) return [];
  const tests = new Set(testFiles(filesAfter, contract));
  return created.filter((path) => tests.has(path));
}

/** The card's contract as kj test wrote it; null when there is none. A contract kj cannot read throws. */
export function readContract(projectDir, cardId) {
  if (!/^[\w-]+$/.test(cardId ?? "")) return null;
  const file = contractFile(projectDir, cardId);
  if (!fs.existsSync(file)) return null;
  const contract = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(contract?.files)) throw new Error(`the test contract of ${cardId} has no files list: run kj test --card ${cardId} again`);
  return contract;
}

/** The contract's paths that are missing, outside the project or no longer hold their recorded hash. */
export function contractDrift(projectDir, contract) {
  const recreated = (contract.retired ?? []).filter((path) => !insideProject(path) || fs.existsSync(join(projectDir, path))).map(String); // HU-6029: a retired test is gone for good
  const changed = contract.files.filter(({ path, sha256 }) => {
    if (!insideProject(path)) return true;
    const file = join(projectDir, path);
    if (!fs.existsSync(file)) return true;
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== sha256;
  }).map((f) => String(f.path));
  return [...recreated, ...changed];
}

const sha256Of = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
// A rename target is a regular file: a tracked link or a submodule under a test directory never is one, so it is never read.
const isRegularFile = (file) => fs.lstatSync(file).isFile();

// HU-6134: whether a contract path holds a regular file at `sha256` whose real path lies inside the real project, so no link
// on the way (the path's own or a directory's above it) takes the read outside. A path kj cannot resolve or read is no match.
const holdsInsideProject = (projectDir, path, sha256) => {
  try {
    const file = join(projectDir, path);
    const real = fs.realpathSync(file);
    return insideProject(relative(fs.realpathSync(projectDir), real)) && isRegularFile(file) && sha256Of(real) === sha256;
  } catch {
    return false;
  }
};

/** HU-6134: the contract's skeleton paths (kj code --skeleton) still holding a regular file at its recorded hash: no code yet.
 * A directory or a symbolic link there, or a file whose real path leaves the project, is a changed entry, never read. */
export function intactSkeleton(projectDir, contract) {
  const skeleton = Array.isArray(contract.skeleton) ? contract.skeleton : [];
  return skeleton.filter(({ path, sha256 }) => insideProject(path) && holdsInsideProject(projectDir, path, sha256)).map((f) => String(f.path));
}

/** The card's contract written over the one kj test recorded. */
export function writeContract(projectDir, cardId, contract) {
  fs.writeFileSync(contractFile(projectDir, cardId), `${JSON.stringify(contract, null, 2)}\n`);
}

// The one target of every drifted entry, none shared; null when any has none or several, or two share one.
const uniqueTargets = (drifted, candidates) => {
  const targets = drifted.map(({ sha256 }) => candidates.filter((c) => c.sha256 === sha256));
  if (targets.some((found) => found.length !== 1)) return null;
  const paths = targets.map(([found]) => found.path);
  return new Set(paths).size === paths.length ? paths : null;
};

/** HU-5985: the contract's drifted files whose recorded bytes now live, whole, in exactly one test file of the tree outside the
 * contract follow it, all or nothing: the contract is rewritten with the new paths, the file at the old path is never touched.
 * Paths in `leaving` (kj test --retry --drop) are out of the search and of the rule. Logs and returns the followed { from, to }. */
export function followContractRenames(projectDir, cardId, { leaving = [], logger }) {
  const contract = readContract(projectDir, cardId);
  if (!contract) return [];
  const staying = contract.files.filter((f) => !leaving.includes(f.path));
  const driftedPaths = new Set(contractDrift(projectDir, { ...contract, files: staying }));
  if (!driftedPaths.size) return [];
  const drifted = staying.filter((f) => driftedPaths.has(String(f.path)));
  const recorded = new Set(contract.files.map((f) => f.path));
  const candidates = testFiles(workingTreeFiles(projectDir), contract)
    .filter((path) => !recorded.has(path) && isRegularFile(join(projectDir, path)))
    .map((path) => ({ path, sha256: sha256Of(join(projectDir, path)) }));
  const targets = uniqueTargets(drifted, candidates);
  if (!targets) return [];
  const moved = new Map(drifted.map((f, i) => [f, targets[i]]));
  const files = contract.files.map((f) => (moved.has(f) ? { ...f, path: moved.get(f) } : f));
  writeContract(projectDir, cardId, { ...contract, files });
  const followed = drifted.map((f, i) => ({ from: String(f.path), to: targets[i] }));
  for (const { from, to } of followed) logger.info(`The tester's contract follows a renamed test: ${from} -> ${to}`);
  return followed;
}

/** HU-6262: the contract's files that are new or differ from HEAD (the bytes on disk against the committed ones). */
export function contractFilesChangedSinceHead(projectDir, contract) {
  return contract.files.map((f) => String(f.path)).filter((path) => {
    if (!insideProject(path)) return false;
    const file = join(projectDir, path);
    if (!fs.existsSync(file)) return false;
    const committed = bytesAt(projectDir, "HEAD", path);
    return committed === null || createHash("sha256").update(committed).digest("hex") !== sha256Of(file);
  });
}

/** HU-6262: the coder's section for a card that already has a commit and whose new tests fail: making them pass is this round's work. */
export function roundSection(cardId, changedFiles) {
  if (!changedFiles.length) return null;
  const listed = changedFiles.map((path) => `- ${path}`).join("\n");
  return `## This round's tests\nCard ${cardId} already has a commit. These test files are new or changed since it and fail now:\n${listed}\nMaking them pass is the work of this round, also when the card's criteria do not name what they ask for.`;
}

/** The coder prompt's section naming the tests it must make pass and never touch. */
export function contractSection(contract) {
  const provider = contract.ranBy ?? contract.tester?.provider ?? "unknown";
  const listed = contract.files.map((f) => `- ${f.path}`).join("\n");
  return `## Tester's tests\nThe tester (${provider}) wrote these tests; they are the contract: make them pass; never edit, move or delete them.\nTests are the tester's: write no new test file; a behaviour they leave uncovered reaches the tester with kj test --card ${contract.card} --retry.\n${listed}`;
}
