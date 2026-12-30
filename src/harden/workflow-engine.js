/**
 * workflow-engine — seeds CI quality workflows for `kj harden` (KJC-TSK-0557).
 *
 * Seed-if-absent into `.github/workflows/`: a workflow the user already wrote
 * (no kj:managed marker) is left untouched and reported "skipped". kj-managed
 * workflows refresh in place. Markers ride in YAML `#` comments.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";
import { upsertManagedBlock } from "../utils/managed-markers.js";
import { pinForMinimum, publishedPin } from "./published-pin.js";
import { isNewerVersion } from "../utils/update-check.js";
import { phpInputs, pythonInputs, qualityInputs } from "./quality-inputs.js";
import { gradleInputs } from "./gradle-commands.js";
import { swiftInputs } from "./swift-commands.js";
import { ownTestWorkflow } from "./test-on-push.js";
import { workflowChecks } from "./branch-protection.js";
import { AUTOMATIC_REVIEW_FORMATS, KJ_MIN_VERSION, KJ_MIN_VERSION_AUTOMATIC_REVIEW, extraWorkflowsFor, multiRootQualityWorkflow, mutationWorkflowFor, qualityWorkflowFor, policyWorkflowFor, stewardWorkflowFor, verdictsWorkflowFor, secretsWorkflowFor, onBaseBranch, WORKFLOWS } from "./workflow-templates.js";

// KJC-BUG-0424: on the PR that brings this change GitHub runs neither YAML (the base's
// listens to pull_request, the new one to pull_request_target), so policy-check never reports.
export const POLICY_TRIGGER_MOVE_NOTE =
  "kj-policy.yml moves from pull_request to pull_request_target (judged from the base branch). " +
  "The PR that brings this change gets no policy-check run: if policy-check is a required check, " +
  "merge that one PR as an admin after the other checks pass; from then on the base runs the judge.";

// La versión del kj que corre harden — es la que se pinea en el fallback
// npx del workflow de policy (jamás @latest en CI). Lectura LAZY: en el
// bundle SEA no hay package.json junto al módulo y una lectura eager a
// nivel de módulo tumbaba el binario entero al cargar (ENOENT /package.json).
let _ownPkg;
function ownPkg() {
  if (_ownPkg === undefined) {
    try {
      _ownPkg = JSON.parse(
        readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf8"),
      );
    } catch {
      _ownPkg = null;
    }
  }
  return _ownPkg;
}

const BLOCK_VERSION = 1;
const WORKFLOWS_DIR = join(".github", "workflows");

/** A package.json that ships code (not private, has bin or main) ⇒ publishable. */
export function isPublishableNpm(projectDir) {
  const pkgPath = join(projectDir, "package.json");
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return pkg.private !== true && Boolean(pkg.bin || pkg.main);
  } catch {
    return false;
  }
}

/** The package managers kj knows, each with its lockfiles; in a project with those of several, the first one here wins. */
export const LOCKFILES = {
  pnpm: ["pnpm-lock.yaml"],
  bun: ["bun.lock", "bun.lockb"],
  yarn: ["yarn.lock"],
  npm: ["package-lock.json", "npm-shrinkwrap.json"],
};

export const hasLockfile = (projectDir, pm) => LOCKFILES[pm].some((name) => existsSync(join(projectDir, name)));

/**
 * The project's package manager (KJC-BUG-0131: npm ci kills pnpm/yarn CI).
 * KJC-BUG-0450 (#2789): the same answer for hooks and workflows; the
 * packageManager field of package.json first, then the lockfile.
 * HU-5983: null when the project declares none.
 */
