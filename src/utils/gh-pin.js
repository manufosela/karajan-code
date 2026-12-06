// HU-5350: kj pins GH_TOKEN only to the token gh stores for the declared account. When gh answers
// 401 / Bad credentials, that stored token is stale or revoked; the raw error alone hid it. The pin
// is remembered so the one place that prints a command's error names the account and gh config dir.
import { homedir } from "node:os";
import { join } from "node:path";

const BAD_CREDENTIALS = /HTTP 401|bad credentials/i;
// One POSIX shell word whatever the value holds, so the printed command can be copied as is.
const shellQuote = (value) => `'${String(value).replaceAll("'", String.raw`'\''`)}'`;
/** @type {{ account: string, configDir: string } | null} */
let pinned = null;

/** The directory gh keeps its accounts in, honouring the same overrides gh does. */
export function ghConfigDir(env = process.env) {
  return env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "gh");
}

/** Remember that kj pinned GH_TOKEN to the token gh stores for `account`. */
export function notePinnedGh(account, env = process.env) {
  pinned = { account, configDir: ghConfigDir(env) };
}

/** The message, plus how to renew the pinned token when gh rejected it as bad credentials. */
export function explainGhError(message) {
  const text = String(message ?? "");
  if (!pinned || !BAD_CREDENTIALS.test(text)) return text;
  const { account, configDir } = pinned;
  return `${text}\nthe token gh stores for ${account} in ${configDir} is stale or revoked; renew it with:\n  GH_CONFIG_DIR=${shellQuote(configDir)} gh auth login --hostname github.com\nand sign in as ${account} when the browser asks, then retry`;
}
