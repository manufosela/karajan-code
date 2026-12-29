import fs from "node:fs/promises";

const FALLBACK_RULES_FILE = "coder-rules.md";

/** Reads a rules file: `{ text }`, or `{ error }` with the code of why it could not be read. */
async function tryReadRules(file) {
  try {
    return { text: await fs.readFile(file, "utf8") };
  } catch (err) {
    return { error: err.code ?? err.message.split("\n")[0] };
  }
}

/** The one-line warning: the configured path, and why it could not be read unless it is simply missing. */
export function missingRulesLine(configuredPath, error) {
  const cause = error === "ENOENT"
    ? `not found`
    : `could not be read (${error})`;
  return `coder rules ${configuredPath} ${cause}: the coder runs without the project's rules`;
}

/**
 * HU-6295: the configured coder rules, else coder-rules.md; null with neither.
 * When the config names a file and neither can be read, warns once in one line.
 * No config, no line.
 * @param {{ coder_rules?: string | null }} config
 * @param {{ warn: (message: string) => void }} logger
 * @returns {Promise<string | null>}
 */
export async function readCoderRules(config, logger) {
  if (!config.coder_rules) return null;
  const configured = await tryReadRules(config.coder_rules);
  if (configured.text !== undefined) return configured.text;
  const fallback = await tryReadRules(FALLBACK_RULES_FILE);
  if (fallback.text !== undefined) return fallback.text;
  logger.warn(missingRulesLine(config.coder_rules, configured.error));
  return null;
}
