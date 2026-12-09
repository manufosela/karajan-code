// HU-5628 (ADR 0079): the client id of the team's Linear OAuth app, asked once when Linear becomes the board.
// It lives only in linear-credentials.json of the Karajan home (0600), as kj login linear --client-id keeps it:
// never in board.yml, kj.config.yml or any other yml, never in the repo.
import { linearCredentialsPath, readLinearCredentials, writeLinearCredentials } from "../../packages/board-linear/src/credentials.js";
import { loginLinear } from "../../packages/board-linear/src/oauth-login.js";
import { openInBrowser } from "../cli/register-login.js";
import { createWizard, isTTY } from "../utils/wizard.js";

const HOW_TO = "⚠ Linear sign-in needs the client id of your team's Linear OAuth app: export LINEAR_CLIENT_ID=<id> or run kj login linear --client-id <id>";

const filled = (value) => typeof value === "string" && value.trim() !== "";

/** Nothing to ask: a client id is known, or kj already signs in another way (an API key, a stored sign-in). */
async function needsNoClientId(env) {
  if (filled(env.LINEAR_CLIENT_ID) || filled(env.LINEAR_API_KEY)) return true;
  const stored = await readLinearCredentials({ env });
  return filled(stored?.client_id) || filled(stored?.access_token);
}

/** Keeps the tokens already stored: only the client id is added or replaced. */
async function storeClientId(clientId, env) {
  const stored = (await readLinearCredentials({ env })) ?? {};
  await writeLinearCredentials({ ...stored, client_id: clientId }, { env });
}

/** A failed sign-in does not undo the board switch: it says so and how to retry. */
async function offerLogin({ wizard, env, print, login }) {
  if (!(await wizard.confirm("Run kj login linear now to sign kj in to Linear through the browser?", true))) return;
  await login({ env, openBrowser: openInBrowser, print })
    .catch((err) => print(`⚠ kj login linear failed: ${err.message}. Run kj login linear when ready.`));
}

/**
 * The shared step of kj hu backend linear and kj init: asks at a TTY only when no client id is known yet; `print` says the rest.
 * Its own prompts go to `promptTo`: stderr when stdout must hold a JSON document alone.
 */
export async function ensureLinearClientId({ env = process.env, tty = isTTY(), wizard, print, login = loginLinear, promptTo = process.stdout }) {
  if (await needsNoClientId(env)) return;
  if (!tty) return print(HOW_TO);
  const prompter = wizard ?? createWizard(process.stdin, promptTo);
  try {
    const typed = String(await prompter.input("Client id of your team's Linear OAuth app (blank to skip):", "")).trim();
    if (typed === "") return print(HOW_TO);
    await storeClientId(typed, env);
    print(`✓ Linear client id kept in ${linearCredentialsPath({ env })} (mode 0600)`);
    await offerLogin({ wizard: prompter, env, print, login });
  } finally {
    if (!wizard) prompter.close();
  }
}
