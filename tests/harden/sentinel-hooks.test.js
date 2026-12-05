// KJC-TSK-0713 SEN-A — the Sentinel: per-session method state (PostToolUse)
// plus a Stop hook that BLOCKS ending the turn while violations are open.
// Tests run the REAL scripts through the hooks protocol (JSON on stdin,
// exit 2 = block), inside a throwaway git repo.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { declareTestIdentity } from "./_test-identity.js";
import { wireLegacy } from "./_legacy-wiring.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { markCardsTaken } from "./_taken-cards.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";

pinSentinelLanguage("es");

let dir, postScript, stopScript, statePath, idEnv, treeKjBin;
beforeAll(() => {
  treeKjBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-tree-bin-"));
  const kj = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
  fs.writeFileSync(path.join(treeKjBin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${kj}" "$@"\n`, { mode: 0o755 });
});
afterAll(() => fs.rmSync(treeKjBin, { recursive: true, force: true }));
// A suite run from a runner's subprocess (kj code) inherits KJ_POLICY_ROLE: hosts here must not.
const hostEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "KJ_POLICY_ROLE"));
const run = (script, payload, env = {}) =>
  spawnSync("node", [script], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    // The clone declares the identity the session runs as (no escape, ADR 0015).
    // rag-first has its own suite (sentinel-rag-gate.test.js): here the state
    // is an empty index, where that gate stands down.
    env: { ...hostEnv(), ...idEnv, ...env },
  });
const editTool = (file, session = "s1") => ({ session_id: session, tool_name: "Edit", tool_input: { file_path: file } });
const state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentinel-"));
  execSync(
    "git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/KJC-TSK-0001-demo",
    { cwd: dir },
  );
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  // The stop guard runs kj sentinel verify: this tree's kj, never the linked one, whose wiring
  // may be older than the one this tree installs (KJC-TSK-1888 widened a matcher).
  idEnv = { ...declareTestIdentity(dir), PATH: `${treeKjBin}${path.delimiter}${process.env.PATH}` };
  postScript = path.join(dir, ".karajan", "harness", "posttooluse.mjs");
  stopScript = path.join(dir, ".karajan", "harness", "stop.mjs");
  statePath = path.join(dir, ".karajan", "harness", "sentinel-state.json");
  fs.writeFileSync(statePath, JSON.stringify({ sessions: { s1: { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0, rag_index_empty: true } } }));
  markCardsTaken(dir, ["KJC-TSK-0001", "KJC-TSK-0002"], ["s1", "s2"]);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("posttooluse script (state writer)", () => {
  it("records source edits and test edits separately, per session", () => {
    expect(run(postScript, editTool(path.join(dir, "src", "a.js"))).status).toBe(0);
    expect(run(postScript, editTool(path.join(dir, "tests", "a.test.js"))).status).toBe(0);
    expect(run(postScript, editTool(path.join(dir, "README.md"))).status).toBe(0);
    const s = state().sessions.s1;
    expect(s.edited_sources).toEqual(["src/a.js"]);
    expect(s.edited_tests).toEqual(["tests/a.test.js"]);
  });

  it("INF-A (KJC-TSK-0758): la infra ES fuente — .tf/.yaml/.sh/Dockerfile van al bucket de sources y *_test.* al de tests", () => {
    run(postScript, editTool(path.join(dir, "main.tf")));
    run(postScript, editTool(path.join(dir, "k8s", "deploy.yaml")));
    run(postScript, editTool(path.join(dir, "up.sh")));
    run(postScript, editTool(path.join(dir, "Dockerfile")));
    run(postScript, editTool(path.join(dir, "modules", "vpc_test.go")));
    const s = state().sessions.s1;
    expect(s.edited_sources).toEqual(["main.tf", "k8s/deploy.yaml", "up.sh", "Dockerfile"]);
    expect(s.edited_tests).toEqual(["modules/vpc_test.go"]);
  });

  it("never crashes on garbage input", () => {
    expect(run(postScript, "not-json").status).toBe(0);
  });
});

describe("stop script (turn cannot end red)", () => {
  it("blocks when sources were edited without touching a single test, then passes once a test is touched", () => {
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    const blocked = run(stopScript, { session_id: "s1" });
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/test/i);
    run(postScript, editTool(path.join(dir, "tests", "a.test.js")));
    expect(run(stopScript, { session_id: "s1" }).status).toBe(0);
  });

  // KJC-BUG-0279 (#1981): the method governs the repo. A script the agent writes
  // in its scratch directory, outside the root, is not one of the project's sources.
  it("a file written outside the repository is not a source: not recorded, not judged", () => {
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kj-scratch-")), "probe.mjs");
    expect(run(postScript, editTool(outside)).status).toBe(0);
    run(postScript, editTool(path.join(dir, "..generated.js"))); // two leading dots are a name, not a climb
    expect(state().sessions.s1.edited_sources).toEqual(["..generated.js"]);
    fs.writeFileSync(statePath, JSON.stringify({ sessions: { s1: { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0, rag_index_empty: true } } }));
    execSync("git checkout -q main", { cwd: dir });
    const gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
    expect(run(gate, { session_id: "s1", tool_name: "Write", tool_input: { file_path: outside, content: "export const x = 1;\n" } }).status).toBe(0);
    expect(run(stopScript, { session_id: "s1" }).status).toBe(0);
  });

  it("blocks on the base branch and on a branch without a card ref, with remediation in the message", () => {
    execSync("git checkout -q main", { cwd: dir });
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    run(postScript, editTool(path.join(dir, "tests", "a.test.js")));
    const onMain = run(stopScript, { session_id: "s1" });
    expect(onMain.status).toBe(2);
    expect(onMain.stderr).toMatch(/rama base|base branch/i);
    execSync("git checkout -q -b sin-card", { cwd: dir });
    const noCard = run(stopScript, { session_id: "s1" });
    expect(noCard.status).toBe(2);
    expect(noCard.stderr).toMatch(/card/i);
  });

  it("KJC-BUG-0265: on the base branch it judges the work still there, not the session's ledger", () => {
    // main tracks an origin/main at the same commit (an upstream with nothing pushed or pending).
    execSync("git remote add origin https://example.invalid/r.git && git update-ref refs/remotes/origin/main main && git checkout -q main && git branch -q --set-upstream-to=origin/main", { cwd: dir });
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    run(postScript, editTool(path.join(dir, "tests", "a.test.js")));
    // Merged and synced: a clean tree level with origin/main holds nothing of the session.
    const synced = run(stopScript, { session_id: "s1" });
    expect(synced.status).toBe(0);
    expect(synced.stderr).not.toMatch(/rama base|ninguna card/);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "a.js"), "x\n");
    expect(run(stopScript, { session_id: "s1" }).stderr).toMatch(/rama base/);
    execSync("git add src/a.js && git -c user.email=t@t -c user.name=t commit -q --no-verify -m local", { cwd: dir });
    expect(run(stopScript, { session_id: "s1" }).stderr).toMatch(/rama base/);
  });

  it("ends the turn normally when nothing was edited, on escape, and on garbage input", () => {
    expect(run(stopScript, { session_id: "empty" }).status).toBe(0);
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    expect(run(stopScript, { session_id: "s1" }, { KJ_SENTINEL_OFF: "1" }).status).toBe(0);
    expect(run(stopScript, "not-json").status).toBe(0);
  });

  it("fails OPEN after 3 consecutive blocks (a sentinel bug never bricks the session) and records it", () => {
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    for (let i = 0; i < 3; i++) expect(run(stopScript, { session_id: "s1" }).status).toBe(2);
    const open = run(stopScript, { session_id: "s1" });
    expect(open.status).toBe(0);
    expect(state().sessions.s1.errors.join(" ")).toMatch(/fail-open/);
  });

  it("--status prints the state without blocking", () => {
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    const res = spawnSync("node", [stopScript, "--status"], { encoding: "utf8" });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/src\/a\.js/);
  });
});

