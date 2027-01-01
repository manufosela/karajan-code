/**
 * HU-5147: a scenario project shaped like a real stack's repo, its tools faked on the PATH so each
 * call is logged and none is real. See tests/scenarios/README.md to add a stack.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeScenarioProject } from "./scenario-project.js";

const FAKE_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-tool.js");
const DOCKER = ["docker", "docker-compose"];
const HOST_PHP = ["php", "composer"];
const VENDOR_PHP = ["pint", "php-cs-fixer", "phpstan", "phpunit"].map((tool) => `vendor/bin/${tool}`);
// No network: whatever kj would fetch fails at once, as on a machine that is offline. Only the scenario's own fake server answers.
const OFFLINE = `data:text/javascript,${encodeURIComponent('const real = globalThis.fetch; globalThis.fetch = async (url, options) => { const own = process.env.KJ_FAKE_ORIGIN; if (own && String(url).startsWith(own + "/")) return real(url, options); throw new Error("offline scenario"); };')}`;

function write(dir, file, text, options) {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, options);
}

function addFakes(dir, names) {
  for (const name of names) write(dir, name, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TOOL}" "${name}" "$@"\n`, { mode: 0o755 });
}

/** The project's own environment: offline, the fakes' log, and none of the machine's git config. */
function isolate(env, log) {
  Object.assign(env, {
    KJ_FAKE_LOG: log,
    KJ_NO_CONTRACT_REVIEW: "1", // a real reviewer is the network
    GIT_CONFIG_GLOBAL: "/dev/null",
    NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${OFFLINE}`].filter(Boolean).join(" "),
  });
}

/** @param {{files: Record<string, string>, tools?: string[]}} opts files by path from the repo root; tools: more fakes */
export function makeStackProject({ files, tools = [] }) {
  const p = makeScenarioProject({ prefix: "kj-stack-", fakeSonar: false });
  const log = path.join(p.root, "fake-tools.log");
  isolate(p.env, log);
  addFakes(path.join(p.root, "bin"), [...DOCKER, ...HOST_PHP, ...tools]);
  if (files["composer.json"]) addFakes(p.dir, VENDOR_PHP);
  if (!files["package.json"]) p.git("rm", "-q", "package.json"); // not a JavaScript stack
  for (const [file, text] of Object.entries(files)) write(p.dir, file, text);
  p.git("add", "-A");
  p.git("commit", "-q", "-m", "chore: stack");

  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 180_000 });
    return { status: r.status, output: `${r.error ?? ""}${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  return {
    ...p,
    read: (file) => fs.readFileSync(path.join(p.dir, file), "utf8"),
    write: (file, text) => write(p.dir, file, text),
    run,
    harden: () => run("kj", ["harden"]),
    commit: (msg) => {
      p.git("add", "-A");
      return run("git", ["commit", "-m", msg]);
    },
    /** The fake tool calls since the project was made, or since clearCalls(). */
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    clearCalls: () => fs.rmSync(log, { force: true }),
  };
}
