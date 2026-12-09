// HU-5619 (ADR 0079): kj login linear / kj logout linear. The flow lives in board-linear; here only the
// real browser opener and the TTY prompt are wired in.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { loginLinear, logoutLinear } from "../../packages/board-linear/src/oauth-login.js";

/** The platform's URL opener, run with no shell: cmd.exe would cut the URL at its first `&`, so Windows uses rundll32. */
export function browserCommand(url, platform = process.platform) {
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { command: "xdg-open", args: [url] };
}

/** Detached and unreferenced, so kj never waits for the browser; a failed launch leaves the printed URL to open by hand. */
export function openInBrowser(url) {
  const { command, args } = browserCommand(url);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", reject).once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`))));
    child.unref();
  });
}

/** readline leaves the question pending when stdin ends (Ctrl+D, an empty file): that end is no answer, never an exit 0 unsigned. */
export async function askAtTty(question, { input = process.stdin, output = process.stderr } = {}) {
  const rl = createInterface({ input, output });
  const ended = new AbortController();
  rl.once("close", () => ended.abort());
  try {
    return await rl.question(question, { signal: ended.signal }).catch((err) => (ended.signal.aborted ? "" : Promise.reject(err)));
  } finally {
    rl.close();
  }
}

const fail = (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
};

export function registerLogin(program) {
  program.command("login").description("Sign kj in to a board service")
    .command("linear")
    .description("Sign kj in to Linear through the browser (OAuth PKCE); the token stays in the Karajan home, mode 0600")
    .option("--client-id <id>", "client id of your team's Linear OAuth app, kept in the Karajan home")
    .action(async ({ clientId }) => loginLinear({ clientId, openBrowser: openInBrowser, prompt: askAtTty }).catch(fail));
  program.command("logout").description("Sign kj out of a board service")
    .command("linear")
    .description("Delete the Linear sign-in stored in the Karajan home")
    .action(async () => logoutLinear().then(() => process.stdout.write("kj is signed out of Linear.\n"), fail));
}
