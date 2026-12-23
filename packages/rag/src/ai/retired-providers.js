// @ts-check
/**
 * HU-6021: providers retired from the RAG and the one that replaces each.
 * The Gemini CLI is retired; agy (Antigravity) is its successor. A config,
 * policy, flag or judge list that still names gemini runs on agy, and the
 * caller says so once so the user can change it.
 */

/** @type {Readonly<Record<string, string>>} */
export const RETIRED_PROVIDERS = Object.freeze({ gemini: 'agy' });

/**
 * The provider that runs in place of `name`: its successor when retired, itself otherwise.
 *
 * @param {string} name
 * @returns {string}
 */
export function successorOf(name) {
  return Object.hasOwn(RETIRED_PROVIDERS, name) ? RETIRED_PROVIDERS[name] : name;
}

/**
 * The notice for a retired provider, naming what to write instead.
 *
 * @param {string} name A retired provider name.
 * @returns {string}
 */
export function retiredProviderNotice(name) {
  const successor = successorOf(name);
  return `the Gemini CLI is retired: "${name}" runs on "${successor}"; write "${successor}" in its place.`;
}

/**
 * Maps a provider list to its successors, without duplicates, keeping order.
 * Calls `notify` once with the notice when the list named a retired provider.
 *
 * @param {readonly string[]} names
 * @param {(msg: string) => void} notify
 * @returns {string[]}
 */
export function migrateProviderList(names, notify) {
  const retired = names.filter((name) => successorOf(name) !== name);
  if (retired.length > 0) notify(retiredProviderNotice(retired[0]));
  return [...new Set(names.map(successorOf))];
}

/**
 * The provider an SDK entry point runs for `name`: itself when the registry holds it
 * (a caller that registered its own gemini keeps it), else its successor.
 *
 * A registry without `has` is asked through `get`: held when it returns a function.
 *
 * @param {{ has?: (name: string) => boolean, get?: (name: string) => unknown }} registry
 * @param {string} name
 * @returns {string}
 */
export function routeProvider(registry, name) {
  if (successorOf(name) === name) return name;
  return holds(registry, name) ? name : successorOf(name);
}

/**
 * @param {{ has?: (name: string) => boolean, get?: (name: string) => unknown }} registry
 * @param {string} name
 * @returns {boolean}
 */
function holds(registry, name) {
  if (typeof registry.has === 'function') return Boolean(registry.has(name));
  if (typeof registry.get !== 'function') return false;
  try {
    return typeof registry.get(name) === 'function';
  } catch {
    return false;
  }
}

/**
 * Maps the provider names an SDK entry point received to the ones the registry runs,
 * without duplicates, keeping order. One `console.warn` when a retired name was moved.
 *
 * @param {{ has?: (name: string) => boolean }} registry
 * @param {readonly string[]} names
 * @returns {string[]}
 */
export function routeProviders(registry, names) {
  const moved = names.find((name) => routeProvider(registry, name) !== name);
  if (moved !== undefined) console.warn(`[karajan-rag] ${retiredProviderNotice(moved)}`);
  return [...new Set(names.map((name) => routeProvider(registry, name)))];
}
