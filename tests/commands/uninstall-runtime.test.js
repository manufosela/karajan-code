import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { collectRuntime } from "../../src/uninstall/runtime.js";
import { getKarajanHome, getOllamaComposePath, getSonarComposePath } from "../../src/utils/paths.js";

const box = (Id, Name, compose, ...volumes) => ({ Id, Name: `/${Name}`, Config: { Labels: compose ? { "com.docker.compose.project.config_files": compose } : {} }, Mounts: volumes.map((v) => ({ Type: "volume", Name: v })) });
const WATCHER = "/usr/bin/node /kj/src/cli.js watch start --foreground";
const BOARD = "/usr/bin/node /kj/packages/hu-board/src/server.js";
const SPACED = { execPath: "/opt/my tools/node", board: "/a b (x)/hu-board/src/server.js", scripts: ["/a b (x)/bin/kj.js"] };

describe("kj uninstall: containers and daemons (HU-5223)", () => {
  const watchers = join(getKarajanHome(), "watchers");
  const boardPid = join(getKarajanHome(), "hu-board.pid");
  let calls, signals, containers, processes;
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "ps") return { exitCode: 0, stdout: processes[args.at(-1)] };
    if (!containers) return { exitCode: 1, stdout: "", stderr: "spawn docker ENOENT" };
    return { exitCode: 0, stdout: args[0] === "ps" ? containers.map((c) => c.Id).join("\n") : JSON.stringify(containers) };
  };
  const collect = (install) => collectRuntime({ run, install, signal: (pid, name) => {
    if (name) signals.push([pid, name]);
    else if (!processes[pid]) throw new Error("ESRCH");
  } });
  const leftOf = ({ left }) => left.map(({ what, why }) => `${what}: ${why}`).join("\n");

  beforeEach(async () => {
    [calls, signals, processes] = [[], [], { 11: WATCHER, 12: "vim notes.txt", 14: BOARD }];
    containers = [
      box("id-sonar", "my-sonar", getSonarComposePath(), "karajan_sonar_data"),
      box("id-db", "karajan-sonarqube-db", "/home/x/sonarqube/docker-compose.yml", "db_data"),
      box("id-ollama", "kj-ollama", getOllamaComposePath()),
      box("id-other", "postgres", null),
    ];
    await rm(watchers, { recursive: true, force: true });
    await mkdir(watchers, { recursive: true });
    await Promise.all([[11, "mine"], [12, "reused"], [13, "dead"]].map(([pid, slug]) => writeFile(join(watchers, `${slug}.pid`), String(pid))));
    await writeFile(boardPid, "14");
  });

  it("collecting only reads; applying removes its containers by id, never a volume, and leaves what is foreign", async () => {
    const plan = await collect();
    expect(plan.items.map((i) => i.what)).toEqual(["container my-sonar (id-sonar)", "container kj-ollama (id-ollama)", "HU Board (pid 14)", "project watcher (pid 11)"]);
    expect(calls.map((c) => c.slice(0, 2).join(" ")).filter((c) => !["docker ps", "docker inspect", "ps -ww"].includes(c))).toEqual([]);
    expect(signals).toEqual([]);
    for (const item of plan.items) await item.apply();
    expect(calls.filter((c) => c[1] === "rm")).toEqual([["docker", "rm", "-f", "id-sonar"], ["docker", "rm", "-f", "id-ollama"]]);
    expect(calls.flat().filter((arg) => /volume|^-v$/.test(arg))).toEqual([]);
    expect(signals).toEqual([[14, "SIGTERM"], [11, "SIGTERM"]]);
    expect([boardPid, join(watchers, "mine.pid")].map((f) => existsSync(f))).toEqual([false, false]);
    expect(leftOf(plan)).toMatch(/karajan-sonarqube-db: not from kj's compose[\s\S]*docker volume rm karajan_sonar_data\n[\s\S]*pid 12.*not kj's/);
    expect(leftOf(plan)).not.toMatch(/postgres|pid 13/);
  });

  it("owns a process only when its command executes kj's script, also under a path with spaces", async () => {
    const daemons = async (install) => (await collect(install)).items.filter((i) => i.kind === "daemon");
    for (const [script, install] of [[BOARD.split(" ")[1]], [SPACED.board, SPACED]]) {
      Object.assign(processes, { 14: `vim ${script}`, 11: `node /tmp/other.js "${script}"` });
      expect(await daemons(install)).toEqual([]);
      Object.assign(processes, { 14: `/opt/bin/node --enable-source-maps ${script}`, 11: "/usr/local/bin/kj watch start --foreground" });
      expect(await daemons(install)).toHaveLength(2);
    }
    Object.assign(processes, { 14: `${SPACED.execPath} ${SPACED.board}`, 11: `${SPACED.execPath} ${SPACED.scripts[0]} watch start` });
    expect(await daemons(SPACED)).toHaveLength(2);
  });

  it("without docker says it in one line, plans the daemons, signals only a pid still kj's and keeps a reused pid file", async () => {
    containers = null;
    const { items: daemons, left } = await collect();
    expect(daemons.map((i) => i.kind)).toEqual(["daemon", "daemon"]);
    expect(left.filter(({ what }) => what.includes("docker"))).toHaveLength(1);
    const planned = processes;
    processes = { 11: "vim", 14: "vim" };
    for (const item of daemons) await expect(item.apply()).rejects.toThrow(/no longer/);
    expect(signals).toEqual([]);
    processes = planned;
    const files = [boardPid, join(watchers, "mine.pid")];
    await Promise.all(files.map((f) => writeFile(f, "99")));
    for (const item of daemons) await item.apply();
    expect(signals).toEqual([[14, "SIGTERM"], [11, "SIGTERM"]]);
    expect(files.map((f) => existsSync(f))).toEqual([true, true]);
  });
});
