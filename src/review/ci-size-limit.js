/**
 * HU-6256: the project limits the size of a commit when it has the workflow kj harden writes,
 * .github/workflows/kj-shrink-budget.yml, or .github/workflows/shrink-budget.yml (looked at in that order) and that
 * file's text names `pr-size`. kj reads no shell and no other workflow: a project that measures the size elsewhere
 * writes method_gates.commit_size: block. The code limit is LOC_LIMIT when the env of one of the file's jobs gives
 * it as a whole number, else null (the project's own judges).
 */
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const KNOWN = [".github/workflows/kj-shrink-budget.yml", ".github/workflows/shrink-budget.yml"];
const asObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

/** The LOC_LIMIT of the first job whose env gives it as a whole number; else null. */
function jobLimit(doc) {
  const values = Object.values(asObject(doc?.jobs)).map((job) => job?.env?.LOC_LIMIT);
  const whole = values.find((value) => /^\d+$/.test(String(value ?? "")));
  return whole === undefined ? null : Number(whole);
}

/**
 * @param {string} projectDir
 * @param {(note: string) => void} say receives one note for each known workflow that is there but cannot be read or parsed
 * @returns {{file: string, limit: number|null}|null}
 */
export function ciSizeLimit(projectDir, say) {
  for (const file of KNOWN.filter((known) => fs.existsSync(path.join(projectDir, known)))) {
    try {
      const text = fs.readFileSync(path.join(projectDir, file), "utf8");
      const doc = parseYaml(text);
      if (text.includes("pr-size")) return { file, limit: jobLimit(doc) };
    } catch {
      say(`⚠ commit-size: ${file} could not be read or parsed; skipped`);
    }
  }
  return null;
}
