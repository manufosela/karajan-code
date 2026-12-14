/**
 * HU-5559 (ADR 0077): two doctor checks that keep the Sonar secrets out of every kj yml.
 *   - kj-yml-secrets: the global kj.config.yml, `.karajan/kj.config.yml` and `.karajan/kj.config.local.yml` hold
 *     no `sonarqube.token`, `sonarqube.admin_password` or `sonarcloud.token`; it names file and key, never the value.
 *   - kj-config-git: git neither tracks `.karajan/kj.config.yml` nor could stage it (re-included, or ignored by
 *     nothing), each with the command that fixes it; a git query or lstat that fails fails the check, never passes silent.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath } from "../config/loader.js";
import { configSecrets, secretAdvice } from "../config/secrets.js";
import { STRATEGY } from "./types.js";

const PROJECT_CONFIG = ".karajan/kj.config.yml";
// Paths come from git and the disk: quoted, a pasted fix never runs what a path holds.
const ESCAPED_QUOTE = String.raw`'\''`;
const shellQuote = (value) => `'${String(value).replaceAll("'", ESCAPED_QUOTE)}'`;

/** @returns {{label: string, file: string}[]} every kj yml kj reads, labelled as the user knows it */
const kjYmlFiles = (projectDir) => [{ label: "global kj.config.yml", file: getConfigPath() },
  { label: PROJECT_CONFIG, file: getProjectConfigPath(projectDir) }, { label: ".karajan/kj.config.local.yml", file: getLocalConfigPath(projectDir) }];

/** @returns {{keys: string[]} | {error: string} | null} null when the file is absent */
function scanYml(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) { return err.code === "ENOENT" ? null : { error: err.code ?? err.name }; }
  // Never the parser's words: its message and reason can quote the text, maybe a secret.
  try { return { keys: configSecrets(text) }; } catch { return { error: "not valid YAML" }; }
}

function secretsResult(findings) {
  const held = findings.filter((f) => f.keys?.length);
  const unreadable = findings.filter((f) => f.error);
  if (!held.length && !unreadable.length) return { ok: true, severity: "info", detail: "No kj yml holds a Sonar secret or an API key" };
  const detail = [...held.map((f) => `${f.label} (${f.file}) holds ${f.keys.join(", ")}`),
    ...unreadable.map((f) => `${f.label} cannot be checked for secrets (${f.error})`)].join("; ");
  const fix = [...held.flatMap((f) => [`In ${f.label}:`, ...secretAdvice(f.keys)]),
    ...unreadable.map((f) => `Fix ${f.label} so kj can read it, then run kj doctor again`)].join("\n");
  return { ok: false, severity: "fail", detail, fix };
}

const createKjYmlSecretsCheck = (projectDir) => ({ name: "kj-yml-secrets", label: "Secrets in kj yml files", strategy: STRATEGY.MANUAL,
  detect: async () => secretsResult(kjYmlFiles(projectDir).map((f) => ({ ...f, ...scanYml(f.file) }))) });

// LC_ALL=C: git's own words, untranslated, tell "not a git repository" apart from a git that failed.
const runGit = (projectDir, args, input) => spawnSync("git", ["-C", projectDir, ...args], { encoding: "utf8", input, env: { ...process.env, LC_ALL: "C" } });
const gitFailure = (sub, r) => (r.error ? `git ${sub} could not run (${r.error.code})` : `git ${sub} failed (exit ${r.status})`);

const gitErrorProblem = (projectDir, error) => ({ detail: `${error}, so kj cannot tell whether git keeps ${PROJECT_CONFIG} out`,
  fix: `See why with git -C ${shellQuote(projectDir)} status, fix it, then run kj doctor again` });
// Like every fix here, it names the project's directory: pasted anywhere, it untracks this config, never one in the shell's own checkout.
/** @param {string} projectDir @returns {string} the command that untracks the project config, keeping the file on disk */
export const untrackConfigCommand = (projectDir) => `git -C ${shellQuote(projectDir)} rm --cached -- ${PROJECT_CONFIG}`;
const trackedProblem = (projectDir) => ({ detail: `git tracks ${PROJECT_CONFIG}`,
  fix: `Stop tracking it (git rm --cached keeps the file on disk), then run kj doctor again: ${untrackConfigCommand(projectDir)}` });