describe("pretooluse-sentinel script (stateful gate — the rule fires BEFORE the damage)", () => {
  let gate;
  beforeEach(() => {
    gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
  });

  it("KJC-BUG-0164: gh que publica con atribucion a IA se deniega — inline, fichero, e ilegible", () => {
    const bash = (command) => ({ session_id: "s1", tool_name: "Bash", tool_input: { command } });
    // HU-5072: the message follows the project's language; this suite asserts the Spanish one.
    fs.writeFileSync(path.join(dir, ".karajan", "kj.config.yml"), "language: es\n");
    // inline
    const inline = run(gate, bash('gh pr create --title x --body "Generated with [Claude Code]"'));
    expect(inline.status).toBe(2);
    expect(inline.stderr).toMatch(/atribución a IA/);
    // fichero sucio
    const dirty = path.join(dir, "body.md");
    fs.writeFileSync(dirty, "Todo bien.\n\nCo-Authored-By: Claude <x@y>\n");
    expect(run(gate, bash(`gh pr create --title x --body-file ${dirty}`)).status).toBe(2);
    // fichero ilegible: sin escaneo no se publica
    expect(run(gate, bash("gh pr create --title x --body-file /no/existe.md")).status).toBe(2);
    // limpio: pasa
    const clean = path.join(dir, "clean.md");
    fs.writeFileSync(clean, "Cuerpo normal usando codex como reviewer del metodo.\n");
    expect(run(gate, bash(`gh pr create --title x --body-file ${clean}`)).status).toBe(0);
    // KJC-BUG-0245: un ; o && pegado a la ruta no forma parte de ella.
    expect(run(gate, bash(`gh pr create --title "a b" --body-file ${clean}&& echo ok`)).status).toBe(0);
    expect(run(gate, bash(`gh pr create --title x --body-file ${dirty}; echo ok`)).status).toBe(2);
    // gh de lectura: ni se mira
    expect(run(gate, bash("gh pr view 12 --json state")).status).toBe(0);
    // KJC-BUG-0340: the path of the body file is not published text. A title saying
    // "generated by kj" with a body file under a .../claude-1000/... dir is clean.
    const claudeDir = path.join(dir, "claude-1000", "scratch");
    fs.mkdirSync(claudeDir, { recursive: true });
    const scratchBody = path.join(claudeDir, "pr.md");
    fs.writeFileSync(scratchBody, "Contrato regenerado.\n");
    expect(run(gate, bash(`gh pr create --title 'chore(kj): the contract, generated by kj 4.49.1' --body-file ${scratchBody}`)).status).toBe(0);
    // ...while a real attribution in the body file still blocks.
    fs.writeFileSync(scratchBody, "Generated with Claude Code\n");
    expect(run(gate, bash(`gh pr create --title x --body-file ${scratchBody}`)).status).toBe(2);
  });

  it("KJC-BUG-0166/0167: git worktree add/remove/prune desde sesion se deniega SIN escape", () => {
    const bash = (command, env = {}) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }, env);
    for (const c of ["git worktree remove /home/manu/ws_tribbu/matias", "git  worktree  prune", "git\tworktree\tremove /x", "git worktree add .verify-main HEAD"]) {
      expect(bash(c).status).toBe(2);
      expect(bash(c).stderr).toMatch(/worktree/);
    }
    // ni con el escape de cruce puesto
    expect(bash("git worktree add /x main", { KJ_ALLOW_CROSS_LANE: "1" }).status).toBe(2);
    // el cauce sancionado (kj worktree start|done) no es este comando y no se toca
    expect(bash("kj worktree start mi-slug").status).toBe(0);
    expect(bash("kj worktree done mi-slug").status).toBe(0);
  });

  it("KJC-TSK-0822 v1.1: el fichero de la clave del movil no se toca desde la sesion", () => {
    const bash = (command) => ({ session_id: "s1", tool_name: "Bash", tool_input: { command } });
    expect(run(gate, bash("cat /home/x/.karajan/supervisor-phone.json")).status).toBe(2);
    // HU-5072: the message follows the project's language; this suite asserts the Spanish one.
    fs.writeFileSync(path.join(dir, ".karajan", "kj.config.yml"), "language: es\n");
    const w = run(gate, { session_id: "s1", tool_name: "Write", tool_input: { file_path: "/home/x/.karajan/supervisor-phone.json", content: "{}" } });
    expect(w.status).toBe(2);
    expect(w.stderr).toMatch(/clave del móvil/);
    expect(run(gate, bash("kj identity show")).status).toBe(0);
    // KJC-TSK-1084: el comando ya no se lee aqui; kj identity enroll-phone se niega solo (human-act.test.js).
    expect(run(gate, bash("kj identity enroll-phone QUJDRA==")).status).toBe(0);
  });

  // KJC-BUG-0252 (#1899): an issue for karajan-code goes through kj report-issue.
  it("gh issue create aimed at karajan-code is denied and sent to kj report-issue; any other repo passes", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    for (const c of ["gh issue create --repo manufosela/karajan-code --title x --body y", "gh issue create -R manufosela/karajan-code --title x", "gh issue create --repo=manufosela/karajan-code --title x"]) {
      expect(bash(c).status).toBe(2);
      expect(bash(c).stderr).toMatch(/kj report-issue/);
    }
    expect(bash("gh issue create --repo manufosela/other-app --title x --body y").status).toBe(0);
    expect(bash("gh issue list --repo manufosela/karajan-code").status).toBe(0);
    // KJC-BUG-0306: the subcommand, not three words anywhere in the command.
    expect(bash("gh auth switch --user u && gh issue create -R manufosela/karajan-code --title x").status).toBe(2);
    for (const c of ["echo ok\ngh issue create -R manufosela/karajan-code --title x", `"gh" issue create -R manufosela/karajan-code --title x`, "gh -R manufosela/karajan-code issue create --title x", "gh --hostname github.com --repo manufosela/karajan-code issue create --title x", "gh issue -R manufosela/karajan-code create --title x"]) expect(bash(c).status, c).toBe(2);
    for (const c of ["gh pr create --repo manufosela/karajan-code --title 'kj report-issue: create an issue'", "grep -rn 'gh issue create' --repo manufosela/karajan-code tests"]) expect(bash(c).status, c).toBe(0);
    // GH_REPO, inline or inherited, names the target as well as --repo does.
    expect(bash("GH_REPO=manufosela/karajan-code gh issue create --title x").status).toBe(2);
    expect(run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "gh issue create --title x" } }, { GH_REPO: "manufosela/karajan-code" }).status).toBe(2);
    // --repo wins over GH_REPO, as it does for gh.
    expect(bash("GH_REPO=manufosela/karajan-code gh issue create --repo manufosela/other-app --title x").status).toBe(0);
    // Without --repo or GH_REPO, gh takes the checkout's origin: the same rule applies.
    execSync("git remote add origin git@github.com:manufosela/karajan-code.git", { cwd: dir });
    expect(bash("gh issue create --title x --body y").status).toBe(2);
    execSync("git remote set-url origin git@github.com:manufosela/other-app.git", { cwd: dir });
    expect(bash("gh issue create --title x --body y").status).toBe(0);
  });

  // KJC-TSK-1084 (ADR 0015): kj harden --commit sigue siendo acto humano (ADR 0009),
  // pero lo impone la propia orden (human-act.test.js: ascendencia de procesos,
  // tty y nonce), no el texto del comando: el Sentinel ya no lo lee.
  it("ADR 0009 vive en la orden, no en el Sentinel: el texto de kj harden --commit no se deniega aqui", () => {
    for (const command of ["kj harden --commit", "kj harden --report"]) {
      expect(run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }).stderr, command).not.toMatch(/acto humano/);
    }
  });

  it("INF-A: editar un .tf en rama sin card se deniega igual que un .js", () => {
    execSync("git checkout -q -b sin-card", { cwd: dir });
    const blocked = run(gate, editTool(path.join(dir, "main.tf")));
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/card/i);
  });

  it("blocks editing a source on a branch without card ref, with remediation and no escape (ADR 0015)", () => {
    execSync("git checkout -q -b sin-card", { cwd: dir });
    const blocked = run(gate, editTool(path.join(dir, "src", "a.js")));
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/kj hu add|card/i);
    expect(blocked.stderr).not.toContain("KJ_ALLOW_NO_CARD");
    expect(run(gate, editTool(path.join(dir, "src", "a.js")), { KJ_ALLOW_NO_CARD: "1" }).status).toBe(2);
  });

  it("allows source edits on a card branch, test edits anywhere, and blocks on the base branch", () => {
    expect(run(gate, editTool(path.join(dir, "src", "a.js"))).status).toBe(0);
    execSync("git checkout -q main", { cwd: dir });
    expect(run(gate, editTool(path.join(dir, "tests", "a.test.js"))).status).toBe(0);
    expect(run(gate, editTool(path.join(dir, "src", "a.js"))).status).toBe(2);
  });

  // KJC-TSK-1089 (ADR 0015): the push is judged at checkpoints (protected base
  // branch, kj review at commit, the stop gate), not by reading its text here.
  it("does not read git push for method violations any more", () => {
    run(postScript, editTool(path.join(dir, "src", "a.js")));
    const push = { session_id: "s1", tool_name: "Bash", tool_input: { command: "git push origin HEAD" } };
    expect(run(gate, push).stderr).not.toMatch(/git push con el metodo en rojo/);
  });

  it("blocks npm publish when the release check is red, with no escape, and fails closed without kj", () => {
    const bin = path.join(dir, "fakebin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "kj"),
      `#!/bin/sh\necho '{"ok":false,"checks":[{"ok":false,"name":"changelog","detail":"missing section"}]}'\nexit 1\n`,
      { mode: 0o755 },
    );
    const publish = { session_id: "s1", tool_name: "Bash", tool_input: { command: "npm publish --otp=123456" } };
    const blocked = run(gate, publish, { PATH: `${bin}:${process.env.PATH}` });
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/changelog/);
    expect(blocked.stderr).not.toContain("KJ_ALLOW");
    expect(run(gate, publish, { PATH: `${bin}:${process.env.PATH}`, KJ_ALLOW_RELEASE: "1" }).status).toBe(2);
    // KJC-BUG-0155: dirname(process.execPath) is node's OWN bin, where `npm link` puts the real
    // kj, so a lonely bin holding ONLY node is what proves "no kj". KJC-BUG-0501: without kj the
    // publish is unchecked, so it stops (it used to pass).
    const lonely = path.join(dir, "lonelybin");
    fs.mkdirSync(lonely);
    fs.symlinkSync(process.execPath, path.join(lonely, "node"));
    expect(run(gate, publish, { PATH: lonely }).status).toBe(2);
    expect(run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "ls -la" } }).status).toBe(0);
  });

  // ENF-B (KJC-TSK-0854): el review es obligatorio, no una sugerencia. Una
  // bandera no puede apagar el gate de commit ni mover los hooks de sitio.
  it("deniega saltarse el hook de commit y mover core.hooksPath, con su escape sellado", () => {
    const bash = (command, env = {}) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }, env);
    for (const cmd of [
      "git commit --no-verify -m x",
      "git commit -n -m x",
      "git commit -nm x",
      // git acepta abreviaturas no ambiguas de las opciones largas (catch de la review).
      "git commit --no-ver -m x",
      "git commit --no-v -m x",
      "git -c core.hooksPath=/dev/null commit -m x",
      "git config core.hooksPath /dev/null",
      "git config --unset core.hooksPath",
      // git no distingue mayusculas en las llaves de config (catch de la review).
      "git config core.hookspath /dev/null",
      "git -c CORE.HOOKSPATH=/dev/null commit -m x",
      // Y tiene mas de una puerta para la misma llave (segundo catch).
      "KJ_TMP=/tmp/sin-hooks git --config-env=core.hooksPath=KJ_TMP commit -m x",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp/sin-hooks git commit -m x",
      // Exceptuar las lecturas invitaba a colar una detras del cambio (catch de
      // la review), asi que nombrar la llave basta para denegar.
      "git config core.hooksPath /tmp/sin-hooks; cat /dev/null",
      "git config --get core.hooksPath",
      "GIT_CONFIG_PARAMETERS=\"'core.hooksPath=/dev/null'\" git commit -m x",
    ]) {
      const r = bash(cmd);
      expect(r.status, cmd).toBe(2);
      // A malformed GIT_CONFIG_PARAMETERS leaves git without an identity, so the
      // identity lock, which runs first, denies it before this gate does.
      expect(r.stderr, cmd).toMatch(cmd.startsWith("GIT_CONFIG_PARAMETERS") ? /no se apaga con una bandera|identity lock/ : /no se apaga con una bandera/);
    }
    // Lo que NO es saltarse el gate sigue pasando.
    for (const cmd of ["git commit -m x", "git commit -am x", "git commit --no-edit"]) {
      expect(bash(cmd).status, cmd).toBe(0);
    }
    // ADR 0015: ya no hay escape; saltarse el hook es del usuario, en su terminal.
    expect(bash("KJ_ALLOW_NO_VERIFY=1 git commit --no-verify -m x").status).toBe(2);
  });

  // KJC-BUG-0296 (#1989): the staged set is reviewed by name, and the agent's
  // runtime files are never staged. A blanket add put a scheduler lock into main.
  it("denies a blanket git add and staging runtime files; by-name staging passes", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    for (const cmd of ["git add -A", "git add .", "git add -u", "git -C /tmp add --all", "git add -A && git commit -m x", "git add -- .", "git add -A -- ./"]) {
      const r = bash(cmd);
      expect(r.status, cmd).toBe(2);
      expect(r.stderr, cmd).toMatch(/stagea por nombre/);
    }
    for (const cmd of ["git add .claude/scheduled_tasks.lock", "git add .kj/run.log src/a.js", "git add .karajan/identity.local.yml", "git add .kj", "git add -f .claude", "git add --force -- .karajan/"]) {
      const r = bash(cmd);
      expect(r.status, cmd).toBe(2);
      expect(r.stderr, cmd).toMatch(/runtime del agente/);
    }
    for (const cmd of ["git add -- src/a.js", "git add src/a.js tests/a.test.js", "git add -p src/a.js", "git add -A -- src", "git add CLAUDE.md", "git add .claude/commands/kj-run.md", "git add .karajan/rules.yml"]) {
      expect(bash(cmd).status, cmd).toBe(0);
    }
  });

  // KJC-BUG-0373: a deploy is no longer read at all (it is not a release of the
  // package); publishing still needs the whole check green.
  it("KJC-BUG-0204/0373: un despliegue no se lee, y publicar sigue exigiendo todo verde", () => {
    const bin = path.join(dir, "remedybin");
    fs.mkdirSync(bin);
    // kj de verdad decide: el fake solo reproduce SU contrato (--for-command),
    // que es lo unico que el guard puede observar.
    fs.writeFileSync(
      path.join(bin, "kj"),
      [
        "#!/bin/sh",
        'for a in "$@"; do case "$a" in *firebase*deploy*) echo \'{"ok":true,"lifted":["landing desplegada"],"checks":[{"ok":false,"name":"landing desplegada","detail":"not current"}]}\'; exit 0;; esac; done',
        "echo '{\"ok\":false,\"lifted\":[],\"checks\":[{\"ok\":false,\"name\":\"landing desplegada\",\"detail\":\"not current\"}]}'",
        "exit 1",
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const ask = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }, env);
    for (const command of ["firebase --account a@b --project p deploy --only hosting:main", "firebase --account a@b deploy --only database"]) {
      const deploy = ask(command);
      expect(deploy.status, command).toBe(0);
      expect(deploy.stderr, command).not.toMatch(/release check/);
    }
    const publish = ask("npm publish --otp=123456");
    expect(publish.status).toBe(2);
    expect(publish.stderr).toMatch(/landing desplegada/);
  });

  it("ADR 0015: KJ_ALLOW_RELEASE no longer opens a red release check, as a command prefix or in the env", () => {
    const bin = path.join(dir, "fakebin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\necho '{"ok":false,"checks":[{"ok":false,"name":"landing","detail":"x"}]}'\nexit 1\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const pub = (command, extra = {}) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }, { ...env, ...extra });
    expect(pub("KJ_ALLOW_RELEASE=1 npm publish --ignore-scripts --otp=123456").status).toBe(2);
    expect(pub("KJ_ALLOW_RELEASE=1 gh release create v1.0.0").status).toBe(2);
    expect(pub("npm publish && echo ok", { KJ_ALLOW_RELEASE: "1" }).status).toBe(2);
    expect(state().escape_events?.some((e) => e.escape === "KJ_ALLOW_RELEASE")).toBeFalsy();
  });
});

