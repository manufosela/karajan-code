// HU-6158: a copy of the tester's recorded tests, each file's content under its sha256, so a retry can show the tester what changed since kj recorded them.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { join } from "node:path";

const copyRel = (cardId, sha256 = "") => join(".karajan", "harness", "test-contract", cardId, sha256);
const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");
const keep = (projectDir, cardId, path) => { // the file's content, under the sha256 the contract records for it
  const bytes = fs.readFileSync(join(projectDir, path));
  fs.writeFileSync(join(projectDir, copyRel(cardId, sha256Of(bytes))), bytes);
};

/** HU-6158: the copy holds the content of each of the contract's files, and only those: a new record replaces it whole. */
export function writeContractCopy({ projectDir, cardId, paths }) {
  const dir = join(projectDir, copyRel(cardId));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const path of paths) keep(projectDir, cardId, path);
}

/** HU-6158: a contract rewritten from a merged base keeps the content it now records; an older kj's contract has no copy to add to. */
export function followCopy({ projectDir, cardId, merged = [] }) {
  if (!fs.existsSync(join(projectDir, copyRel(cardId)))) return;
  for (const path of merged) keep(projectDir, cardId, path);
}

// The content kj recorded under sha256, trusted only while it still hashes to it; null when it kept none.
function recordedBytes(projectDir, cardId, sha256) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null; // a hash names the file, never a path
  const file = join(projectDir, copyRel(cardId, sha256));
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return bytes && sha256Of(bytes) === sha256 ? bytes : null;
}

const fenceFor = (text) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
const fenced = (text, lang = "") => { const fence = fenceFor(text); return `${fence}${lang}\n${text.trimEnd()}\n${fence}`; };

function unifiedDiff(projectDir, from, to) { // git's own diff of two files, whether the repo tracks them or not
  const r = spawnSync("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "--", from, to], { cwd: projectDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 1 ? r.stdout : null; // 1: they differ; any other status tells nothing
}

function driftOf(projectDir, cardId, { path, sha256 }) {
  const recorded = recordedBytes(projectDir, cardId, sha256);
  if (!recorded) return `- ${path}: kj kept no copy of it as recorded (a contract from an older kj), so what changed since is unknown: read it as it is against the card's criteria.`;
  if (!fs.existsSync(join(projectDir, path))) return `- ${path} is gone from disk. As kj recorded it:\n${fenced(recorded.toString("utf8"))}`;
  const diff = unifiedDiff(projectDir, copyRel(cardId, sha256), path);
  return diff ? `- ${path}, from as kj recorded it to as it is now:\n${fenced(diff, "diff")}` : `- ${path}: kj cannot show what changed, read it against the card's criteria.`;
}

/** HU-6158: the tester's section on the contract files another hand changed since kj recorded them, with what changed. */
export function driftSection(projectDir, cardId, files) {
  const intro = "## Tests changed since kj recorded them\nAnother hand changed these tests of your contract after kj test recorded them. Keep a change only when the card's acceptance criteria ask for it; else put the file back as kj recorded it. Either way kj checks again that they fail without the card's code before recording them.";
  return [intro, ...files.map((f) => driftOf(projectDir, cardId, f))].join("\n\n");
}
