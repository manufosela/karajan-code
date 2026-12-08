#!/usr/bin/env node
// kj sentinel SessionStart hook (KJC-TSK-0918, ADR 0014), managed by `kj harden`.
// A compaction takes exactly what the agent needs most: the rules it read at the
// start. After a compaction or a resume, this gives them back, short, with the
// state of the session. A new session gets no rules: CLAUDE.md already brings them.
// Copied byte for byte into .karajan/harness; never fails a session (exit 0).
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { CARD, ROOT, branchOf, enterLane, load, pendingMoves } from "./sentinel-lib.mjs";
import { rulesDriftNotice } from "./sentinel-rules.mjs";

const RULES = [
  "1. Karajan gobierna y se le obedece: no cambies políticas, configuración de gates ni exclusiones para pasar un gate. Si uno parece injusto, díselo a tu usuario o usa kj report-issue.",
  "2. Card antes de código; rama desde origin/main; nunca se commitea en main.",
  "3. kj rag query antes de tocar código que no has consultado en esta sesión.",
  "4. El test que falla va primero; la suite nunca se deja en rojo.",
  "5. kj review --staged antes de cada commit: el veredicto va atado al diff exacto.",
  "6. PR atómica: un solo propósito; unas 150 líneas netas de código, 200 como máximo, y los tests aparte, hasta 400; mídela con kj pr-size y parte antes, no en el gate.",
  "7. Conventional Commits, cabecera de 100 caracteres como máximo y sin atribución a IA.",
  "8. Card sin terminar con PR mergeada: pártela antes de mergear; tras el merge, muévela con sus commits.",
  "9. Dentro del repo se escribe solo con Edit/Write; no hay escapes (ADR 0015): un gate que te para se obedece, y lo que es de tu usuario lo hace él en su terminal.",
];

// KJC-TSK-1867: every session start brings the HU Board up in the background (a teammate
// only shows in kj stage while their board runs). Never waited for, never fails the session;
// kj board start decides the rest. KJ_BOARD_AUTOSTART=off keeps it out.
const startBoard = () => {
  if (process.env.KJ_BOARD_AUTOSTART === "off") return;
  try {
    const child = spawn("kj", ["board", "start"], { cwd: ROOT, detached: true, stdio: "ignore" });
    child.on("error", () => { /* no kj: the session goes on */ });
    child.unref();
  } catch { /* never fails a session */ }
};

let raw = "";
process.stdin.on("data", (d) => { raw += d; });
process.stdin.on("end", () => {
  startBoard();
  try {
    const { session_id: sid = "default", source, cwd = null } = JSON.parse(raw || "{}");
    enterLane(load(), sid, cwd);
    // KJC-TSK-0949: an MD changed and its compiled rules fell behind. Said at
    // every start, a new session included: that one gets this line and nothing else.
    const drift = rulesDriftNotice({ root: ROOT, run: spawnSync });
    const lines = [];
    if (source === "compact" || source === "resume") {
      const branch = branchOf() || "?";
      const card = CARD.exec(branch)?.[0]?.toUpperCase() ?? "ninguna en la rama";
      const pending = pendingMoves(load().sessions?.[sid]).map((p) => `${p.card ?? "?"} (PR #${p.pr})`);
      const unmoved = pending.length ? "; cards mergeadas sin mover: " + pending.join(", ") : "";
      lines.push("Karajan (reglas que la compactación se lleva):", ...RULES, `Estado: rama ${branch}, card ${card}${unmoved}.`);
    }
    if (drift) lines.push(`Karajan: ${drift}`);
    // KJC-TSK-1205 (ADR 0030): integrity is checked when the session starts, not only
    // when a turn ends. Said first, to the agent and to the person; kj missing says nothing.
    const ver = spawnSync("kj", ["sentinel", "verify", "--json"], { cwd: ROOT, encoding: "utf8", timeout: 15000 });
    let alarm = null;
    if (!ver.error && ver.status !== 0 && ver.status !== null) {
      let what = ["?"];
      try { what = JSON.parse(ver.stdout).mismatched || what; } catch { /* unreadable: still tampered */ }
      alarm = `el supervisor está manipulado (${what.join(", ")}): restaura con kj harden y avisa a tu usuario antes de seguir.`;
      lines.unshift(`Karajan: ${alarm}`);
    }
    // KJC-TSK-0986 (HUM-F, ADR 0018): once per kj version, the invitation to
    // enroll the phone when none is; kj decides and remembers, the hook relays.
    const invite = spawnSync("kj", ["identity", "phone-invite"], { encoding: "utf8", timeout: 8000 });
    const inviteText = invite.status === 0 ? String(invite.stdout || "").trim() : "";
    if (inviteText) lines.push(`Karajan: ${inviteText}`);
    if (lines.length === 0) process.exit(0);
    process.stdout.write(JSON.stringify({ ...(alarm ? { systemMessage: `Karajan: ${alarm}` } : {}), hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } }));
  } catch { /* never fails a session */ }
  process.exit(0);
});
