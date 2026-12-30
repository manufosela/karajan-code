/**
 * KJC-BUG-0161 / ADR 0009 (opción A) — `kj harden --commit`, el cauce
 * sancionado del supervisor: ACTO HUMANO que versiona la regeneración con
 * provenance trackeada (versión, parámetros, sha256), sello en el acta y
 * commit quirúrgico. El --no-verify es a conciencia: lo que salta en local
 * lo re-verifica CI contra la provenance (pieza 3).
 */
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { recordGateDecision } from "../policy/decisions.js";
import { sealedFilesOf } from "../policy/engine.js";
import { readIdentity } from "../identity/store.js";
import { baseBranchFrom } from "../config/base-branch.js";
import { ensureGateTrackable } from "../review/gate-gitignore.js";
import { signAct } from "./act-sign.js";
import { sealGoverns } from "./critical-seal.js";
import { readSecurityLevel } from "./security-level.js";
import { provenanceSignature } from "./phone-sign.js";
import { humanActOf } from "./human-act.js";
import { describeSupervisorChanges } from "./sign-changes.js";
import { PERSONAL_REASON } from "./personal-mode.js";

export const PROVENANCE_FILE = ".karajan/supervisor-provenance.json";
const HOOKS_PREFIX = ".karajan/hooks/";
// KJC-BUG-0197: la procedencia del supervisor no cubría los guardias del
// supervisor. Sellaba los hooks de git y ningún .mjs del harness, que son
// justo los que vigilan la sesión, así que nada externo podía decir si un
// guardia instalado era auténtico. Los ficheros siguen fuera de git (los
// veredictos son locales por diseño); lo que viaja y se firma es su HUELLA,
// dentro de una procedencia que sí está trackeada.
const HARNESS_PREFIX = ".karajan/harness/";
// KJC-TSK-1032 (owner's decision, 13-oct): the governance config that travels
// with the repo is sealed with the supervisor, so a policy change enters only
// with the human's signed act. kj.config.yml is machine-local: CI never sees it.
export const GOVERNANCE_FILES = [".karajan/policy.yml", ".karajan/rules.yml"];
// KJC-BUG-0400: the CI workflows are sealed the same way, by hash: a PR could
// otherwise rewrite the check that judges it and pass with a forged seal.
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
// KJC-TSK-1207 (ADR 0030): with the guards run from the installed kj, the host
// settings decide which guard runs. Committed where the project versions them;
// where it ignores .claude/ (machine-local, like the guards) only their hash travels.
export const HOST_SETTINGS = ".claude/settings.json";
// KJC-TSK-1444: the Sentinel's wiring lives in the local settings (ignored by git, the developer's);
// both files decide which guard runs, so the seal covers both.
export const HOST_SETTINGS_FILES = [HOST_SETTINGS, ".claude/settings.local.json"];
/** A file the seal covers by its hash alone: the governance config, every CI workflow, the host
 *  settings and the `extra` files the project declares in policy.yml sealed_files (HU-3899). */
export const isSealedConfig = (file, extra = []) =>
  GOVERNANCE_FILES.includes(file) || WORKFLOW_FILE.test(file) || HOST_SETTINGS_FILES.includes(file) || extra.includes(file);

const sha256 = (abs) => createHash("sha256").update(readFileSync(abs)).digest("hex");


/** Ficheros de supervisor TRACKEADOS con cambios (staged o no). */
/**
 * KJC-BUG-0197: los guardias del Sentinel que el sello debe cubrir. No salen de
 * `git status` (están gitignorados), así que se leen del disco. Un proyecto sin
 * harness (perfil minimal) sella los hooks y nada más.
 * @returns {string[]} rutas relativas, ordenadas
 */
export function harnessGuards(projectDir) {
  try {
    return readdirSync(join(projectDir, HARNESS_PREFIX))
      .filter((f) => f.endsWith(".mjs"))
      .map((f) => HARNESS_PREFIX + f)
      .sort();
  } catch {
    return [];
  }
}