describe("self-protection + audited escapes (SEN-C)", () => {
  let gate;
  beforeEach(() => {
    gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
  });

  it("blocks the agent editing settings.json or the harness/hooks, with NO agent escape honored", () => {
    for (const target of [
      path.join(dir, ".claude", "settings.json"),
      // KJC-TSK-1444: the wiring lives in the local settings now, guarded the same.
      path.join(dir, ".claude", "settings.local.json"),
      path.join(dir, ".karajan", "hooks", "pre-commit"),
      path.join(dir, ".karajan", "harness", "stop.mjs"),
    ]) {
      const blocked = run(gate, editTool(target), { KJ_ALLOW_WRITE: "1", KJ_ALLOW_NO_CARD: "1", KJ_SENTINEL_OFF: "1" });
      expect(blocked.status).toBe(2);
      expect(blocked.stderr).toMatch(/humano|sentinel/i);
    }
  });

  // KJC-BUG-0429 (ADR 0036): any Bash naming them that is not provably a read (an
  // allow-list of readers, never a write blocklist) is denied.
  it("denies Bash mentioning protected paths unless it only reads, leaves other Bash alone", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    expect(bash("sed -i 's/x/y/' .karajan/harness/stop.mjs").status).toBe(2);
    expect(bash("echo '{}' > .claude/settings.json").status).toBe(2);
    expect(bash("echo '{}' > .claude/settings.local.json").status).toBe(2);
    expect(bash("cp evil.mjs .karajan/harness/stop.mjs").status).toBe(2);
    expect(bash("sed -n 1p .claude/settings.json").status).toBe(2);
    expect(bash("cat .claude/settings.json").status).toBe(0);
    expect(bash("ls -la src/").status).toBe(0);
  });

  it("kj report formats the audited escape events (timestamp + escape + tool)", async () => {
    const { formatSentinelEscapes } = await import("../../src/commands/report.js");
    expect(formatSentinelEscapes({})).toBeNull();
    const text = formatSentinelEscapes({ escape_events: [{ escape: "KJ_ALLOW_PII", tool: "Bash", sid: "s1", ts: Date.UTC(2026, 7, 4, 12) }] });
    expect(text).toMatch(/Sentinel escapes used \(1\)/);
    expect(text).toMatch(/KJ_ALLOW_PII/);
    expect(text).toMatch(/2026-08-04T12/);
  });

  // KJC-TSK-0873: una cifra sola no dice nada. Un proyecto donde el panel se
  // cumple casi siempre y otro donde casi nunca se ven igual hasta que se
  // cuentan las dos caras.
  it("kj report cuenta las dos caras del panel, y calla cuando no hay ninguna", async () => {
    const { formatPanelTally } = await import("../../src/commands/report.js");
    expect(formatPanelTally([])).toBeNull();
    expect(formatPanelTally(['{"chokepoint":"tool","escape":"KJ_ALLOW_PII"}', "no es json"])).toBeNull();
    const text = formatPanelTally([
      '{"chokepoint":"panel","decision":"ok","coder":"codex"}',
      '{"chokepoint":"panel","decision":"ok","coder":"codex"}',
      '{"chokepoint":"panel","decision":"exempt","coder":"codex","host":"claude"}',
      '{"chokepoint":"tool","decision":"exempt","escape":"KJ_ALLOW_BOARD"}',
    ]);
    expect(text).toMatch(/declared coder 2/);
    expect(text).toMatch(/host 1/);
  });

  it("stop BLOCKS the turn on tampered scripts (root of trust: the installed kj, never the project tree)", async () => {
    const { verifySentinelScripts } = await import("../../src/harden/sentinel-hooks.js");
    wireLegacy(dir); // KJC-TSK-1206: the guard files are judged where they are what runs
    fs.appendFileSync(postScript, "// tampered via indirection\n");
    expect(verifySentinelScripts({ projectDir: dir }).mismatched).toEqual(["posttooluse.mjs"]);
    const bin = path.join(dir, "verifybin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "kj"),
      `#!/bin/sh\necho '{"ok":false,"mismatched":["posttooluse.mjs"]}'\nexit 1\n`,
      { mode: 0o755 },
    );
    const blocked = run(stopScript, { session_id: "empty" }, { PATH: `${bin}:${process.env.PATH}` });
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/kj harden/);
    // KJC-TSK-1208: kj harden is the remedy: it wires the installed kj's guards and
    // retires the tampered copy, so nothing in the project decides any more.
    installSentinelHooks({ projectDir: dir });
    expect(verifySentinelScripts({ projectDir: dir })).toMatchObject({ ok: true, wiring: true });
    expect(fs.existsSync(postScript)).toBe(false);
    expect(fs.existsSync(statePath)).toBe(true);
  });

  // KJC-TSK-1205 (ADR 0030): tampering is not a Sentinel failure, so it never fails open.
  it("stop keeps blocking a tampered supervisor however many turns it takes", () => {
    const bin = path.join(dir, "verifybin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\necho '{"ok":false,"mismatched":["Stop → stop"]}'\nexit 1\n`, { mode: 0o755 });
    for (let turn = 1; turn <= 5; turn += 1) {
      expect(run(stopScript, { session_id: "empty" }, { PATH: `${bin}:${process.env.PATH}` }).status, `turn ${turn}`).toBe(2);
    }
  });

  it("ADR 0015: no escape is recorded any more, so a green turn reports none", () => {
    run(postScript, editTool(path.join(dir, "src", "a.js")), { KJ_ALLOW_IDENTITY: "1" });
    run(postScript, editTool(path.join(dir, "tests", "a.test.js")));
    const res = run(stopScript, { session_id: "s1" });
    expect(res.status).toBe(0);
    expect(res.stdout).not.toMatch(/escape/);
    expect(state().escape_events ?? []).toHaveLength(0);
    expect(state().sessions.s1.escapes).toEqual([]);
  });
});