// Appended, the rule is its file's last match: it wins, editing no other line. git skips a symlink, which >> writes through: rm drops just the link.
function appendFix(rule, target) {
  const append = `printf '\\n%s\\n' ${shellQuote(rule)} >> ${shellQuote(target)}`;
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return `Ignore it, then run kj doctor again: ${append}`;
  return `git skips ${target}, a symlink: replace the link with a file of its own, then run kj doctor again: rm -- ${shellQuote(target)} && ${append}`;
}

/** Only the project's .karajan/.gitignore outranks its .gitignore, which outranks a parent's, info/exclude and the global excludes. */
function ignoreFix(projectDir, top, source) {
  const real = source && fs.realpathSync(projectDir); // source: a negation's file, relative, which git names from the repository root
  const inKarajan = real && [top, real].some((base) => path.resolve(base, source) === path.join(real, ".karajan", ".gitignore"));
  return inKarajan ? appendFix("/kj.config.yml", path.join(projectDir, ".karajan", ".gitignore")) : appendFix(`/${PROJECT_CONFIG}`, path.join(projectDir, ".gitignore"));
}

/** check-ignore -v exits 0 with the last pattern matching the config (a leading ! re-includes it), 1 with none; -z needs --stdin */
function ignoreProblem(projectDir, top, present) {
  const r = runGit(projectDir, ["check-ignore", "-v", "-z", "--no-index", "--stdin"], `${PROJECT_CONFIG}\0`);
  if (r.status === 1 && r.stdout === "") return present && { detail: `nothing ignores ${PROJECT_CONFIG}, so a git add stages it`, fix: ignoreFix(projectDir, top, null) };
  const [source, line, pattern] = r.stdout?.split("\0") ?? [];
  if (r.status !== 0 || !source || !/^\d+$/.test(line) || !pattern) return gitErrorProblem(projectDir, gitFailure("check-ignore", r));
  const relative = !path.isAbsolute(source) && !source.startsWith("~/"); // a global excludes file stays as git names it
  return pattern.startsWith("!") && { detail: `${relative ? path.resolve(top, source) : source} re-includes ${PROJECT_CONFIG} (line ${line}: ${pattern})`,
    fix: ignoreFix(projectDir, top, relative && source) };
}

/** lstat, not existsSync: a dangling symlink is an entry git stages all the same. @returns {{present: boolean} | {error: string}} */
function configEntry(projectDir) {
  try { return { present: Boolean(fs.lstatSync(getProjectConfigPath(projectDir))) }; } catch (err) {
    return ["ENOENT", "ENOTDIR"].includes(err.code) ? { present: false } : { error: `kj cannot stat ${PROJECT_CONFIG} (${err.code ?? err.name})` };
  }
}

/** @returns {{detail: string, fix: string}[]} each way git holds the project config, or could stage it */
function gitProblems(projectDir, top) {
  const ls = runGit(projectDir, ["ls-files", "-z", "--", PROJECT_CONFIG]);
  if (ls.status !== 0) return [gitErrorProblem(projectDir, gitFailure("ls-files", ls))];
  const tracked = ls.stdout !== "";
  const entry = tracked ? { present: true } : configEntry(projectDir);
  if (entry.error) return [gitErrorProblem(projectDir, entry.error)];
  return [ignoreProblem(projectDir, top, entry.present), tracked && trackedProblem(projectDir)].filter(Boolean);
}

function gitHygieneResult(problems) {
  if (!problems.length) return { ok: true, severity: "info", detail: `git neither tracks ${PROJECT_CONFIG} nor can stage it` };
  return { ok: false, severity: "fail", detail: problems.map((p) => p.detail).join("; "), fix: problems.map((p) => p.fix).join("\n") };
}

function detectGitHygiene(projectDir) {
  const top = runGit(projectDir, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 && /not a git repository/i.test(top.stderr ?? "")) return { ok: true, severity: "info", detail: "Not a git repository (skipped)" };
  if (top.status !== 0) return gitHygieneResult([gitErrorProblem(projectDir, gitFailure("rev-parse", top))]);
  return gitHygieneResult(gitProblems(projectDir, top.stdout.replace(/\n$/, "")));
}

const createKjConfigGitCheck = (projectDir) => ({ name: "kj-config-git", label: `${PROJECT_CONFIG} kept out of git`, strategy: STRATEGY.MANUAL,
  detect: async () => detectGitHygiene(projectDir) });

/** @param {{projectDir: string}} opts @returns {import("./types.js").Check[]} */
export function getKjConfigHygieneChecks({ projectDir }) { return [createKjYmlSecretsCheck, createKjConfigGitCheck].map((create) => create(path.resolve(projectDir))); }
