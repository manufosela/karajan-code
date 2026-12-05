// KJC-TSK-0734 PL-B — el PRETOOL delega en el motor: con policy.yml
// presente, kj policy eval --strict decide (exit 2 = deny, contrato PL-A).
// class=security no tiene escape; exit 1 (policy invalida) falla ABIERTO
// aqui (bloquear toda tool call por un typo seria un DoS de la sesion — el
// gate de commit falla cerrado); sin policy.yml no se paga el spawn.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { pinSentinelLanguage } from "./_sentinel-lang.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { markCardsTaken } from "./_taken-cards.js";

let dir, gate, statePath;
const run = (script, payload, env = {}) =>
  spawnSync("node", [script], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
const editTool = (file) => ({ session_id: "s1", tool_name: "Edit", tool_input: { file_path: file } });
const state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));

const fakeKj = (body) => {
  const bin = path.join(dir, "fakebin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
};
const DENY = '{"decision":"deny","rule_id":"roles.coder.write.deny","enforcement":"deny","reason":"src/a.js esta denegado"}';
const DENY_SEC = '{"decision":"deny","rule_id":"defaults.supervisor.write","enforcement":"deny","class":"security","reason":"nombra ficheros del supervisor"}';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentpol-"));
  execSync(
    "git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/KJC-TSK-0001-demo",
    { cwd: dir },
  );
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
  statePath = path.join(dir, ".karajan", "harness", "sentinel-state.json");
  fs.writeFileSync(path.join(dir, ".karajan", "policy.yml"), "version: 1\n");
  // The rag-first gate (its own suite) is satisfied by a ledger that already
  // covers src/: an escape here would add a `kj policy seal` call and clobber
  // the fake kj's captured arguments.
  fs.writeFileSync(statePath, JSON.stringify({ sessions: { s1: { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0, rag_hits: ["src/a.js"], rag_queries: [{ ts: 0, text: "q", hits: ["src/a.js"] }] } } }));
  markCardsTaken(dir, ["KJC-TSK-0001"]);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

pinSentinelLanguage("es");

describe("pretooluse delega en kj policy eval --strict (PL-B)", () => {
  it("deny del motor bloquea la tool call con la regla en el mensaje", () => {
    const env = fakeKj(`echo '${DENY}'; exit 2`);
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), env);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/roles\.coder\.write\.deny/);
  });

  it("ADR 0015: KJ_ALLOW_POLICY=1 ya no exime un deny NO-security; el mensaje nombra el cauce", () => {
    const env = fakeKj(`echo '${DENY}'; exit 2`);
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), { ...env, KJ_ALLOW_POLICY: "1" });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/policy\.yml por PR/);
    expect(res.stderr).not.toContain("KJ_ALLOW");
  });

  it("class=security NO tiene escape — ni con KJ_ALLOW_POLICY", () => {
    const env = fakeKj(`echo '${DENY_SEC}'; exit 2`);
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), { ...env, KJ_ALLOW_POLICY: "1" });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/security/);
  });

  it("un Bash mutador tambien pasa por el motor", () => {
    const env = fakeKj(`echo '${DENY}'; exit 2`);
    const res = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "touch x.js" } }, env);
    expect(res.status).toBe(2);
  });

  it("kj inejecutable con policy declarada = deny nombrando la red caida (catch de codex, doctrina BUG-0095)", () => {
    // Un kj que muere por señal deja spawnSync con status null — el mismo
    // resultado observable que un binario ausente o roto en mitad del PATH.
    const env = fakeKj("kill -9 $$");
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), env);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/kj no es ejecutable/);
  });

  it("exit 1 (evaluacion fallida) = fail CLOSED con remedio y sin escape (ADR 0015)", () => {
    const env = fakeKj(`echo 'policy.yml invalida'; exit 1`);
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), env);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/kj policy check/);
    expect(res.stderr).not.toContain("KJ_ALLOW");
    expect(run(gate, editTool(path.join(dir, "src", "a.js")), { ...env, KJ_ALLOW_POLICY: "1" }).status).toBe(2);
  });

  // KJC-BUG-0207: con kj linkado al arbol, un error de sintaxis transitorio en
  // src/ hacia que policy eval fallara, el gate denegaba por defecto y la sesion
  // se quedaba sin Edit, sin Write y sin Bash, o sea sin con que arreglarlo. Un
  // kj que no arranca no es una violacion de policy.
  it("kj que NO ARRANCA: solo se permite editar el fichero que lo rompe", () => {
    const brokenFile = path.join(dir, "src", "roto.js");
    const env = fakeKj("echo '" + brokenFile + ":124' >&2; echo 'SyntaxError: Unexpected token *' >&2; exit 1");
    const repair = run(gate, editTool(brokenFile), env);
    expect(repair.status).toBe(0);
    expect(repair.stderr).toMatch(/kj no arranca/);
    expect(repair.stderr).toMatch(/solo se permite arreglar ESE fichero/);
    // Y NO gasta el escape humano: no hay nada que eximir.
    expect(fs.existsSync(statePath) ? (state().escape_events ?? []) : []).toHaveLength(0);
  });

  it("localiza el fichero tambien cuando Node lo nombra como file:/// (catch de la review)", () => {
    const brokenFile = path.join(dir, "src", "roto.mjs");
    const env = fakeKj("echo 'file://" + brokenFile + ":124' >&2; echo 'SyntaxError: Unexpected token *' >&2; exit 1");
    expect(run(gate, editTool(brokenFile), env).status).toBe(0);
    expect(run(gate, editTool(path.join(dir, "src", "a.js")), env).status).toBe(2);
  });

  it("kj roto NO abre el gate para lo demas: seria un bypass a la carta (catch de la review)", () => {
    const brokenFile = path.join(dir, "src", "roto.js");
    const env = fakeKj("echo '" + brokenFile + ":124' >&2; echo 'SyntaxError: Unexpected token *' >&2; exit 1");
    const other = run(gate, editTool(path.join(dir, "src", "a.js")), env);
    expect(other.status).toBe(2);
    expect(other.stderr).toMatch(/NADA MÁS pasa/);
    expect(other.stderr).toMatch(/roto\.js/);
    // Un Bash tampoco: un comando no se puede acotar a un fichero.
    expect(run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "touch x.js" } }, env).status).toBe(2);
  });

  it("el rol que actua viaja: KJ_POLICY_ROLE=reviewer llega como --role reviewer (PL-C)", () => {
    const argsFile = path.join(dir, "kj-args.txt");
    const env = fakeKj(`echo "$@" > ${argsFile}; exit 0`);
    run(gate, editTool(path.join(dir, "src", "a.js")), { ...env, KJ_POLICY_ROLE: "reviewer" });
    expect(fs.readFileSync(argsFile, "utf8")).toContain("--role reviewer");
  });

  it("sin policy.yml no se consulta el motor (cero spawn, cero coste)", () => {
    fs.rmSync(path.join(dir, ".karajan", "policy.yml"));
    const env = fakeKj(`echo '${DENY}'; exit 2`);
    const res = run(gate, editTool(path.join(dir, "src", "a.js")), env);
    expect(res.status).toBe(0);
  });
});
