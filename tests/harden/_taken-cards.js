// KJC-TSK-1887 (ADR 0073): the Sentinel takes a branch's card on the first code edit of a session.
// Suites about other gates start with the card already taken in that session, so they do not
// depend on a board (or on the kj installed on the machine) to answer kj hu take.
import fs from "node:fs";
import path from "node:path";

export function markCardsTaken(dir, cards, sessions = ["s1"]) {
  const statePath = path.join(dir, ".karajan", "harness", "sentinel-state.json");
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : {};
  state.sessions ??= {};
  for (const sid of sessions) {
    const s = (state.sessions[sid] ??= {});
    s.taken = { ...s.taken, ...Object.fromEntries(cards.map((card) => [card, 1])) };
  }
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state));
}