export function declaredPackageManager(projectDir) {
  try {
    const declared = String(JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8")).packageManager || "").split("@")[0];
    if (Object.hasOwn(LOCKFILES, declared)) return declared;
  } catch { /* no or unreadable package.json: the lockfile decides */ }
  return Object.keys(LOCKFILES).find((pm) => hasLockfile(projectDir, pm)) ?? null;
}

export const detectPackageManager = (projectDir) => declaredPackageManager(projectDir) ?? "npm";

// KJC-BUG-0137: the JS quality workflow only carries a lint step when the
// project HAS a lint script — and then it enforces (no --if-present).
function hasLintScript(projectDir) {
  try {
    return Boolean(JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8")).scripts?.lint);
  } catch {
    return false;
  }
}

const policyDeclared = (projectDir) => existsSync(join(projectDir, ".karajan", "policy.yml"));

// STW-E (KJC-TSK-0793): the scheduled sweep is OPT-IN — the project says
// steward.action: true in its config; nothing is imposed by default.
function stewardActionOn(projectDir) {
  try {
    return parseYaml(readFileSync(join(projectDir, ".karajan", "kj.config.yml"), "utf8"))?.steward?.action === true;
  } catch {
    return false; // no config — no action
  }
}

// HU-4789: review.automatic in the config declares the repo's automatic AI review; null = none.
function automaticReviewOf(projectDir) {
  let value;
  try {
    value = parseYaml(readFileSync(join(projectDir, ".karajan", "kj.config.yml"), "utf8"))?.review?.automatic;
  } catch {
    return null; // no config: none declared
  }
  if (value === undefined || value === null) return null;
  if (!AUTOMATIC_REVIEW_FORMATS.includes(value)) {
    throw new Error(`kj harden: review.automatic is ${JSON.stringify(value)} in .karajan/kj.config.yml; known formats: ${AUTOMATIC_REVIEW_FORMATS.join(", ")}`);
  }
  return value;
}

/** KJC-BUG-0420: the published kj versions the workflows that install kj pin from; null without a package.json. */
export async function resolveKjPin({ fetchFn } = {}) {
  const own = ownPkg();
  if (!own) return null;
  return publishedPin({ name: own.name, version: own.version, fetchFn });
}

/** The Quality workflow of one stack root, or null when its language has no template. */
function rootQuality(projectDir, { dir: root = ".", language = null }) {
  // KJC-BUG-0309: the Quality workflow reads the package manager and the lint
  // script where the language root is, and runs its steps there.
  const appDir = join(projectDir, root);
  // KJC-BUG-0529: Node version and test script come from the repo, not fixed.
  const isJs = language === "javascript" || language === "typescript";
  // KJC-BUG-0529 (#3661, part 2): the PHP version comes from composer.json the same way.
  let inputs = null;
  if (isJs) inputs = qualityInputs({ projectDir, appDir, root });
  else if (language === "php") inputs = phpInputs({ appDir });
  else if (language === "python") inputs = pythonInputs({ appDir, root }); // HU-4827
  else if (language === "gradle") inputs = gradleInputs({ appDir }); // HU-4037
  else if (language === "swift") inputs = swiftInputs({ appDir }); // HU-4067
  const wf = qualityWorkflowFor(language, detectPackageManager(appDir), hasLintScript(appDir), root, inputs?.options);
  return wf ? { root, wf, note: inputs?.note, info: inputs?.info } : null;
}

/** HU-4049: one job per stack root with a template; a single one is the workflow it always was. */
function qualityFor(projectDir, roots) {
  const perRoot = roots.map((r) => rootQuality(projectDir, r)).filter(Boolean);
  const note = perRoot.map((q) => q.note).filter(Boolean).join(" ");
  const info = [...new Set(perRoot.map((q) => q.info).filter(Boolean))].join(" "); // HU-6336: said once, not per root
  return { quality: perRoot.length > 1 ? multiRootQualityWorkflow(perRoot) : (perRoot[0]?.wf ?? null), note, info };
}

/** HU-4278: a workflow that installs kj, kept untouched. Unreadable registry: harden's own warning says why. */
function leftAsIs(label, file, published, min) {
  if (published === null) return { file: label, action: "left" };
  const name = ownPkg()?.name ?? "karajan-code";
  return { file: label, action: "left", note: `${file} needs ${name} >= ${min}, which is not on npm yet; it is left as it is until that version is published` };
}

/**
 * KJC-BUG-0611: the kj-quality.yml body this run would install, written or not; null when kj
 * installs none, or the repo keeps a kj-quality.yml of its own (kj leaves that one as it is).
 */
export function plannedQualityBody(projectDir, roots) {
  const target = join(projectDir, WORKFLOWS_DIR, "kj-quality.yml");
  if (existsSync(target) && !readFileSync(target, "utf8").includes("kj:managed:wf-quality")) return null;
  if (ownTestWorkflow(projectDir)) return null;
  return qualityFor(projectDir, roots).quality?.body ?? null;
}

/** HU-4621 (ADR 0065): the repo's own CI runs its tests; kj's managed kj-quality goes, one of the repo's own stays. */
function deferQuality(projectDir, ownWorkflow, dryRun) {
  const label = join(WORKFLOWS_DIR, "kj-quality.yml");
  const target = join(projectDir, label);
  const note = `kj-quality: ${ownWorkflow} already runs your tests, so it is this repo's quality gate; kj adds no kj-quality workflow`;
  if (!existsSync(target)) return { file: label, action: "deferred", note };
  if (!readFileSync(target, "utf8").includes("kj:managed:wf-quality")) return { file: label, action: "skipped" };
  if (!dryRun) rmSync(target);
  return { file: label, action: "removed", note };
}

/**
 * HU-4645: why kj-quality must stay although the repo's own CI runs the tests, or null when nothing
 * holds it. `requiredChecks`: the checks the base branch requires; null = unreadable, undefined = not read.
 */
function qualityHold(quality, ownWorkflow, requiredChecks) {
  if (!quality || requiredChecks === undefined) return null;
  const keeps = `kj-quality: ${ownWorkflow} already runs your tests, but`;
  if (requiredChecks === null) return `${keeps} the base branch protection could not be read; kj keeps kj-quality so no required check goes missing`;
  const held = workflowChecks(quality.body).filter((c) => requiredChecks.has(c));
  if (held.length === 0) return null;
  return `${keeps} the base branch requires ${held.join(", ")}, which only kj-quality publishes; kj keeps it until an admin drops that requirement, then kj harden removes it`;
}

/** HU-4621: the Quality workflow to install, or none where the repo's own CI runs the tests (`defersTo` names it). */
function qualityPlan(projectDir, roots, requiredChecks) {
  const defersTo = ownTestWorkflow(projectDir);
  if (!defersTo) return { ...qualityFor(projectDir, roots), defersTo: null };
  const planned = qualityFor(projectDir, roots);
  // HU-4663 (#4661): an unreadable protection keeps a kj-quality that is there, it never writes one
  // back: the seal runs in the person's terminal, whose gh may not read what the agent's harden read.
  const unread = requiredChecks === null && !existsSync(join(projectDir, WORKFLOWS_DIR, "kj-quality.yml"));
  const hold = unread ? null : qualityHold(planned.quality, defersTo, requiredChecks);
  return hold ? { quality: planned.quality, note: hold, defersTo: null } : { quality: null, note: "", defersTo };
}

/** One kj workflow written or refreshed in place; one the repo wrote itself (no marker) is skipped. */
function upsertWorkflow({ wf, target, label, dir, dryRun, qualityNoteText, qualityInfo }) {
  const exists = existsSync(target);
  const source = exists ? readFileSync(target, "utf8") : "";
  if (exists && !source.includes(`kj:managed:${wf.blockId}`)) return { file: label, action: "skipped" };
  // KJC-BUG-0182: prettier's YAML printer puts a blank line between the last
  // line of a block scalar (`run: |`) and a comment at column 0 — which is
  // exactly our closing marker. Every template ends with a blank line, so the
  // file harden writes is the file prettier would write (the pre-commit's
  // format:check must accept its own harness).
  const { content, action } = upsertManagedBlock({
    source,
    blockId: wf.blockId,
    version: BLOCK_VERSION,
    body: wf.body.endsWith("\n") ? wf.body : `${wf.body}\n`,
    style: "hash",
  });
  if (!dryRun && action !== "unchanged") {
    mkdirSync(dir, { recursive: true });
    // Newline final SIEMPRE: prettier (y POSIX) lo exigen y el bloque
    // gestionado no lo garantiza — sin esto, el format-check del propio
    // pre-commit rechaza el fichero recién generado.
    writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`);
  }
  // KJC-BUG-0424: the PR that moves the trigger cannot report policy-check.
  const movesTrigger = wf.blockId === "wf-policy" && action !== "unchanged" && /^\s*pull_request:\s*$/m.test(source);
  const qualityNote = wf.blockId === "wf-quality" ? qualityNoteText : "";
  const note = movesTrigger ? POLICY_TRIGGER_MOVE_NOTE : qualityNote;
  const info = wf.blockId === "wf-quality" ? qualityInfo : "";
  return { file: label, action, ...(note ? { note } : {}), ...(info ? { info } : {}) };
}

export function installWorkflows({
  projectDir = process.cwd(),
  language = null,
  profile = "standard",
  mutation = false,
  dryRun = false,
  kjVersion = null,
  root = ".",
  roots = [{ dir: root, language }],
  baseBranch = "main",
  published, // HU-4278: versions on npm; undefined = not checked, null = registry unreadable
  requiredChecks, // HU-4645: the base branch's required checks; undefined = not read, null = unreadable
} = {}) {
  const dir = join(projectDir, WORKFLOWS_DIR);
  const pm = detectPackageManager(projectDir);
  const { quality, note: qualityNoteText, info: qualityInfo, defersTo } = qualityPlan(projectDir, roots, requiredChecks);
  const mut = mutation ? mutationWorkflowFor(language, pm) : null;
  // PL-C: el tier C solo existe donde el proyecto DECLARA policy. Versión a
  // pinear: la plumbeada por el CLI (SEA) o la propia; "latest" es último
  // recurso inalcanzable en los caminos reales.
  const running = kjVersion ?? ownPkg()?.version ?? "latest";
  // HU-4278: each workflow pins the newest published kj within [its minimum, running]; null = leave it.
  const automaticReview = automaticReviewOf(projectDir);
  // HU-5993: with an automatic review, kj-verdicts.yml needs the higher of its two minimums.
  const higher = (a, b) => (isNewerVersion(a, b) ? a : b);
  const minOf = (file) => (file === "kj-verdicts.yml" && automaticReview ? higher(KJ_MIN_VERSION_AUTOMATIC_REVIEW, KJ_MIN_VERSION[file]) : KJ_MIN_VERSION[file]);
  const pinOf = (file) => pinForMinimum({ published, running, min: minOf(file) });
  const pinned = (file) => pinOf(file) ?? running;
  const kjName = ownPkg()?.name ?? "karajan-code";
  const extras = extraWorkflowsFor({ profile, publishable: isPublishableNpm(projectDir), pm, kjVersion: pinned("kj-shrink-budget.yml"), kjName });
  const policy = policyDeclared(projectDir)
    ? { file: "kj-policy.yml", blockId: "wf-policy", body: policyWorkflowFor(pinned("kj-policy.yml"), kjName) }
    : null;
  const steward = stewardActionOn(projectDir) ? { file: "kj-steward.yml", blockId: "wf-steward", body: stewardWorkflowFor(pinned("kj-steward.yml"), kjName) } : null;
  const verdicts = { file: "kj-verdicts.yml", blockId: "wf-verdicts", body: verdictsWorkflowFor(pinned("kj-verdicts.yml"), kjName, { automaticReview }) };
  const secrets = { file: "kj-secrets.yml", blockId: "wf-secrets", body: secretsWorkflowFor(pinned("kj-secrets.yml"), kjName) };
  const all = [...WORKFLOWS, verdicts, secrets, ...(quality ? [quality] : []), ...extras, ...(mut ? [mut] : []), ...(policy ? [policy] : []), ...(steward ? [steward] : [])];
  const results = [];
  for (const wf of all.map((w) => ({ ...w, body: onBaseBranch(w.body, baseBranch) }))) {
    const target = join(dir, wf.file);
    const label = join(WORKFLOWS_DIR, wf.file);
    if (KJ_MIN_VERSION[wf.file] && pinOf(wf.file) === null) {
      results.push(leftAsIs(label, wf.file, published, minOf(wf.file)));
      continue;
    }
    results.push(upsertWorkflow({ wf, target, label, dir, dryRun, qualityNoteText, qualityInfo }));
  }
  if (defersTo) results.push(deferQuality(projectDir, defersTo, dryRun));
  return { dryRun, workflows: results };
}