describe("sentinel-lib (shared single source)", () => {
  it("is written by install, and both scripts import it instead of duplicating logic", async () => {
    const lib = path.join(dir, ".karajan", "harness", "sentinel-lib.mjs");
    expect(fs.existsSync(lib)).toBe(true);
    for (const script of [postScript, stopScript]) {
      expect(fs.readFileSync(script, "utf8")).toContain('from "./sentinel-lib.mjs"');
    }
    const mod = await import(`file://${lib}`);
    expect(mod.violations({ edited_sources: ["src/a.js"], edited_tests: [] }, "main").length).toBe(2);
    expect(mod.violations({ edited_sources: ["src/a.js"], edited_tests: ["tests/a.test.js"] }, "feat/KJC-TSK-0001-x")).toEqual([]);
  });
});

// MONO-0 (KJC-TSK-0737, ADR 0002) — lane boundary: a session mutates only
// ITS worktree. Same repo (git-common-dir) + another toplevel ⇒ deny BEFORE
// the damage; reads and non-repo paths untouched; the escape is audited.
describe("pretooluse-sentinel lane boundary (MONO-0)", () => {
  let gate, lane;
  beforeEach(() => {
    gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
    lane = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kj-lane-")), "wt");
    execSync(`git worktree add --detach ${lane}`, { cwd: dir });
    fs.mkdirSync(path.join(lane, "src"), { recursive: true });
    fs.writeFileSync(path.join(lane, "src", "x.js"), "x");
    // ADR 0034: a lane takes writes from any session unless another live one holds it;
    // the guard's cases below run against a lane session s9 is working in.
    run(gate, { session_id: "s9", tool_name: "Edit", tool_input: { file_path: path.join(lane, "src", "x.js") }, cwd: lane });
  });
  afterEach(() => {
    execSync(`git worktree remove --force ${lane}`, { cwd: dir });
  });
  const laneEdit = () => ({ session_id: "s1", tool_name: "Edit", tool_input: { file_path: path.join(lane, "src", "x.js") } });
  const free = () => fs.rmSync(path.join(execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: dir }).toString().trim(), "kj-lanes"), { recursive: true, force: true });

  it("denies an Edit into a sibling worktree of the same repo, naming the lane", () => {
    const res = run(gate, laneEdit());
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
    expect(res.stderr).toContain(lane);
  });

  it("ADR 0015: KJ_ALLOW_CROSS_LANE=1 no longer opens the lane guard, as a command prefix or in the env", () => {
    const target = path.join(lane, "src", "x.js");
    const prefixed = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `KJ_ALLOW_CROSS_LANE=1 sed -i s/a/b/ ${target}` } });
    expect(prefixed.status).toBe(2);
    const res = run(gate, laneEdit(), { KJ_ALLOW_CROSS_LANE: "1" });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/tu usuario/);
    expect(res.stderr).not.toContain("KJ_ALLOW");
  });

  it("denies Bash that mutates a sibling-lane path; read-only Bash passes", () => {
    const mut = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `sed -i s/a/b/ ${path.join(lane, "src", "x.js")}` } });
    expect(mut.status).toBe(2);
    expect(mut.stderr).toContain("carril");
    const wipe = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `rm -rf ${lane}` } });
    expect(wipe.status).toBe(2);
    const ro = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `grep -rn foo ${path.join(lane, "src")}` } });
    expect(ro.status).toBe(0);
  });

  it("HU-5241: a command proven to only read passes silently; one that is not is denied", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    for (const cmd of [`for f in ${lane}/src/x.js; do grep -n x "$f"; done`, `cd ${lane} && sed -n '$p' src/x.js`, `echo $(wc -l < ${lane}/src/x.js)`]) {
      expect(bash(cmd), cmd).toMatchObject({ status: 0, stderr: expect.not.stringContaining("carril") });
    }
    for (const cmd of [`for f in ${lane}/src/x.js; do rm "$f"; done`, `sort -o ${lane}/src/x.js in`]) expect(bash(cmd).status, cmd).toBe(2);
  });

  it("expansion hiding a destructive target is denied; benign $ usage passes (solomon ruling)", () => {
    const bash = (command, env = {}) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } }, env);
    // Incluida la expansion en herramienta generica (chmod/touch/interprete); el motivo nombra el carril retenido (ADR 0071).
    const says = expect.stringContaining(`tenga otro carril de este repo: ${fs.realpathSync(lane)} (ADR 0071)`);
    for (const cmd of ["rm -rf $LANE", "echo hi > $OUT", "tee `cat target`", "chmod 755 $F", 'python -c "open(\'$F\')"']) expect(bash(cmd), cmd).toMatchObject({ status: 2, stderr: says });
    expect(bash("rm -rf $LANE", { KJ_ALLOW_CROSS_LANE: "1" }).status).toBe(2);
    // Multilinea nunca es "lectura simple" (reviewer catch): la 2a linea muta.
    expect(bash(`git status\nsed -i s/a/b/ ${path.join(lane, "src", "x.js")}`).status).toBe(2);
    // find muta con -delete/-exec: no es read-only y sus paths se escanean.
    expect(bash(`find ${path.join(lane, "src")} -delete`).status).toBe(2);
    // A "read-only" verb with substitution is NOT read-only (reviewer catch).
    expect(bash(`grep foo $(true) ${path.join(lane, "src")}`.replace("$(true)", "$(rm -rf $L)")).status).toBe(2);
    // Command substitution EXECUTES anywhere — denied even in runner args;
    // plain $VARs in toolchain-runner segments stay allowed.
    expect(bash('git commit -m "release $(date +%F)"').status).toBe(2);
    for (const cmd of ["FOO=$BAR npm test", "git commit -m $MSG"]) expect(bash(cmd), cmd).toMatchObject({ status: 0, stdout: "" });
  });

  it("bare relative paths into an in-tree lane (.kj/worktrees/…) are denied; sed patterns never false-positive (reviewer catch)", () => {
    const inTree = path.join(dir, ".kj", "worktrees", "wt2");
    execSync(`git worktree add --detach ${inTree}`, { cwd: dir });
    fs.mkdirSync(path.join(inTree, "src"), { recursive: true });
    fs.writeFileSync(path.join(inTree, "src", "x.js"), "x");
    run(gate, { session_id: "s8", tool_name: "Edit", tool_input: { file_path: path.join(inTree, "src", "x.js") }, cwd: inTree });
    const spawn = (command) => spawnSync("node", [gate], {
      input: JSON.stringify({ session_id: "s1", tool_name: "Bash", tool_input: { command } }),
      encoding: "utf8", cwd: dir, env: { ...hostEnv() },
    });
    const bare = spawn("sed -i s/a/b/ .kj/worktrees/wt2/src/x.js");
    expect(bare.status).toBe(2);
    expect(bare.stderr).toContain("carril");
    const sedOnly = spawn("sed -i s/a/b/ /tmp/notas.txt"); // outside the repo: KJC-BUG-0237 keeps repo writes on Edit/Write
    expect(sedOnly.status).toBe(0);
    // A cd is not followed: with a lane held, any cd in a mutating command is denied (ADR 0071).
    for (const evil of ["cd .kj/worktrees/wt2 && rm x.js", "cd $L && rm x.js", "cd .kj/worktrees && rm -rf wt2"]) expect(spawn(evil), evil).toMatchObject({ status: 2, stderr: expect.stringContaining("carril") });
    execSync(`git worktree remove --force ${inTree}`, { cwd: dir });
  });

  it("a local symlink into a foreign lane is canonicalized and denied (reviewer catch)", () => {
    fs.symlinkSync(path.join(lane, "src"), path.join(dir, "sneaky"));
    const res = run(gate, { session_id: "s1", tool_name: "Edit", tool_input: { file_path: path.join(dir, "sneaky", "x.js") } });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
  });

  it("KJC-BUG-0140: un redirect literal ENTRE dos strings entrecomillados no es una ruta con espacios — el flujo estándar commit+log pasa; la ruta REAL entrecomillada con espacios sigue denegando", () => {
    const standard = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: {
      command: 'git commit -m "feat(x): mensaje con espacios" > /tmp/kj-log.txt 2>&1 && echo "ok" && git push -u origin rama',
    } });
    expect(standard).toMatchObject({ status: 0, stdout: "" });
    // Pares reales, no contexto (catch de codex): la comilla a mitad de token (scp host:"...") o pegada a
    // un redirect sigue siendo ruta real. Una comilla o un blanco escapados, y la comilla sin cerrar, son opacos.
    ['rsync --exclude="/un dir/con espacios" a b', 'scp host:"/path with spaces/file" .', 'rm >"/un dir/con espacios/x.log" archivo', 'rm foo"/path with spaces"',
      'rm "dir with"" spaces/file"', 'rm "dir\\" with spaces/file"', 'git commit -m "a medias'].forEach((command) => {
      const res = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
      expect(res, command).toMatchObject({ status: 2, stderr: expect.stringContaining("entrecomillada con espacios") });
    });
    const sedFree = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "sed -i s/a\\.b/c/ /tmp/notas.txt" } });
    expect(sedFree).toMatchObject({ status: 0, stdout: "" });
  });

  it("cd/pushd in any mutating command is denied conservatively; mutating without cd in own tree passes", () => {
    const res = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: "cd /tmp && rm -rf ../whatever" } });
    expect(res).toMatchObject({ status: 2, stderr: expect.stringContaining("cd/pushd") });
    const own = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `rm -f ${path.join(dir, "notas.txt")}` } });
    expect(own.status).toBe(0);
  });

  // KJC-BUG-0286 (#1982): a command whose EVERY segment only reads mutates
  // nothing, however it is chained; a literal $ in a quoted pattern, a
  // "commit" inside a grep pattern or a cd before git status are not writes.
  it("KJC-BUG-0286: pipelines of read-only commands pass, whatever their quoted patterns say", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    for (const cmd of [
      "grep -rn foo src | grep -i commit",
      'grep -n -F "[coder] Bash $ git" .kj/run.log',
      "git show --stat --format=%s HEAD | grep -nE \"x|commit|git\"",
      "git log -n 3 --oneline | head -2",
      "cd /tmp && git status",
      `cat ${path.join(lane, "src", "x.js")} | wc -l`,
    ]) {
      const r = bash(cmd);
      expect(r.status, cmd + "\n" + r.stderr).toBe(0);
    }
    // One mutating segment and the whole command is judged as before.
    expect(bash(`grep foo src | tee ${path.join(lane, "src", "x.js")}`).status).toBe(2);
    for (const cmd of ["cd /tmp && git status && rm -rf x", "git show HEAD | grep $(rm -rf x)"]) expect(bash(cmd).status, cmd).toBe(2);
    expect(bash("git commit -n -m x | cat").status).toBe(2);
  });

  // KJC-BUG-0338 (#2095): the rag-first gate asks for a kj rag query naming the
  // file, quoted; the lane guard then denied it as a quoted path in a mutating
  // command. kj rag query only reads.
  it("KJC-BUG-0338: kj rag query with a quoted question naming a path passes", () => {
    const bash = (command) => run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command } });
    for (const cmd of [
      "kj rag query 'what does src/review/card first.js do and where else'",
      'kj rag query --no-rag-update --top-k 5 "where is src/a b.js used"',
    ]) {
      const r = bash(cmd);
      expect(r.status, cmd + "\n" + r.stderr).toBe(0);
    }
    // Chained with a write, it is judged as before.
    expect(bash(`kj rag query 'x' && rm -rf ${path.join(lane, "src")}`).status).toBe(2);
  });

  it("a write under a NOT-yet-existing lane subdir is denied — walks up to an existing ancestor (reviewer catch)", () => {
    const res = run(gate, { session_id: "s1", tool_name: "Write", tool_input: { file_path: path.join(lane, "newdir", "deep", "file.js") } });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
  });

  it("unlisted mutators and cd-chains into a lane are denied — deny-unless-read-only (reviewer catch)", () => {
    const dd = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `dd if=/dev/zero of=${path.join(lane, "src", "img")} count=1` } });
    expect(dd.status).toBe(2);
    const cdChain = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `cd ${lane} && make build` } });
    expect(cdChain.status).toBe(2);
  });

  it("a redirection glued to the path (>/lane/file) is denied too (reviewer catch)", () => {
    const res = run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `echo x >${path.join(lane, "src", "out.txt")}` } });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
  });

  it("relative ../ paths into a sibling lane are resolved and denied too (reviewer catch)", () => {
    const rel = path.relative(dir, path.join(lane, "src", "x.js"));
    const res = spawnSync("node", [gate], {
      input: JSON.stringify({ session_id: "s1", tool_name: "Bash", tool_input: { command: `sed -i s/a/b/ ${rel}` } }),
      encoding: "utf8",
      cwd: dir,
      env: { ...hostEnv() },
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
  });

  it("same-tree edits and non-repo paths stay untouched", () => {
    expect(run(gate, editTool(path.join(dir, "src", "ok.js"))).status).toBe(0);
    const outside = path.join(os.tmpdir(), "kj-nolane-note.md");
    expect(run(gate, { session_id: "s1", tool_name: "Write", tool_input: { file_path: outside } }).status).toBe(0);
  });

  // #2566: the host moves the session into a lane (EnterWorktree) and says so in
  // the payload's cwd. That lane is the session's own; the rest stay foreign.
  const inLane = (payload, cwd = lane) => ({ ...payload, cwd });
  it("an Edit inside the lane the host's cwd points at is the session's own lane", () => {
    free();
    const res = run(gate, inLane(laneEdit()));
    expect(res.stderr).not.toContain("carril");
  });
  it("from inside a lane, a main checkout another live session is in is refused", () => {
    free();
    run(gate, inLane(editTool(path.join(dir, "notes.md"), "s2"), dir));
    fs.writeFileSync(path.join(dir, "y.js"), "y");
    const root = run(gate, inLane(editTool(path.join(dir, "y.js"))));
    expect(root.status).toBe(2);
    expect(root.stderr).toMatch(/carril[\s\S]*otra sesi[oó]n viva/);
  });
  it("a cwd outside this repo does not move the lane", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "kj-other-"));
    execSync("git init -q", { cwd: other });
    const res = run(gate, inLane(laneEdit(), other));
    expect(res.status).toBe(2);
  });
  it("card-first reads the lane's branch, not the main checkout's", () => {
    free();
    execSync("git checkout -q main", { cwd: dir }); // root on the base branch
    execSync("git checkout -q -b feat/KJC-TSK-0002-lane", { cwd: lane });
    const res = run(gate, inLane(laneEdit()));
    expect(res.stderr).not.toMatch(/card|tarjeta/i);
  });
  // ADR 0034 (KJC-TSK-1243): each write is judged in the lane its path lands in.
  it("laneFor gives the worktree of a path in this repo, and the session's lane for any other path", async () => {
    execSync("git checkout -q -b feat/KJC-TSK-0003-other", { cwd: lane });
    const lib = await import(`file://${path.join(dir, ".karajan", "harness", "sentinel-lib.mjs")}?t=${Date.now()}`);
    const top = lib.laneFor(path.join(lane, "src", "new-dir", "y.js"));
    expect(top).toBe(fs.realpathSync(lane));
    expect(lib.branchOf(top)).toBe("feat/KJC-TSK-0003-other");
    expect(lib.laneFor(path.join(os.tmpdir(), "kj-nolane", "z.js"))).toBe(lib.laneTop());
    expect(lib.branchOf()).toBe("feat/KJC-TSK-0001-demo");
  });
  it("a denied write in another lane leaves nothing in the session's first-touch ledger", () => {
    expect(run(gate, laneEdit()).status).toBe(2);
    expect(state().sessions.s1.first_touch ?? {}).toEqual({});
  });
  // ADR 0033 (KJC-TSK-1236): a session may switch lanes, exclusively, and going home is free.
  it("a session that went back to the main checkout writes there again", () => {
    free();
    run(gate, inLane(laneEdit()));
    fs.writeFileSync(path.join(dir, "y.js"), "y");
    expect(run(gate, inLane(editTool(path.join(dir, "y.js")), dir)).stderr).not.toContain("carril");
  });
  it("a lane another live session is in refuses the entry, and the deny says why", () => {
    free();
    run(gate, inLane({ ...laneEdit(), session_id: "s2" }));
    const res = run(gate, inLane(laneEdit()));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("carril");
    expect(res.stderr).toMatch(/otra sesi[oó]n viva/);
  });
  it("a session silent past the period does not hold its lane", () => {
    free();
    run(gate, inLane({ ...laneEdit(), session_id: "s2" }));
    const lanes = path.join(execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: dir }).toString().trim(), "kj-lanes");
    for (const f of fs.readdirSync(lanes)) {
      const rec = JSON.parse(fs.readFileSync(path.join(lanes, f), "utf8"));
      fs.writeFileSync(path.join(lanes, f), JSON.stringify({ ...rec, at: rec.at - 31 * 60_000 }));
    }
    expect(run(gate, inLane(laneEdit())).stderr).not.toContain("carril");
  });
  it("the lane is free again once the other session went home", () => {
    free();
    run(gate, inLane({ ...laneEdit(), session_id: "s2" }));
    run(gate, inLane(editTool(notes(dir), "s2"), dir));
    expect(run(gate, inLane(laneEdit())).stderr).not.toContain("carril");
  });
  // KJC-BUG-0516: a runner's subprocess (kj code's coder) is the host's guest in its lane: no mark, no hold.
  const marks = () => {
    const lanes = path.join(execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: dir }).toString().trim(), "kj-lanes");
    return fs.existsSync(lanes) ? fs.readdirSync(lanes) : [];
  };
  it("a session with KJ_POLICY_ROLE writes no presence mark entering a lane", () => {
    free();
    expect(run(gate, inLane({ ...laneEdit(), session_id: "coder" }), { KJ_POLICY_ROLE: "coder" }).stderr).not.toContain("carril");
    expect(marks()).toEqual([]);
  });
  it("a session with KJ_POLICY_ROLE holds no lane it writes in from elsewhere", () => {
    free();
    expect(run(gate, { ...editTool(notes(lane), "coder") }, { KJ_POLICY_ROLE: "coder" }).status).toBe(0);
    expect(marks()).toEqual([]);
  });
  it("a session with KJ_POLICY_ROLE is refused a lane another live host holds", () => {
    free();
    expect(run(gate, editTool(path.join(lane, "notes.md"), "host")).status).toBe(0);
    const res = run(gate, editTool(path.join(lane, "notes.md"), "coder"), { KJ_POLICY_ROLE: "coder" });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/otra sesi[oó]n viva/);
  });
  it("a session with KJ_POLICY_ROLE writing in its own lane is allowed and leaves no mark", () => {
    free();
    const res = run(gate, inLane({ ...laneEdit(), session_id: "coder" }), { KJ_POLICY_ROLE: "coder" });
    expect(res.stderr).not.toContain("carril");
    expect(marks()).toEqual([]);
  });
  it("a host is not refused a lane a KJ_POLICY_ROLE session used meanwhile", () => {
    free();
    run(gate, inLane({ ...laneEdit(), session_id: "coder" }), { KJ_POLICY_ROLE: "coder" });
    expect(run(gate, inLane(laneEdit())).stderr).not.toContain("carril");
  });
  // ADR 0034 (KJC-TSK-1244): one session writes in any free lane and holds it; never in a held one.
  const notes = (top) => path.join(top, "notes.md");
  it("a free lane takes a write from a session elsewhere, which then holds it against others", () => {
    free();
    expect(run(gate, editTool(notes(lane))).status).toBe(0);
    const other = run(gate, editTool(notes(lane), "s2"));
    expect(other.status).toBe(2);
    expect(other.stderr).toMatch(/otra sesi[oó]n viva/);
  });
  it("one session holds several lanes at once, and a Bash write lands in a free one", () => {
    free();
    const lane2 = path.join(path.dirname(lane), "wt2");
    execSync(`git worktree add --detach ${lane2}`, { cwd: dir });
    expect(run(gate, editTool(notes(lane))).status).toBe(0);
    expect(run(gate, { session_id: "s1", tool_name: "Bash", tool_input: { command: `rm -f ${notes(lane2)}` } }).status).toBe(0);
    for (const top of [lane, lane2]) expect(run(gate, editTool(notes(top), "s2")).status).toBe(2);
    execSync(`git worktree remove --force ${lane2}`, { cwd: dir });
  });
  it("a session mark that cannot be read keeps the lane closed", () => {
    free();
    run(gate, editTool(notes(dir)));
    const lanes = path.join(execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: dir }).toString().trim(), "kj-lanes");
    fs.writeFileSync(path.join(lanes, "session-garbled.json"), "{ not json");
    const res = run(gate, editTool(notes(lane)));
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/no se pudo reclamar/);
  });
  it("a source written in another lane is recorded under that lane, not the session's", () => {
    free();
    run(postScript, laneEdit());
    expect(state().sessions.s1.edited_sources).toEqual([]);
    expect(state().sessions.s1.lanes[fs.realpathSync(lane)].edited_sources).toEqual(["src/x.js"]);
  });
  // ADR 0034 (KJC-TSK-1245): the turn ends only when every lane the session wrote in is green.
  it("the Stop gate judges each lane written with that lane's branch", () => {
    free();
    run(postScript, laneEdit());
    const red = run(stopScript, { session_id: "s1" });
    expect(red.status).toBe(2);
    expect(red.stderr).toContain(fs.realpathSync(lane));
    expect(red.stderr).toMatch(/'HEAD' no referencia ninguna card/);
    execSync("git checkout -q -b feat/KJC-TSK-0002-lane", { cwd: lane });
    fs.mkdirSync(path.join(lane, "tests"), { recursive: true });
    run(postScript, editTool(path.join(lane, "tests", "x.test.js")));
    expect(run(stopScript, { session_id: "s1" }).status).toBe(0);
  });
  // HU-4003: the session's own sources are judged in the lane the host put it in, where they were written.
  it("the Stop gate judges the session's own sources in its lane, not in the start checkout", () => {
    free();
    execSync("git update-ref refs/remotes/origin/main HEAD", { cwd: dir }); // the start checkout looks merged
    run(postScript, { ...laneEdit(), cwd: lane });
    expect(state().sessions.s1.edited_sources).toEqual(["src/x.js"]);
    expect(run(stopScript, { session_id: "s1", cwd: lane }).stderr).toMatch(/'HEAD' no referencia ninguna card/);
  });
});

