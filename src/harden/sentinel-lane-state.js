/**
 * HU-3474 — the Sentinel state as `kj review` sees it from a lane.
 * A session that entered a lane through EnterWorktree keeps the host's project
 * dir on the MAIN tree, so the hooks write the state there (ADR 0034: one file
 * per repo, `sessions[sid].lanes[<top>]`). This reads that file for the lane,
 * narrowed to the sessions that belong to THIS lane, joined with the lane's own
 * harness state (where kj code's coder writes), whose entries win. The
 * Sentinel's layout is not changed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const STATE_PARTS = [".karajan", "harness", "sentinel-state.json"];
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const git = (dir, ...args) => {
  try { return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
};
/** Sessions whose presence mark (git common dir, written by the Sentinel) says they work in lane `top`. */
const sessionsMarkedIn = (common, top) => {
  try {
    return readdirSync(path.join(common, "kj-lanes")).filter((f) => f.startsWith("session-"))
      .map((f) => readJson(path.join(common, "kj-lanes", f))).filter((m) => m?.lane === top && m.sid).map((m) => m.sid);
  } catch { return []; }
};
/** [toplevel, git common dir] of `projectDir`, both absolute ("" when git cannot answer). */
const whereIs = (projectDir) => git(projectDir, "rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir").split("\n");
/**
 * @param {string} projectDir
 * @returns {object|null} the state (`{sessions}`) of that dir; for a lane without its own state, only this lane's sessions.
 */
export function readLaneSentinelState(projectDir) {
  const [top = "", common = ""] = whereIs(projectDir);
  const own = readJson(path.join(top || projectDir, ...STATE_PARTS));
  if (!top || !common) return own;
  const mainTop = path.dirname(common);
  if (mainTop === top) return own;
  const main = readJson(path.join(mainTop, ...STATE_PARTS));
  const marked = new Set(sessionsMarkedIn(common, top));
  const belongs = ([sid, s]) => marked.has(sid) || Boolean(s?.lanes?.[top]);
  const mainSessions = Object.fromEntries(Object.entries(main?.sessions ?? {}).filter(belongs));
  // HU-6043: a marked session with no entry here may keep its record in another worktree's file.
  const missing = [...marked].filter((sid) => !own?.sessions?.[sid]);
  const others = missing.length ? sessionsOfOtherWorktrees(top, mainTop, missing, mainSessions) : { sessions: {}, records: [] };
  const joined = { ...mainSessions, ...others.sessions };
  const records = others.records.length ? { records: others.records } : {};
  // KJC-BUG-0552: kj code's coder writes the lane's own state and the orchestrator that entered the
  // lane is recorded in the main tree: both are this lane's sessions. The lane's own entry wins.
  if (own) return { ...own, ...records, sessions: { ...joined, ...own.sessions } };
  if (!main && !others.records.length) return own;
  return { ...main, ...records, sessions: joined };
}

/** Entries of the `wanted` sessions kept in the other worktrees' files; the latest `at` wins (also over `known`). */
function sessionsOfOtherWorktrees(top, mainTop, wanted, known) {
  const skip = new Set([top, mainTop]);
  const listed = git(top, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));
  const sessions = {};
  const fileOf = new Map(); // each session's file: a later `at` in another one replaces it
  for (const dir of listed.map((l) => l.slice(9)).filter((d) => !skip.has(d))) {
    const file = path.join(dir, ...STATE_PARTS);
    const found = readJson(file)?.sessions ?? {};
    for (const sid of wanted.filter((w) => found[w])) {
      const best = sessions[sid] ?? known[sid];
      if (best && (best.at ?? 0) >= (found[sid].at ?? 0)) continue;
      sessions[sid] = found[sid];
      fileOf.set(sid, file);
    }
  }
  return { sessions, records: [...new Set(fileOf.values())] };
}

/**
 * HU-6062: the file `readLaneSentinelState` takes this session from: the lane's own, else the main tree's
 * or, for a session marked in the lane, the other worktree's with the latest `at`. null when none holds it.
 */
function fileHolding(projectDir, sessionId) {
  const [top = "", common = ""] = whereIs(projectDir);
  const own = path.join(top || projectDir, ...STATE_PARTS);
  if (!top || !common || readJson(own)?.sessions?.[sessionId]) return own;
  const mainTop = path.dirname(common);
  if (mainTop === top) return own;
  const mainFile = path.join(mainTop, ...STATE_PARTS);
  const held = readJson(mainFile)?.sessions?.[sessionId];
  if (sessionsMarkedIn(common, top).includes(sessionId)) {
    const { records } = sessionsOfOtherWorktrees(top, mainTop, [sessionId], held ? { [sessionId]: held } : {});
    if (records.length) return records[0]; // one session wanted, so one file: the one it was taken from
  }
  return held ? mainFile : null;
}

/**
 * KJC-BUG-0548: drop pending board moves of one session, in the file that holds that session
 * (the lane's own if it is there, else the main tree's), re-read whole so no other session's state is lost.
 * @returns {boolean} whether the file was rewritten
 */
export function prunePendingMoves(projectDir, sessionId, cards) {
  const file = fileHolding(projectDir, sessionId);
  const state = file && readJson(file);
  const s = state?.sessions?.[sessionId];
  if (!Array.isArray(s?.pending_moves)) return false;
  const drop = new Set(cards);
  s.pending_moves = s.pending_moves.filter((p) => !drop.has(String(p.card ?? "").toUpperCase()));
  replaceState(file, state);
  return true;
}

// Atomic replace, so a reader never sees half a file. The hooks write this file the same
// unlocked way; a concurrent write that brings a pruned entry back is pruned again on the
// next prune (it is idempotent), and the gate keeps failing closed meanwhile.
const replaceState = (file, state) => {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, file);
};

/**
 * HU-4003: `kj worktree done` retires every session's record of the lane (`sessions[sid].lanes[top]`,
 * its edited lists with it) in the main tree's file, re-read whole so no other lane or session is lost.
 * @param {string} mainDir the main checkout
 * @param {string[]} tops the lane's toplevel, as written and canonical
 * @returns {boolean} whether the file was rewritten
 */
export function pruneLaneRecord(mainDir, tops) {
  const file = path.join(mainDir, ...STATE_PARTS);
  const state = readJson(file);
  let pruned = false;
  for (const s of Object.values(state?.sessions ?? {})) {
    for (const top of tops) {
      if (s?.lanes && Object.hasOwn(s.lanes, top)) { delete s.lanes[top]; pruned = true; }
    }
  }
  if (pruned) replaceState(file, state);
  return pruned;
}
