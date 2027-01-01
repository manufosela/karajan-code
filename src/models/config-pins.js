// HU-5442 (ADR 0074): models pinned in the personal or project kj config that their agent CLI
// no longer offers. It only reads the config files; it never writes them.
import { getConfigPath, getProjectConfigPath, loadConfig, resolveRole } from "../config.js";
import { DEFAULTS } from "../config/defaults.js";
import { getLocalConfigPath, loadGlobalConfigFile, loadLocalConfig, loadProjectConfig, mergeDeep } from "../config/loader.js";
import { stripOwnProviderPrefix } from "../config/role-resolver.js";
import { recommendModelsForHu } from "../hu/model-router.js";
import { CLAUDE_ALIASES } from "./radar.js";

const FIXED = "model_routing.fixed.";
const HU_LEVELS = ["trivial", "simple", "medium", "complex"];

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
  textEntries(levels).map(([level, raw]) => ({ agent, role, key: `${prefix}.${agent}.${level}`, path: [...prefix.split("."), agent, level], raw })));

/** A role's backups, each on the provider its link names here, else in the merged config; one with none ends the chain, as kj runs it. */
function backupsOf(role, link, merged, path = ["roles", role, "fallback"]) {
  const agent = link?.provider ?? merged?.provider;
  if (!link || !agent) return [];
  const model = [...path, "model"];
  const own = { agent, role, key: model.join("."), path: model, raw: link.model };
  return [own, ...backupsOf(role, link.fallback, merged?.fallback, [...path, "fallback"])];
}

/** Every model one file sets: { role, key, path, raw }, plus `agent` when the setting names its provider. */
function declaredIn(fileConfig, config) {
  const roles = Object.entries(fileConfig?.roles ?? {}).flatMap(([role, value]) => [
    { role, key: `roles.${role}.model`, path: ["roles", role, "model"], raw: value?.model },
    ...backupsOf(role, value?.fallback, config.roles?.[role]?.fallback),
  ]);
  const options = ["coder", "reviewer"].flatMap((role) => [
    { role, key: `${role}_options.model`, path: [`${role}_options`, "model"], raw: fileConfig?.[`${role}_options`]?.model },
    { role, key: `${FIXED}${role}`, path: ["model_routing", "fixed", role], raw: fileConfig?.model_routing?.fixed?.[role] },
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

/** The agents of the HUs that take this fixed model: the router pairs them, so their reviewer is not always the panel's. */
function routedAgents({ role, raw }, config) {
  const coderProvider = config.roles?.coder?.provider || config.coder; // as planHuModels reads it
  return HU_LEVELS.map((complexity) => recommendModelsForHu({ complexity, coderProvider, config }))
    .filter((hu) => hu[`${role}_model`] === raw)
    .map((hu) => hu[`${role}_provider`]);
}

/** Every agent a setting's model may go to: the one it names, else its role's and, for a fixed model, the HUs'. */
function agentsOf(entry, fileConfig, config) {
  if (entry.agent) return [entry.agent];
  const routed = entry.key.startsWith(FIXED) ? routedAgents(entry, config) : [];
  return [...new Set([agentOf(fileConfig, config, entry.role), ...routed])];
}

/** The name the agent receives: the legacy options and the fixed models go as written, the rest lose "provider/" as resolveRole decides. */
function modelOf({ agent, role, key, raw }, fileConfig, config) {
  if (key.endsWith("_options.model") || key.startsWith(FIXED)) return raw;
  const provider = agent ?? fileConfig.roles?.[role]?.provider ?? config.roles?.[role]?.provider;
  return stripOwnProviderPrefix({ model: raw, provider });
}

const pinsIn = (file, fileConfig, config) => declaredIn(fileConfig, config).map((entry) => ({
  agents: agentsOf(entry, fileConfig, config),
  model: modelOf(entry, fileConfig, config),
  role: entry.role,
  key: entry.key,
  path: entry.path,
  file,
}));

/** Every pin of the global, project and member's own files: [{ agents, model, role, key, path, file }]. It only reads them. */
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