describe("installSentinelHooks settings merge", () => {
  it("wires PostToolUse and Stop idempotently, preserving the user's entries", () => {
    const settings = path.join(dir, ".claude", "settings.local.json");
    const mine = { matcher: "Grep", hooks: [{ type: "command", command: "echo mine" }] };
    fs.writeFileSync(settings, JSON.stringify({ model: "opus", hooks: { PostToolUse: [mine] } }));
    installSentinelHooks({ projectDir: dir });
    installSentinelHooks({ projectDir: dir });
    const cfg = JSON.parse(fs.readFileSync(settings, "utf8"));
    expect(cfg.model).toBe("opus");
    expect(JSON.stringify(cfg.hooks.PostToolUse)).toContain("echo mine");
    // KJC-TSK-0765: PostToolUse matchers (edit tools, Bash, MCP update_card),
    // each wired exactly once across two installs.
    // KJC-BUG-0236 (#1886): and MCP kj_rag_query — without it the recorder
    // never ran and the official tool could not satisfy rag-first.
    // KJC-TSK-1434 (ADR 0048): and Agent|Task, a subagent coming back, for kj stage.
    // HU-4781: the Agent|Task one is a stage entry, so its guard call fails open (|| true).
    expect((JSON.stringify(cfg.hooks.PostToolUse).match(/then (kj-hook|kj sentinel hook) posttooluse;/g) || []).length).toBe(4);
    expect((JSON.stringify(cfg.hooks.PostToolUse).match(/then (kj-hook|kj sentinel hook) posttooluse \|\| true;/g) || []).length).toBe(1);
    const matchers = cfg.hooks.PostToolUse.map((e) => e.matcher);
    expect(matchers).toContain("Bash");
    expect(matchers).toContain("Agent|Task");
    expect(matchers.some((m) => /update_card/.test(m || ""))).toBe(true);
    // KJC-TSK-1888 (Codex on #5450): every board tool that can confirm a replica reaches the hook.
    const board = matchers.find((m) => /update_card/.test(m || ""));
    for (const t of ["update_card", "get_card", "save_issue", "update_issue", "get_issue"]) expect(new RegExp(`^(?:${board})$`).test(`mcp__linear__${t}`)).toBe(true);
    const rag = matchers.find((m) => /kj_rag_query/.test(m || ""));
    expect(new RegExp(`^(?:${rag})$`).test("mcp__karajan-mcp__kj_rag_query")).toBe(true);
    expect(new RegExp(`^(?:${rag})$`).test("mcp__kj-rag__kj_rag_query")).toBe(true);
    expect((JSON.stringify(cfg.hooks.Stop).match(/then (kj-hook|kj sentinel hook) stop;/g) || []).length).toBe(1);
  });

  it("leaves a non-array hook event untouched and reports script-only", () => {
    const settings = path.join(dir, ".claude", "settings.local.json");
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: { weird: true } } }));
    const res = installSentinelHooks({ projectDir: dir });
    expect(res.wired).toBe(false);
    expect(JSON.parse(fs.readFileSync(settings, "utf8")).hooks.Stop).toEqual({ weird: true });
  });
});
