import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeScenarioProject } from "../scenarios/helpers/scenario-project.js";
import { makeGovernedRepo } from "./helpers/governed-repo.js";
import { runKj } from "./helpers/spawn-kj.js";
import { makeTmpProject } from "./helpers/tmp-project.js";
import { SONAR_PRELOAD } from "../_helpers/fake-sonar-for-kj.js";
import { removeFolder } from "../_helpers/remove-folder.js";

const flags = ["--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-ai-trash", "--no-rulesync"];
const files = [".karajan/coder-rules.md", ".karajan/review-rules.md", ".karajan/atril.lock.json"];
let root, originalPath, project;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6387-"));
  originalPath = process.env.PATH;
  for (const [command, code] of [["docker", 1], ["curl", 7]]) {
    fs.writeFileSync(path.join(root, command), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${path.join(root, command + ".log")}'\nexit ${code}\n`, { mode: 0o755 });
  }
  process.env.PATH = `${root}${path.delimiter}${originalPath}`;
});
afterEach(() => {
  process.env.PATH = originalPath;
  project?.cleanup();
  project = undefined;
  removeFolder(root);
});
const calls = (command) => {
  const file = path.join(root, `${command}.log`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};
const runScenario = (p, ...args) => {
  const result = spawnSync("kj", args, { cwd: p.dir, env: p.env, encoding: "utf8", timeout: 60_000 });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
};
const setupScenario = () => {
  const p = makeScenarioProject({ prefix: "kj-hu6387-scenario-" });
  for (const name of ["KJ_NO_CONTRACT_REVIEW", "VITEST_WORKER_ID", "SONAR_TOKEN", "SONAR_HOST_URL", "CODEX_HOME"]) delete p.env[name];
  p.env.HOME = p.root;
  p.env.GIT_CONFIG_GLOBAL = "/dev/null";
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "roles:\n  coder:\n    provider: claude\n  reviewer:\n    provider: codex\nsonarqube:\n  enabled: false\n");
  fs.writeFileSync(path.join(p.root, "bin", "codex"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'codex 1.0'; exit 0; fi\necho '{\"approved\":true,\"blocking_issues\":[],\"non_blocking_suggestions\":[],\"summary\":\"MARKER_REVIEW_APPROVED\"}'\n", { mode: 0o755 });
  p.git("checkout", "-qb", "chore/setup");
  return p;
};

describe("HU-6387 child processes cannot reach real SonarQube", () => {
  it("removes the shared tools when their process exits after failure", () => {
    const helper = new URL("../_helpers/fake-sonar-for-kj.js", import.meta.url).href;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `import { sharedFakeSonarBin } from ${JSON.stringify(helper)}; console.log(sharedFakeSonarBin()); process.exitCode = 1;`], { encoding: "utf8" });
    expect(child.status).toBe(1);
    expect(fs.existsSync(child.stdout.trim())).toBe(false);
  });

  it("intercepts both default hostnames and forwards other addresses", async () => {
    const server = http.createServer((req, res) => res.end("MARKER_FORWARDED"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const script = `for (const url of ${JSON.stringify(["http://localhost:9000/api/system/status", "http://127.0.0.1:9000/api/system/status"])}.concat(process.argv[1])) console.log(await (await fetch(url)).text())`;
      const result = await new Promise((resolve) => execFile(process.execPath, ["--import", SONAR_PRELOAD, "--input-type=module", "-e", script, `http://127.0.0.1:${server.address().port}/`], (error, stdout, stderr) => resolve({ error, stdout, stderr })));
      expect(result.error, result.stderr).toBeNull();
      expect(result.stdout.trim().split("\n")).toEqual(['{"status":"UP"}', '{"status":"UP"}', "MARKER_FORWARDED"]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
  it("isolates the rules contract harden while committing the loose files", () => {
    project = setupScenario();
    const init = runScenario(project, "init", ...flags);
    const identity = runScenario(project, "identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local");
    project.git("rm", "--cached", "--ignore-unmatch", "--", ...files);
    if (project.git("diff", "--cached", "--name-only").trim()) project.git("commit", "--no-verify", "-qm", "chore: untrack rules");
    fs.mkdirSync(path.join(project.dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(project.dir, "src/person.js"), "export const MARKER_DIRTY_HU6387 = 1;\n");
    fs.appendFileSync(path.join(project.dir, "package.json"), " \n");
    const before = project.git("rev-parse", "HEAD").trim();
    const harden = runScenario(project, "harden");
    const log = project.git("log", "--format=%s", `${before}..HEAD`);
    const changed = project.git("diff", "--name-only", before, "HEAD");
    expect(calls("docker")).not.toMatch(/\b(compose|start|restart|run)\b/);
    expect(calls("curl")).not.toMatch(/:9000\b/);
    expect(`${init.output}${identity.output}${harden.output}`).not.toContain("SonarQube is starting");
    expect(init.status, init.output).toBe(0);
    expect(identity.status, identity.output).toBe(0);
    expect(harden.status, harden.output).toBe(0);
    expect(log).toMatch(/chore\(kj\)/);
    for (const file of files) expect(changed.split("\n")).toContain(file);
    expect(changed.split("\n")).not.toContain("src/person.js");
    expect(changed.split("\n")).not.toContain("package.json");
  }, 180_000);

  it("isolates the governed repository's first harden", () => {
    project = makeGovernedRepo();
    const card = project.kj("hu", "add", "Adopt kj in this repo", "--ac", "kj governs this repo");
    const id = /HU-\d+/.exec(card.output)?.[0];
    expect(id, card.output).toBeTruthy();
    project.git("checkout", "-q", "-b", `chore/${id}-adopt-kj`);
    const harden = project.kj("harden", "--json");
    expect(calls("docker")).not.toMatch(/\b(compose|start|restart|run)\b/);
    expect(calls("curl")).not.toMatch(/:9000\b/);
    expect(harden.output).not.toContain("SonarQube is starting");
    expect(harden.ok, harden.output).toBe(true);
    expect(project.git("log", "-1", "--format=%s")).toMatch(/^chore\(kj\)/);
  }, 300_000);

  it("isolates doctor spawned through runKj", () => {
    project = makeTmpProject();
    const result = runKj(["doctor", "--check-only"], { cwd: project.projectDir, timeoutMs: 60_000 });
    expect(calls("docker")).not.toMatch(/\b(compose|start|restart|run)\b/);
    expect(calls("curl")).not.toMatch(/:9000\b/);
    expect(`${result.stdout}${result.stderr}`).not.toContain("SonarQube is starting");
    expect([0, 1, 2]).toContain(result.exitCode);
  }, 90_000);

  it("isolates an explicit request to start the default SonarQube", () => {
    project = setupScenario();
    const result = runScenario(project, "sonar", "start");
    expect(calls("docker")).toBe("");
    expect(calls("curl")).toBe("");
    expect(result.output).not.toContain("SonarQube is starting");
  }, 90_000);
});
