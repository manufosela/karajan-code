// HU-5628: kj init asks which board holds the stories; github and linear turn on as kj hu backend does,
// and linear then runs the same client-id step.
import { readBoardConfig, setBoardBackend } from "../hu/board-config.js";
import { ensureLinearClientId } from "../hu/linear-client-id.js";

const BOARD_OPTIONS = [
  { value: "local", label: "local: the HU Board on this machine" },
  { value: "github", label: "github: GitHub Issues of this repo, shared with the team" },
  { value: "linear", label: "linear: a Linear team, shared with the team" },
];

const PERSONAL_BOARD = "  -> Board: personal mode, the shared board is a team file: turn it on from a team clone with kj hu backend";

/** The board the repo already uses goes first: the wizard's select returns it on a plain Enter. */
function boardOptions(current) {
  const first = BOARD_OPTIONS.find((o) => o.value === current) ?? { value: current, label: current };
  return [{ ...first, label: `${first.label} (current)` }, ...BOARD_OPTIONS.filter((o) => o.value !== current)];
}

/** An unreadable board.yml is said loudly and left as it is: init never writes over what it cannot read. */
async function currentBackend(projectDir, logger) {
  try {
    return (await readBoardConfig(projectDir)).backend;
  } catch (err) {
    logger.warn(`  ⚠ Board question skipped: ${err.message}. Fix it, or pick the board with kj hu backend`);
    return null;
  }
}

async function askLinearTeam(wizard) {
  const team = String(await wizard.input("Linear team key (e.g. ENG):", "")).trim();
  return team === "" ? undefined : team;
}

/** A board that cannot be turned on (no GitHub remote...) is said loudly; the current one stays. */
async function switchBoard({ wizard, logger, projectDir, backend, current }) {
  const team = backend === "linear" ? await askLinearTeam(wizard) : undefined;
  try {
    const r = await setBoardBackend({ projectDir, backend, team });
    logger.info(`  -> Board: ${backend}, commit ${r.file} in a PR so the whole team inherits it`);
    return true;
  } catch (err) {
    logger.warn(`  ⚠ The board stays ${current}, ${backend} could not be turned on: ${err.message}`);
    return false;
  }
}

/**
 * Keeping the current board leaves its file untouched (the team's key, label and states); any other choice is written, local too.
 * Personal mode (harden.personal) writes no team file, and a shared board is one: nothing is asked, only said.
 */
export async function askBoardBackend(wizard, logger, { projectDir = process.cwd(), personal = false } = {}) {
  if (personal) return logger.info(PERSONAL_BOARD);
  const current = await currentBackend(projectDir, logger);
  if (current === null) return;
  const backend = await wizard.select("Which board holds the stories? (Enter keeps the current one)", boardOptions(current));
  if (backend !== current && !(await switchBoard({ wizard, logger, projectDir, backend, current }))) return;
  if (backend === "linear") await ensureLinearClientId({ wizard, print: (line) => logger.info(line) });
}
