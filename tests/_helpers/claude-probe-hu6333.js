import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { CLAUDE_NEWEST } from "./claude-newest.js";
import { removeFolder } from "./remove-folder.js";

export const candidates = (id) => {
  const match = id.match(/^(.*)-(\d+)-(\d+)$/);
  return [`${match[1]}-${match[2]}-${Number(match[3]) + 1}`, `${match[1]}-${Number(match[2]) + 1}`, `${match[1]}-${Number(match[2]) + 1}-0`];
};
export const makeProbe = (mode = "missing") => {
  const root = mkdtempSync(join(tmpdir(), "kj-probe-"));
  const home = join(root, "home"), bin = join(root, "bin"), log = join(root, "calls");
  mkdirSync(home); mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh
model=""
prev=""
for arg in "$@"; do
  [ "$prev" = "--model" ] && model="$arg"
  prev="$arg"
done
if IFS= read -r line; then input=data; else input=closed; fi
printf '%s|%s|%s|%s|%s\\n' "$model" "$PWD" "\${CLAUDECODE-unset}" "$*" "$input" >> "$MARKER_LOG"
if [ "$MARKER_SLEEP" = 1 ] && mkdir "$MARKER_LOG.sleep" 2>/dev/null; then sleep 5; fi
case "$MARKER_MODE:$model" in
  network:*${candidates(CLAUDE_NEWEST.opus)[0]}) echo 'network error'; exit 1 ;;
  auth:*${candidates(CLAUDE_NEWEST.opus)[0]}) echo 'Invalid API key'; exit 1 ;;
  quota:*${candidates(CLAUDE_NEWEST.opus)[0]}) echo 'usage limit'; exit 1 ;;
  invalid:*${candidates(CLAUDE_NEWEST.opus)[0]}) echo 'not json'; exit 1 ;;
  stderr-missing:*${candidates(CLAUDE_NEWEST.opus)[0]}) printf '[claude-code:unrecognized_model] {"model":"x"}\n{"is_error":true,"result":"It may not exist or you may not have access to it"}' >&2; exit 1 ;;
  stderr-offered:*${candidates(CLAUDE_NEWEST.opus)[0]}) printf '{"is_error":false,"modelUsage":{"%s":{}}}' "$model" >&2; exit 0 ;;
  offered:*${candidates(CLAUDE_NEWEST.opus)[0]}) printf '{"is_error":false,"modelUsage":{"%s":{}}}' "$model"; exit 0 ;;
  alias:*${candidates(CLAUDE_NEWEST.opus)[0]}) echo '{"is_error":false,"modelUsage":{"claude-opus-other":{}}}'; exit 0 ;;
esac
printf '{"is_error":true,"api_error_status":404,"modelUsage":{},"result":"It may not exist or you may not have access to it"}'
exit 1
`, { mode: 0o755 });
  const env = { ...process.env, HOME: root, KARAJAN_HOME: home, PATH: `${bin}:${process.env.PATH}`, MARKER_LOG: log, MARKER_MODE: mode, NO_COLOR: "1", CLAUDECODE: "MARKER_PARENT_HU6333" };
  delete env.KJ_HOME; delete env.KJ_NO_UPDATE_CHECK; delete env.CI; delete env.VITEST;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ latest: "0.0.1", checkedAt: Date.now() }));
  writeFileSync(join(home, "node-reminder.json"), JSON.stringify({ shownAt: Date.now() }));
  writeFileSync(join(home, "models-notice.json"), JSON.stringify({ shownAt: Date.now() }));
  const run = (args, extra = {}) => spawnSync(process.execPath, [resolve("bin/kj.js"), ...args], { cwd: root, env: { ...env, ...extra }, encoding: "utf8", timeout: 15000 });
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  const files = (dir = home) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
  const records = () => files().filter((f) => !/update-check|node-reminder|models-notice/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  const wait = async (count = 1, ms = 20000) => { const end = Date.now() + ms; while (calls().length < count && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return calls(); };
  return { root, home, bin, log, env, run, calls, records, wait, cleanup: () => removeFolder(root) };
};
