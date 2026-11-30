// HU-5181: in pre-push a test tool that is not there is a notice, as in lint; a failing test still
// refuses the push. Only the cmds that render the hooks are wrapped, never the detected command.
import { join } from "node:path";
import { IN_DOCKER, makefileRunsInDocker } from "./makefile-targets.js";
import { toolOf } from "./root-steps.js";

const PYTEST = /^(?:(?:uv|poetry) run )?pytest(?:\s|$)/;
const NO_TESTS = "[ $? -eq 5 ] && echo 'kj harden: tests skipped: pytest collected no tests'"; // pytest's exit 5

const skip = (why) => `echo 'kj harden: tests skipped: ${why}'`;

/** One line of POSIX sh, safe before ` || { ... }`: skips with a notice what cannot run here. */
export function tolerantTest(cmd, { docker = false } = {}) {
  const tool = toolOf(cmd);
  const missing = [
    ...(tool ? [[`! command -v ${tool} >/dev/null 2>&1`, `${tool} not found`]] : []),
    ...(docker || IN_DOCKER.test(cmd) ? [["! docker info >/dev/null 2>&1", "docker is not running"]] : []),
  ];
  if (missing.length === 0) return cmd;
  const run = PYTEST.test(cmd) ? `${cmd} || { ${NO_TESTS}; }` : cmd;
  const guards = missing.map(([condition, why]) => `${condition}; then ${skip(why)};`).join(" elif ");
  return `if ${guards} else ${run}; fi`;
}

/** The cmds the hooks are rendered with: each detected test made tolerant; a pinned one stays as written. */
export function hookTestCommands(projectDir, cmds, pinned = {}) {
  if (pinned.test) return cmds;
  const wrap = (dir, test) => tolerantTest(test, { docker: test.startsWith("make ") && makefileRunsInDocker(dir) });
  const roots = cmds.roots?.map((r) => (r.test ? { ...r, test: wrap(join(projectDir, r.dir), r.test) } : r));
  return { ...cmds, ...(cmds.test ? { test: wrap(projectDir, cmds.test) } : {}), ...(roots ? { roots } : {}) };
}
