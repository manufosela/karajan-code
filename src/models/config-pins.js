// HU-5442 (ADR 0074): models pinned in the personal or project kj config that their agent CLI
// no longer offers. It only reads the config files; it never writes them.
import { getConfigPath, getProjectConfigPath, loadConfig, resolveRole } from "../config.js";
import { loadGlobalConfigFile, loadProjectConfig } from "../config/loader.js";
import { CLAUDE_ALIASES } from "./radar.js";

/** The pins one config file declares: [{ role, model }] from roles.<role>.model and reviewer_options.model. */
export function pinsOf(fileConfig) {
  const roles = Object.entries(fileConfig?.roles ?? {})
    .filter(([, role]) => typeof role?.model === "string" && role.model)
    .map(([role, { model }]) => ({ role, model: model.split("/").slice(1).join("/") || model })); // as resolveModel strips "provider/"
  const reviewerModel = fileConfig?.reviewer_options?.model;
  return typeof reviewerModel === "string" && reviewerModel ? [...roles, { role: "reviewer", model: reviewerModel }] : roles;
}

/** A pin judged against its agent's list; claude pins that are full ids are not judged (kj has no list of Claude's models). */
function isRetired(agent, model, offeredByAgent) {
  const offered = offeredByAgent[agent];
  if (!offered) return false;
  if (agent === "claude" && !CLAUDE_ALIASES.includes(model)) return false;
  return !offered.includes(model);
}

/** Retired pins: [{ agent, model, role, file }]; `offeredByAgent` holds only agents whose list was read. */
export async function retiredPins(offeredByAgent, projectDir = process.cwd()) {
  const { config } = await loadConfig(projectDir);
  const files = [
    [getConfigPath(), await loadGlobalConfigFile()],
    [getProjectConfigPath(projectDir), (await loadProjectConfig(projectDir)) ?? {}],
  ];
  return files.flatMap(([file, fileConfig]) => pinsOf(fileConfig)
    .map(({ role, model }) => ({ agent: resolveRole({ [role]: fileConfig[role], roles: { [role]: fileConfig.roles?.[role] } }, role).provider ?? resolveRole(config, role).provider, model, role, file })) // what its own file declares for that role alone (provider, "provider/" prefix, else its legacy coder/reviewer key: nothing inherited), else the merged config's
    .filter(({ agent, model }) => isRetired(agent, model, offeredByAgent)));
}
