// HU-5181: in pre-push a test tool that is not there is a notice, as in lint; a failing test still
// refuses the push. Only the cmds that render the hooks are wrapped, never the detected command.
import { toolOf } from "./root-steps.js";

const PYTEST = /^(?:(?:uv|poetry) run )?pytest(?:\s|$)/;
const NO_TESTS = "[ $? -eq 5 ] && echo 'kj harden: tests skipped: pytest collected no tests'"; // pytest's exit 5

/** One line of POSIX sh, safe before ` || { ... }`: skips with a notice a test tool that is not there. */
export function tolerantTest(cmd) {
  const tool = toolOf(cmd);
  if (!tool) return cmd;
  const run = PYTEST.test(cmd) ? `${cmd} || { ${NO_TESTS}; }` : cmd;
  return `if ! command -v ${tool} >/dev/null 2>&1; then echo 'kj harden: tests skipped: ${tool} not found'; else ${run}; fi`;
}

/** The cmds the hooks are rendered with: each detected test made tolerant; a pinned one stays as written. */
export function hookTestCommands(cmds, pinned = {}) {
  if (pinned.test) return cmds;
  const roots = cmds.roots?.map((r) => (r.test ? { ...r, test: tolerantTest(r.test) } : r));
  return { ...cmds, ...(cmds.test ? { test: tolerantTest(cmds.test) } : {}), ...(roots ? { roots } : {}) };
}
