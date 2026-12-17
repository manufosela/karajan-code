/**
 * `kj tournament` (KJC-TSK-0723, TOR-A) — fan the SAME task out to N coders
 * in N isolated worktree lanes and collect the evidence. The deterministic
 * scoreboard (TOR-B) and the governed judgement/merge (TOR-C) build on the
 * artifacts this command leaves under .kj/tournaments/<id>/.
 */
import path from "node:path";
import { runTournament } from "../tournament/run.js";
import { scoreTournament } from "../tournament/scoreboard.js";
import { judgeTournament } from "../tournament/judge.js";
import { crownWinner } from "../tournament/crown.js";
import { runDesignComparison } from "../tournament/design.js";

// The id feeds a path — same traversal class codex caught in TOR-A's coder
// names: strict slug, no separators, before any filesystem use.
function tournamentDirFor(config, rawId) {
  const id = String(rawId);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(id)) {
    throw new Error(`tournament: id inválido "${id}" — usa el id que imprimió el torneo (p. ej. tor-abc123)`);
  }
  return path.join(config?.projectDir || process.cwd(), ".kj", "tournaments", id);
}

// TOR-C: `--judge <id>` ranks the finalists.
async function judgeAction({ config, logger, flags, judgeTournamentFn }) {
  const judgement = await judgeTournamentFn({ tournamentDir: tournamentDirFor(config, flags.judge), config, logger });
  if (flags.json) logger?.info?.(JSON.stringify(judgement));
  else logger?.info?.(`  siguiente: kj tournament --crown ${flags.judge}${judgement.escalated ? " (ganador vía solomon)" : ""}`);
  return judgement;
}

// TOR-C: `--crown <id>` commits the winner through the real gate in its lane.
async function crownAction({ config, logger, flags, crownWinnerFn }) {
  const crown = await crownWinnerFn({
    tournamentDir: tournamentDirFor(config, flags.crown), config, logger, cardRef: flags.card || null,
  });
  if (flags.json) logger?.info?.(JSON.stringify(crown));
  return crown;
}

function scoreboardRow(r) {
  if (!r.finalist) return `  ${r.coder.padEnd(10)} eliminado (${r.eliminated_by})`;
  const mut = typeof r.mutation?.score === "number" ? `${r.mutation.score}%` : "n/a";
  return `  ${r.coder.padEnd(10)} FINALISTA  loc:${String(r.loc.net).padStart(5)}  tests:${r.loc.testsTouched}  mutation:${mut}`;
}

// TOR-B: `--score <id>` scores an EXISTING tournament from its artifacts.
async function scoreAction({ config, logger, flags, scoreTournamentFn }) {
  const board = await scoreTournamentFn({ tournamentDir: tournamentDirFor(config, flags.score) });
  if (flags.json) logger?.info?.(JSON.stringify(board));
  else printScoreboard(board, logger);
  return board;
}

function printScoreboard(board, logger) {
  logger?.info?.(`scoreboard ${board.id} — regla: ${board.rule}`);
  for (const r of board.rows) logger?.info?.(scoreboardRow(r));
  logger?.info?.(`  ranking: ${board.ranking.join(" > ") || "(sin finalistas)"}`);
}

// The first of --judge, --crown, --score that is set wins, in that order.
const ID_ACTIONS = [["judge", judgeAction], ["crown", crownAction], ["score", scoreAction]];

export async function tournamentCommand({
  task, config, logger = console, flags = {},
  runTournamentFn = runTournament, scoreTournamentFn = scoreTournament,
  judgeTournamentFn = judgeTournament, crownWinnerFn = crownWinner, designFn = runDesignComparison,
}) {
  if (flags.design) return designFn({ config, logger, flags }); // HU-5805: opt-in, compares designs and implements nothing
  const idAction = ID_ACTIONS.find(([flag]) => flags[flag]);
  if (idAction) return idAction[1]({ config, logger, flags, scoreTournamentFn, judgeTournamentFn, crownWinnerFn });

  if (!task || !String(task).trim()) {
    throw new Error("tournament: falta la tarea — kj tournament \"<tarea>\" --coders claude,codex");
  }
  const coders = String(flags.coders || "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  if (coders.length < 2) {
    throw new Error("tournament: hacen falta al menos 2 en --coders — p. ej. --coders claude,codex,agy (con uno no hay torneo)");
  }

  const res = await runTournamentFn({ task, coders, config, logger });
  printRunSummary(res, logger);
  return res;
}

function printRunSummary(res, logger) {
  const completed = res.lanes.filter((l) => l.status === "completed");
  const green = completed.filter((l) => l.suite?.ok);
  logger?.info?.("");
  logger?.info?.(`torneo ${res.id}: ${completed.length}/${res.lanes.length} carriles completados, ${green.length} con suite verde`);
  logger?.info?.(`  evidencia: ${res.dir}`);
  logger?.info?.("  siguiente: el scoreboard determinista (TOR-B) puntuará los carriles; de momento compara los diff.patch a mano.");
}
