/**
 * HU-5178: a stack project whose review needs SonarQube, with a server, a scanner and a docker that break
 * as each case says. Its PATH holds the fakes and a few real tools only: no real docker can answer.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeSonar } from "../../e2e/fixtures/fake-sonar-server.js";
import { makeStackProject } from "./stack-project.js";

const SCANNER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-sonar-scanner.js");
const REAL_TOOLS = ["sh", "env", "git", "curl", "grep", "sed", "cat", "head", "tail", "tr", "cut", "sort", "dirname", "basename", "mktemp", "rm", "mkdir", "wc", "awk", "uname", "sysctl", "date", "find", "mv"];
export const ADMIN_PASSWORD = randomUUID();
/** A fake token built at runtime: written out, the privacy scan would take it for a real one. */
export const fakeToken = (name) => ["squ", name].join("_");

const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });

export const userRoutes = (state) => ({
  "/api/ce/submit": () => json({ taskId: ++state.scans }),
  "/api/ce/task": (id) => json({ task: { id, status: Number(id) > state.failedScans ? "SUCCESS" : "FAILED" } }),
  "/api/ce/activity_status": () => json({ pending: 0, inProgress: 0 }),
  "/api/issues/search": () => json({ total: state.issues.length, issues: state.issues }),
});
const adminRoutes = (state) => ({
  "/api/user_tokens/generate": () => {
    state.token = `squ_${randomUUID().replaceAll("-", "")}`;
    return json({ token: state.token });
  },
  "/api/user_tokens/revoke": () => json({}),
  "/api/users/change_password": () => json({}),
});

/** What the server answers, from the case's `state` at each request; only its token and the admin password log in. */
export function sonarServer(state) {
  const [forUser, forAdmin] = [userRoutes(state), adminRoutes(state)];
  return ({ pathname, searchParams }, req) => {
    if (pathname === "/api/system/status") return json({ status: state.starting-- > 0 ? "STARTING" : "UP" });
    const [user, pass] = atob((req.headers.authorization ?? "").replace("Basic ", "")).split(":");
    const isAdmin = user === "admin" && pass === ADMIN_PASSWORD;
    const accepted = isAdmin || (user === state.token && pass === "");
    if (pathname === "/api/authentication/validate") return json({ valid: accepted });
    if (!(pathname in forAdmin ? isAdmin : accepted)) return json({}, 401);
    return (forAdmin[pathname] ?? forUser[pathname])?.(searchParams.get("id"));
  };
}

const realTool = (name) => process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, name))
  .find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());

/** The project's PATH becomes its own bin: the fakes, node and a few real tools. No tool of the machine answers. */
export function isolatePath(p) {
  const bin = path.join(p.root, "bin");
  for (const [name, real] of [["node", process.execPath], ...REAL_TOOLS.map((tool) => [tool, realTool(tool)])]) {
    if (real) fs.symlinkSync(real, path.join(bin, name));
  }
  Object.assign(p.env, { PATH: bin, HOME: p.kjHome, KJ_NO_UPDATE_CHECK: "1" });
}

function isolateTools(p, { docker, origin }) {
  const bin = path.join(p.root, "bin");
  if (!docker) fs.rmSync(path.join(bin, "docker"));
  fs.writeFileSync(path.join(bin, "sonar-scanner"), `#!/bin/sh\nNODE_OPTIONS= exec "${process.execPath}" "${SCANNER}" "$@"\n`, { mode: 0o755 });
  isolatePath(p);
  for (const name of Object.keys(p.env)) if (/^(KJ_)?SONAR_/.test(name)) delete p.env[name];
  p.env.KJ_FAKE_ORIGIN = origin;
}

/** @param {{files?: object, staged: object, server?: object, token?: string, up?: boolean, docker?: boolean, gate?: boolean}} opts gate: the commit gate is on */
export async function makeSonarProject({ files = {}, staged, server = {}, token = fakeToken("good"), up = true, docker = true, gate = false, tools = [] }) {
  const state = { starting: 0, failedScans: 0, scans: 0, issues: [], token: fakeToken("good"), ...server };
  const sonar = await startFakeSonar({ respond: sonarServer(state) });
  if (!up) await sonar.stop();
  const p = makeStackProject({ files: { "package.json": '{"name":"scn","scripts":{"test":"true"}}\n', ...files }, tools });
  isolateTools(p, { docker, origin: sonar.url });
  fs.writeFileSync(path.join(p.kjHome, "sonar.admin-password"), ADMIN_PASSWORD);
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), JSON.stringify({
    rag: { exclude: ["**"] },
    sonarqube: { host: sonar.url, project_key: "scn", token, scanner: { command: "native" } },
  }));
  p.git("checkout", "-q", "-b", "chore/release-scn"); // exempt from card-first
  for (const args of gate ? [["harden"], ["review", "--install-gate"]] : []) {
    const r = p.kj(...args);
    if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  }
  p.git("add", "-A");
  p.git("commit", "-q", "--no-verify", "--allow-empty", "-m", "chore: setup");
  for (const [file, text] of Object.entries(staged)) p.write(file, text);
  p.git("add", ...Object.keys(staged));
  return {
    ...p, state,
    // Never spawnSync here: the server answers from this process.
    review: () => new Promise((done) => {
      execFile("kj", ["review", "--staged", "--reviewer", "fake", "feat: change"], { cwd: p.dir, env: p.fakeEnv(p.root), timeout: 120_000 },
        (error, stdout, stderr) => done({ status: error ? error.code : 0, output: stdout + stderr }));
    }),
    reviewerCalled: () => fs.existsSync(path.join(p.root, "fake-calls.log")),
    cleanup: async () => {
      p.cleanup();
      if (up) await sonar.stop();
    },
  };
}