export function supervisorDrift({ projectDir, gitFn }) {
  const run = gitFn || ((args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8" }));
  // Un rename sale como "R  old -> new" (catch de codex): ambas rutas son
  // drift — la vieja se versiona como borrado y la nueva con su hash.
  return run(["status", "--porcelain", "--", ".karajan/hooks"])
    .split("\n")
    .flatMap((l) => l.slice(3).trim().split(" -> "))
    .filter((f) => f.startsWith(HOOKS_PREFIX));
}

/**
 * KJC-BUG-0507 (user's decision): one seal per branch. A later seal replaces the provenance, the
 * first one no longer matches the head, so it is neither a seal act nor reviewable: the PR got stuck.
 * Without the base on origin there is no PR to get stuck.
 */
function refuseSecondSeal(run, baseBranch, projectDir) {
  const base = `origin/${baseBranch ?? baseBranchFrom({ projectDir, label: "kj harden" })}`;
  try { run(["rev-parse", "--verify", "--quiet", base]); } catch { return; }
  const sealed = run(["log", "--format=%h", `${base}..HEAD`, "--", PROVENANCE_FILE]).split("\n").filter(Boolean);
  if (sealed.length === 0) return;
  throw new Error(`harden --commit: esta rama ya lleva un sello sin mergear (${sealed.join(", ")}): mergea su PR y sella en una rama nueva desde ${base}; dos sellos en una PR no se pueden mergear`);
}

/**
 * KJC-BUG-0584: CI judges the seal with the repo roster alone (provenanceSignature), never with the
 * ~/.karajan key kj also accepts here, and a seal it cannot verify is an ordinary commit there. The
 * signer of THIS seal decides, not whoever else the roster holds. It warns before recording, never refuses.
 */
const VERDICT_ROUTE = "CI pedirá el veredicto cross-AI del commit del sello: kj review --range <sha>^..<sha> y, con la PR abierta, kj review --publish-pr <n>.";
const ENROLL_ROUTE = "Desde un carril de este repo, teclea a mano kj identity enroll-phone --label <nombre>, mergéalo a main en su propia PR y vuelve a sellar; o usa la ruta del veredicto para este sello.";

function warnIfRosterCannotVerify({ projectDir, logger, provenance }) {
  if (!provenance.signature) {
    logger.warn?.(`harden --commit: este sello no lleva firma (sin móvil), el padrón no puede verificarlo. ${VERDICT_ROUTE}`);
    return;
  }
  const verdict = provenanceSignature({ projectDir, provenance });
  if (verdict.required && verdict.ok) return;
  logger.warn?.(`harden --commit: el padrón de este repo (.karajan/supervisor-signers.json) no contiene la clave que ha firmado este sello, así que CI no lo aceptará. ${VERDICT_ROUTE} ${ENROLL_ROUTE}`);
}

/**
 * @returns {Promise<{committed: boolean, reason?: string, files?: object[]}>}
 */
export async function commitSupervisorRegeneration({
  projectDir,
  kjVersion,
  generation,
  logger = console,
  gitFn = null,
  env = process.env,
  tty = process.stdout.isTTY,
  deps = {},
  renewal = false,
  personal = false, // HU-5001: the provenance stays in the clone, git gets no commit
}) {
  // El cauce es humano por diseño (ADR 0009): una sesión de agente no lo usa.
  // Capas 1 a 3 (entorno, tty y ascendencia de procesos): src/harden/human-act.js.
  const seal = humanActOf("supervisor-seal");
  // KJC-TSK-1654 (ADR 0060, step 3): at critical kj harden renews by itself a seal of what kj
  // generates; whatever governs still goes to a person (checked below, before anything is written).
  if (renewal && readSecurityLevel({ projectDir }).level !== "critical") return { committed: false, reason: "a seal renews itself only at the critical level" };
  if (!renewal) seal.refuse({ env, tty, ancestry: deps.ancestry ?? {} });
  // HU-5032: stderr piped, so basePinOf's `git show` of a path the base lacks prints no "fatal:".
  const run = gitFn || ((args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  // HU-3899: the files the project declares in policy.yml sealed_files are sealed like the governance config.
  const declared = sealedFilesOf(projectDir);
  // KJC-BUG-0244 (grebla #958): el commit sellado solo lleva el supervisor, pero
  // un stage ajeno se quedaba en esta rama y el siguiente commit caía aquí con la
  // card equivocada. Se para ANTES de pedir nada al humano y se nombra.
  const foreign = run(["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only"]).split("\n").filter((f) => f && !f.startsWith(HOOKS_PREFIX) && f !== PROVENANCE_FILE && !isSealedConfig(f, declared));
  if (!personal && foreign.length > 0) {
    throw new Error(
      `harden --commit: hay cambios en el stage que no son del supervisor (${foreign.slice(0, 5).join(", ")}${foreign.length > 5 ? ", …" : ""}): commitéalos en su rama o sácalos del stage (git restore --staged <ficheros>) antes de sellar`,
    );
  }
  refuseSecondSeal(run, generation?.baseBranch, projectDir);
  // Capa 4 (test adversarial 6-sep: un huérfano a init con pty falso y
  // prompts a ciegas llegó hasta aquí): nonce aleatorio tecleado de vuelta.
  if (!renewal) seal.confirm(deps.confirm);
  const tracked = new Set(run(["ls-files", "--", ...GOVERNANCE_FILES, ...HOST_SETTINGS_FILES, ".github/workflows", ...declared]).split("\n").filter(Boolean));
  // HU-4577: a file removed with git rm has left the index, so ls-files no longer names it; the
  // deletion is still the person's change to seal (a workflow kj does not own, for one).
  const stagedGone = run(["diff", SUBMODULE_DIFF_ARG, "--cached", "--name-only", "--diff-filter=D"]).split("\n").filter((f) => f && isSealedConfig(f, declared));
  for (const f of stagedGone) tracked.add(f);
  // Local only when git ignores it; untracked but not ignored, it is committed with the seal.
  const gitIgnores = (file) => { try { run(["check-ignore", "-q", "--", file]); return true; } catch { return false; } };
  const settingsHere = HOST_SETTINGS_FILES.filter((f) => !tracked.has(f) && existsSync(join(projectDir, f)));
  const localSettings = settingsHere.filter(gitIgnores);
  const newSettings = settingsHere.filter((f) => !localSettings.includes(f));
  const onDisk = (() => { try { return readdirSync(join(projectDir, ".github", "workflows")).map((f) => `.github/workflows/${f}`); } catch { return []; } })();
  const candidates = [...new Set([...GOVERNANCE_FILES, ...declared, ...onDisk, ...tracked, ...newSettings])].filter((f) => isSealedConfig(f, declared)).sort();
  const governance = candidates.filter((f) => existsSync(join(projectDir, f)) || tracked.has(f));
  const governanceDrift = governance.length === 0 ? [] : run(["status", "--porcelain", "--", ...governance]).split("\n").map((l) => l.slice(3).trim()).filter(Boolean);
  const drift = [...supervisorDrift({ projectDir, gitFn: run }), ...governanceDrift];
  // La provenance describe SIEMPRE el estado COMPLETO del supervisor (cazado
  // en el primer estreno real: un sello parcial pisaba al anterior y dejaba
  // ficheros sin respaldo). Borrados del drift ⇒ deleted (catch de codex).
  const current = [
    ...readdirSync(join(projectDir, HOOKS_PREFIX)).map((f) => HOOKS_PREFIX + f),
    ...harnessGuards(projectDir),
    ...governance.filter((f) => existsSync(join(projectDir, f))),
    ...localSettings,
  ].sort();
  // KJC-BUG-0197: un guardia BORRADO se anota como borrado, igual que un hook.
  // No hacía falta para desencadenar el re-sello (la lista encoge, así que la
  // cobertura ya falla), pero registrar la ausencia dice más que omitirla:
  // quien lea la procedencia ve que ese guardia se fue, no que nunca estuvo.
  const previousGuards = (() => {
    try {
      return JSON.parse(readFileSync(join(projectDir, PROVENANCE_FILE), "utf8"))?.files ?? [];
    } catch { return []; }
  })();
  const goneGuards = previousGuards
    .map((f) => f?.file)
    .filter((f) => typeof f === "string" && f.startsWith(HARNESS_PREFIX) && !existsSync(join(projectDir, f)));
  // HU-4392: retireGuardCopies deletes tracked files under .karajan/harness in this same run.
  // HU-4966 (#4963): the seal commits those deletions, so its provenance records them too.
  const retired = run(["ls-files", "--deleted", "--", ".karajan/harness"]).split("\n").filter(Boolean);
  const deletedFiles = [...new Set([...drift.filter((f) => !existsSync(join(projectDir, f))), ...goneGuards, ...retired])];
  const hashed = [
    ...current.map((file) => ({ file, sha256: sha256(join(projectDir, file)), ...(localSettings.includes(file) ? { local: true } : {}) })),
    ...deletedFiles.map((file) => ({ file, deleted: true })),
  ];
  let previous = null;
  try { previous = JSON.parse(readFileSync(join(projectDir, PROVENANCE_FILE), "utf8")); } catch { /* primer sello */ }
  const covered = JSON.stringify(previous?.files ?? null) === JSON.stringify(hashed);
  if (drift.length === 0 && covered) {
    logger.info?.("harden --commit: sin drift y provenance completa — nada que versionar");
    return { committed: false, reason: "sin drift" };
  }
  // Capa 5 (KJC-TSK-0822 / PRP-0023, KJC-TSK-0996 / ADR 0018): the level applied
  // by the catalog's mechanism. With a phone enrolled its signature over the SAME
  // files/hashes of the provenance is mandatory, never nonce-only; at max with no
  // phone the seal is refused. KJC-TSK-0992: the page says what is signed, file by
  // file; KJC-TSK-0823: the block is recorded so CI re-verifies server-side.
  let branch = null;
  try { branch = run(["rev-parse", "--abbrev-ref", "HEAD"]).trim(); } catch { /* unborn HEAD */ }
  // KJC-TSK-1654 (ADR 0060): at critical only a seal that changes who governs asks the phone.
  const readNow = (f) => { try { return readFileSync(join(projectDir, f), "utf8"); } catch { return null; } };
  const governs = sealGoverns({ hashed, previous, isGovernance: (f) => isSealedConfig(f, declared), run, baseBranch: generation?.baseBranch, readNow });
  if (renewal && governs) return { committed: false, reason: `the seal needs a person: ${governs}` };
  const { signature: signatureBlock } = await signAct("supervisor-seal", {
    projectDir, kjVersion, branch, logger, deps, governs,
    files: hashed.map(({ file, sha256: hash }) => ({ file, sha256: hash ?? "" })),
    changes: (deps.describeChanges ?? describeSupervisorChanges)({ projectDir, files: hashed }),
  });
  const who = readIdentity(projectDir);
  const provenance = {
    kj_version: kjVersion,
    generated_at: new Date().toISOString(),
    generation,
    // HU-4526 (#4487): the provenance is committed; kj's privacy gate refuses an email in it.
    who: who ? { gh: who.gh_user ?? null, grade: "declarada" } : null,
    files: hashed,
    ...(signatureBlock ? { signature: signatureBlock } : {}),
  };
  if (!personal) warnIfRosterCannotVerify({ projectDir, logger, provenance });
  writeFileSync(join(projectDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  recordGateDecision(projectDir, {
    decision: "exempt",
    chokepoint: "supervisor",
    kind: "supervisor-regeneration",
    kj_version: kjVersion,
    files: hashed,
    who: provenance.who,
  });
  if (personal) {
    logger.info?.(`harden --commit: ${PERSONAL_REASON}`);
    return { committed: false, reason: PERSONAL_REASON };
  }
  // KJC-BUG-0264: un bloque .karajan antiguo en .gitignore dejaba la procedencia
  // fuera de git y el add fallaba. Se completa antes el bloque canónico (la misma
  // migración que kj review --install-gate); el cambio queda para una PR normal.
  if ((await ensureGateTrackable(projectDir)).changed) {
    logger.info?.("harden --commit: .gitignore completado con el bloque canónico de .karajan (la procedencia viaja con el repo); súbelo en una PR");
  }
  // Por DIRECTORIO, no por fichero: un rename ya staged deja la ruta vieja
  // sin existir y `git add -- <vieja>` falla; `-A` sobre el dir del
  // supervisor versiona altas, cambios, borrados y renombrados por igual.
  // HU-4577: a deletion already staged is left as it is; git add of a path in no tree fails.
  run(["add", "-A", "--", PROVENANCE_FILE, ".karajan/hooks", ...governance.filter((f) => !stagedGone.includes(f)), ...retired]);
  run([
    "commit",
    "--no-verify",
    "-m",
    `chore(harden): supervisor regenerated and sealed by kj harden v${kjVersion}`,
    "--",
    PROVENANCE_FILE,
    ".karajan/hooks",
    ...governance,
    ...retired,
  ]);
  logger.info?.(`harden --commit: ${hashed.length} fichero(s) de supervisor versionados con procedencia sellada`);
  if (!signatureBlock) logSealVerdictHint(run, logger);
  return { committed: true, files: hashed };
}

/**
 * HU-4130 (#4113): an unsigned seal is no exempt act, so kj-verdicts.yml wants the cross-AI
 * verdict of its diff like any other commit. Say how to record and publish it.
 */
function logSealVerdictHint(run, logger) {
  const sha = run(["rev-parse", "--short", "HEAD"]).trim();
  logger.info?.(`harden --commit: sello sin firma del móvil — kj-verdicts.yml exige su veredicto cross-AI: kj review --range ${sha}^..${sha} y, con la PR abierta, kj review --publish-pr <n>`);
}
