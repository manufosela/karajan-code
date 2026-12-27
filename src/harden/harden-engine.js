/**
 * harden-engine — installs kj-managed git hooks idempotently (KJC-TSK-0555).
 *
 * Hooks live under `.karajan/hooks/` and are activated via `core.hooksPath`,
 * so harden never fights husky/simple-git-hooks; `.git/hooks/` only gets the shims of team-hooks.js.
 * Each hook is a shebang + a kj:managed block; re-running is a no-op and any
 * content outside the block is preserved. A managed block edited by hand since
 * the sealed provenance leaves its hook as it is (HU-4997).
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { upsertManagedBlock } from "../utils/managed-markers.js";
import { runCommand } from "../utils/process.js";
import { predates } from "./critical-seal.js";
import { bodyDigest, handEditDetector, recordWrittenHooks } from "./hand-edit.js";
import { hookBody, PROFILE_HOOKS, SHEBANG, TEMPLATE_HISTORY } from "./hook-templates.js";
import { chainTeamHooks } from "./team-hooks.js";
import { dropLaneHooksCopies } from "../hu/lane-hooks.js";

const BLOCK_VERSION = 1;
const HOOKS_DIR = join(".karajan", "hooks");
const HOOK_PREAMBLE = `${SHEBANG}\nset -e\n`;

export function isGitRepo(projectDir) {
  return existsSync(join(projectDir, ".git"));
}

// HU-5296 (ADR 0069): a legacy `true` stands for the TEMPLATE_SINCE of the kj that wrote it.
const LEGACY_PREVIOUS_TEMPLATE = { "pre-push": "5.41.0", "pre-commit": "5.54.0" };

/** The release of TEMPLATE_HISTORY[hook] whose predecessor `generation` wrote `hook` with; null, the current template. */
function writtenPredating(generation, hook) {
  const recorded = generation.previousTemplate?.[hook];
  const release = recorded === true ? LEGACY_PREVIOUS_TEMPLATE[hook] : recorded;
  return TEMPLATE_HISTORY[hook]?.includes(release) ? release : null;
}

/**
 * KJC-BUG-0161 / ADR 0009: el contenido CANÓNICO de un hook para una
 * generación dada — exactamente lo que installHooks escribiría partiendo
 * de cero. La verificación estructural del supervisor recomputa esto y
 * compara por hash: un fichero con una sola coma manual ya no coincide.
 */
export function renderCanonicalHook(hook, generation = {}) {
  // KJC-BUG-0538: a provenance sealed before commitConvention existed renders it as conventional, as it was.
  const { cmds = {}, baseBranch = null, commitConvention = "conventional" } = generation;
  // HU-5032, HU-5296: a hook written with an older template, for the base's older judges, renders as it was written.
  const { content } = upsertManagedBlock({
    source: HOOK_PREAMBLE,
    blockId: `hook:${hook}`,
    version: BLOCK_VERSION,
    body: hookBody(hook, cmds, { baseBranch, commitConvention, predates: writtenPredating(generation, hook) }),
    style: "hash",
  });
  return content;
}

/**
 * One hook's upsert: kj's block over what is there, kept-edited when that block was edited by hand
 * (HU-4997), or deferred when it is written with its previous template (HU-5032) and its bytes change.
 */
function upsertHook({ target, hook, body, editedByHand, previousTemplate }) {
  const exists = existsSync(target);
  const source = exists ? readFileSync(target, "utf8") : HOOK_PREAMBLE;
  const upsert = upsertManagedBlock({ source, blockId: `hook:${hook}`, version: BLOCK_VERSION, body, style: "hash" });
  const kept = exists && upsert.action !== "unchanged" && editedByHand(hook, source);
  if (kept) return { content: upsert.content, action: "kept-edited" };
  // HU-6208: a hook kept on its older template says so every run, even when its bytes do not change.
  return { content: upsert.content, action: previousTemplate ? "deferred" : upsert.action, rewrite: upsert.action !== "unchanged" };
}

/** HU-5032, HU-5296: the first release of `hook`'s template history newer than a judge on kj `judgeVersion` ([major, minor, patch] or null); null, none. */
const predatedRelease = (judgeVersion, hook) =>
  (TEMPLATE_HISTORY[hook] ?? []).find((release) => predates(judgeVersion, release.split(".").map(Number))) ?? null;

const LEFT_AS_IS = new Set(["unchanged", "kept-edited"]);

/**
 * Install (or refresh) the profile's hooks under `.karajan/hooks/` and point
 * `core.hooksPath` there. Idempotent. `dryRun` computes actions without
 * touching disk or git config. `cmds` supplies stack-aware lint/format/test
 * commands (npm-script defaults). Returns a per-hook action report.
 */
export async function installHooks({
  projectDir = process.cwd(),
  profile = "standard",
  cmds = {},
  dryRun = false,
  baseBranch = null,
  commitConvention = "conventional",
  judgeVersion = null,
} = {}) {
  if (!isGitRepo(projectDir)) throw new Error(`Not a git repository: ${projectDir}`);
  const hooks = PROFILE_HOOKS[profile];
  if (!hooks) throw new Error(`Unknown harden profile: ${profile}`);

  const absHooksDir = join(projectDir, HOOKS_DIR);
  const results = [];
  const bodySha256 = {};
  const written = {};
  const editedByHand = handEditDetector(projectDir, renderCanonicalHook, HOOK_PREAMBLE);
  // HU-5032 (ADR 0069), HU-5296: a hook whose template is newer than the base's judges is written with the
  // template they render and the current settings; the generation names the release that template predates.
  const previousTemplate = Object.fromEntries(hooks.map((hook) => [hook, predatedRelease(judgeVersion, hook)]).filter(([, release]) => release));
  if (!dryRun) dropLaneHooksCopies(projectDir); // HU-6214: in a lane, the hooks written here are the real ones git must see
  for (const hook of hooks) {
    const target = join(absHooksDir, hook);
    const release = previousTemplate[hook] ?? null;
    const body = hookBody(hook, cmds, { baseBranch, commitConvention, predates: release });
    bodySha256[hook] = bodyDigest(body);
    const { content, action, rewrite } = upsertHook({ target, hook, body, editedByHand, previousTemplate: release !== null });
    results.push({ hook, target, action, ...(action === "deferred" ? { judgeVersion: judgeVersion.join(".") } : {}) });
    if (!dryRun && rewrite !== false && !LEFT_AS_IS.has(action)) {
      mkdirSync(absHooksDir, { recursive: true });
      writeFileSync(target, content);
      chmodSync(target, 0o755);
      written[hook] = content;
    }
  }

  const teamHooks = await chainTeamHooks({ projectDir, installed: hooks, dryRun });
  if (!dryRun) {
    recordWrittenHooks(projectDir, written);
    await runCommand("git", ["config", "core.hooksPath", HOOKS_DIR], { cwd: projectDir });
  }

  // KJC-BUG-0161: los parámetros con los que SE GENERÓ — lo que la
  // provenance necesita registrar para que CI pueda recomputar y comparar.
  // HU-4997: and the digest of each managed body, for a kj that cannot re-render this template.
  // HU-5296 (ADR 0069): a deferred hook names the release its template predates; a judge reading only `true` renders its current one.
  return { profile, hooksPath: HOOKS_DIR, dryRun, hooks: results, teamHooks, generation: { profile, cmds, baseBranch, commitConvention, bodySha256, ...(Object.keys(previousTemplate).length ? { previousTemplate } : {}) } };
}
