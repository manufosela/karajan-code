// HU-5442 (ADR 0074): models pinned in the personal or project kj config that their agent CLI
// no longer offers. It only reads the config files; it never writes them.
import { getConfigPath, getProjectConfigPath, loadConfig, resolveRole } from "../config.js";
import { DEFAULTS } from "../config/defaults.js";
import { getLocalConfigPath, loadGlobalConfigFile, loadLocalConfig, loadProjectConfig, mergeDeep } from "../config/loader.js";
import { stripOwnProviderPrefix } from "../config/role-resolver.js";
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

const textEntries = (object) => Object.entries(object ?? {}).filter(([, value]) => typeof value === "string" && value);

/** The settings of a per-provider table: <prefix>.<provider>.<level>. */
const tableEntries = (role, prefix, table) => Object.entries(table ?? {}).flatMap(([agent, levels]) =>
  textEntries(levels).map(([level, raw]) => ({ agent, role, key: `${prefix}.${agent}.${level}`, raw })));

/** Every model one file sets: { role, key, raw }, plus `agent` when the setting is per provider. */
function declaredIn(fileConfig) {
  const roles = Object.entries(fileConfig?.roles ?? {})
    .map(([role, value]) => ({ role, key: `roles.${role}.model`, raw: value?.model }));
  const options = ["coder", "reviewer"].flatMap((role) => [
    { role, key: `${role}_options.model`, raw: fileConfig?.[`${role}_options`]?.model },
    { role, key: `model_routing.fixed.${role}`, raw: fileConfig?.model_routing?.fixed?.[role] },
  ]);
  return [
    ...roles,
    ...options,
    ...tableEntries("coder", "model_routing.by_provider", fileConfig?.model_routing?.by_provider),
    ...tableEntries("reviewer", "reviewer_model_by_tier", fileConfig?.reviewer_model_by_tier),
  ].filter(({ raw }) => typeof raw === "string" && raw);
}

/** What its own file declares for that role alone (provider, "provider/" prefix, else its legacy coder/reviewer key: nothing inherited), else the merged config's. */
const agentOf = (fileConfig, config, role) =>
  resolveRole({ [role]: fileConfig[role], roles: { [role]: fileConfig.roles?.[role] } }, role).provider ?? resolveRole(config, role).provider;

/** The name the agent receives: the legacy options and the fixed models go as written, the rest lose "provider/" as resolveRole decides. */
function modelOf({ agent, role, key, raw }, fileConfig, config) {
  if (key.endsWith("_options.model") || key.startsWith("model_routing.fixed.")) return raw;
  const provider = agent ?? fileConfig.roles?.[role]?.provider ?? config.roles?.[role]?.provider;
  return stripOwnProviderPrefix({ model: raw, provider });
}

const pinsIn = (file, fileConfig, config) => declaredIn(fileConfig).map((entry) => ({
  agent: entry.agent ?? agentOf(fileConfig, config, entry.role),
  model: modelOf(entry, fileConfig, config),
  role: entry.role,
  key: entry.key,
  file,
}));

/** Every pin of the global, project and member's own files: [{ agent, model, role, key, file }]. It only reads them. */
export async function configPins(projectDir = process.cwd()) {
  const files = [
    [getConfigPath(), await loadGlobalConfigFile()],
    [getProjectConfigPath(projectDir), (await loadProjectConfig(projectDir)) ?? {}],
    [getLocalConfigPath(projectDir), (await loadLocalConfig(projectDir)) ?? {}],
  ];
  const config = files.reduce((merged, [, fileConfig]) => mergeDeep(merged, fileConfig), DEFAULTS);
  return files.flatMap(([file, fileConfig]) => pinsIn(file, fileConfig, config));
}

/** Retired pins: [{ agent, model, role, file }]; `offeredByAgent` holds only agents whose list was read. */
export async function retiredPins(offeredByAgent, projectDir = process.cwd()) {
  const { config } = await loadConfig(projectDir);
  const files = [
    [getConfigPath(), await loadGlobalConfigFile()],
    [getProjectConfigPath(projectDir), (await loadProjectConfig(projectDir)) ?? {}],
  ];
  return files.flatMap(([file, fileConfig]) => pinsOf(fileConfig)
    .map(({ role, model }) => ({ agent: agentOf(fileConfig, config, role), model, role, file }))
    .filter(({ agent, model }) => isRetired(agent, model, offeredByAgent)));
}
