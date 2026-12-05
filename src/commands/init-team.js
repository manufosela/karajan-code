// HU-5403: `kj init` in a team repo (its .karajan governance tracked in git) adopts the
// team setup and asks only the personal choices. No import of init.js: the wizard and the
// writer are injected, so this module never closes an import cycle.
import { DEFAULTS } from "../config/defaults.js";
import { loadGlobalConfigFile, mergeDeep } from "../config/loader.js";

/**
 * The member's personal layer alone: their global file over the defaults. The team layer is
 * the repo's and the local layer is the member's per-repo file; neither belongs in the global
 * file (and loadConfig refuses the team's project config while no global file exists).
 * structuredClone, so the wizard's writes never reach DEFAULTS.
 * @param {{ loadGlobal?: () => Promise<object> }} [deps]
 * @returns {Promise<object>}
 */
export async function loadPersonalConfig({ loadGlobal = loadGlobalConfigFile } = {}) {
  return mergeDeep(structuredClone(DEFAULTS), await loadGlobal());
}

/**
 * The one line that tells a person the repo is already set up by its team.
 * @param {string[]} adoptions labels from teamAdoptions
 * @returns {string}
 */
export function teamRepoNotice(adoptions) {
  const base = "This repo is already set up for Karajan by its team";
  return adoptions.length > 0 ? `${base}: adopting ${adoptions.join(", ")}.` : `${base}.`;
}

/**
 * Config setup for a team repo: no scope, reconfigure or team question. A personal config
 * that exists is used as is; a missing one is asked (personal choices only) or defaulted.
 * @param {object} params
 * @param {object} params.config loaded config
 * @param {boolean} params.configExists whether the personal config file exists
 * @param {boolean} params.interactive
 * @param {string} params.configPath personal (global) config path
 * @param {{ info: Function }} params.logger
 * @param {string[]} params.adoptions labels from teamAdoptions
 * @param {(config: object, logger: object) => Promise<object>} params.askPersonal
 * @param {(configPath: string, config: object) => Promise<unknown>} params.write
 */
export async function handleTeamConfigSetup({ config, configExists, interactive, configPath, logger, adoptions, askPersonal, write }) {
  logger.info(teamRepoNotice(adoptions));
  if (configExists) {
    logger.info(`Using your personal config (${configPath}): nothing to ask.`);
    return;
  }
  await write(configPath, interactive ? await askPersonal(config, logger) : config);
  logger.info(`Created ${configPath}`);
}

/**
 * HU-5411: in a team repo the init steps that found everything in place go into one line.
 * @returns {{ note: (label: string) => void, flush: (logger: { info: Function }) => void }}
 */
export function createNoOpSummary() {
  const labels = [];
  return {
    note: (label) => { labels.push(label); },
    flush: (logger) => { if (labels.length > 0) logger.info(`Already in place: ${labels.join(", ")}.`); },
  };
}
