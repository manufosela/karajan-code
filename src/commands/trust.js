// HU-5244: `kj trust` shows what this repo's config makes kj run or contact; approving it is a human act.
import { createHash } from "node:crypto";
import { loadProjectLayer } from "../config/loader.js";
import { signAct } from "../harden/act-sign.js";
import { humanActOf } from "../harden/human-act.js";
import { sensitiveOf } from "../trust/sensitive.js";
import { approveTrust, revokeTrust, trustState } from "../trust/store.js";

// The repo writes these: JSON.stringify leaves DEL, C1 and bidi controls raw, which can repaint the terminal.
const printable = (text) => text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => String.raw`\u` + c.codePointAt(0).toString(16).padStart(4, "0"));
const shownValue = (value, cut) => {
  const json = printable(JSON.stringify(value));
  return cut && json.length > 200 ? `${json.slice(0, 200)}... (cut, ${json.length} characters)` : json;
};
// `cut` only for looking: what is approved is shown whole, or a command behind long padding would pass unseen.
const listing = (projectConfig, { cut }) => {
  const lines = sensitiveOf(projectConfig).map(({ key, value }) => `${printable(JSON.stringify(key).slice(1, -1))}: ${shownValue(value, cut)}`);
  return lines.length ? lines.join("\n") : "Nothing sensitive: this repo's config makes kj run no command and contact no other host.";
};

// ADR 0018: refused to an agent session, shown, confirmed by the person, then signed at the level in force.
async function approve({ projectDir, projectConfig, home, kjVersion, deps, print }) {
  const act = humanActOf("trust-approve");
  act.refuse({ env: deps.env, tty: deps.ttyHuman, ancestry: deps.ancestry });
  const shown = listing(projectConfig, { cut: false });
  print(shown);
  act.confirm(deps.confirm);
  const file = ".karajan/kj.config.yml";
  await signAct("trust-approve", {
    projectDir, home, kjVersion, deps, logger: { warn: print, info: print },
    files: [{ file, sha256: createHash("sha256").update(shown).digest("hex") }],
    changes: [{ file, status: "modified", summary: "sensitive keys to trust", diff: shown, truncated: false }],
  });
  await approveTrust({ projectDir, projectConfig, home });
  print("✓ approved: trusted until one of these values changes");
}

export async function trustCommand({ flags = {}, projectDir = process.cwd(), home, kjVersion = "unknown", deps = {}, print = console.log }) {
  if (flags.approve && flags.revoke) throw new Error("kj trust: --approve or --revoke, one at a time");
  if (flags.revoke) {
    await revokeTrust({ projectDir, home });
    print("✓ revoked: this repo's config is no longer trusted");
    return { state: "untrusted" };
  }
  // Read once: what is shown and what is approved are the same values.
  const projectConfig = await loadProjectLayer(projectDir);
  const state = await trustState({ projectDir, projectConfig, home });
  if (flags.approve && state !== "nothing-sensitive") {
    await approve({ projectDir, projectConfig, home, kjVersion, deps, print });
    return { state: "trusted" };
  }
  print(`State: ${state}\n${listing(projectConfig, { cut: true })}`);
  return { state };
}
