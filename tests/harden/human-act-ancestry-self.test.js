// HU-5662: agentAncestry starts at the parent of the kj process so kj's own
// command line (e.g. `kj agents set solomon agy --global`) is never mistaken
// for an agent ancestor. Real agent ancestors still refuse on Linux (/proc),
// macOS (ps) and Windows, unreadable ancestry still fails closed, and the
// refusal names the matched ancestor, never kj itself.
import { describe, expect, it } from "vitest";
import { agentAncestry, humanAct, refuseAgentSession } from "../../src/harden/human-act.js";

const PROVIDERS = ["claude", "codex", "copilot", "gemini", "opencode", "agy"];
const chain = (cmds) => (pid) => cmds[pid] ?? { ppid: 1, cmd: "init" };
const winRows = (rows) => () => rows.map(([ProcessId, ParentProcessId, Name, CommandLine]) => ({ ProcessId, ParentProcessId, Name, CommandLine }));
const humanCtx = (ancestry) => ({ env: {}, tty: true, ancestry });

describe("agentAncestry skips kj's own command line (HU-5662)", () => {
  it("ignores kj's own command line on Linux (/proc) for every assignable agent provider", () => {
    for (const provider of PROVIDERS) {
      const ancestry = {
        pid: 400,
        platform: "linux",
        readProc: chain({
          400: { ppid: 350, cmd: `node /usr/local/bin/kj agents set solomon ${provider} --global` },
          350: { ppid: 1, cmd: "bash" },
        }),
      };
      expect(agentAncestry(ancestry)).toEqual({ agent: false });
      expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).not.toThrow();
      expect(() => humanAct("agents-set", { ...humanCtx(ancestry), confirm: (nonce) => nonce })).not.toThrow();
    }
  });

  it("ignores kj's own command line on macOS (ps) when parent is a human shell", () => {
    const outputs = {
      400: "  350 node /usr/local/bin/kj agents set solomon agy --global\n",
      350: "    1 -zsh\n",
    };
    const ancestry = { pid: 400, platform: "darwin", hasProc: false, ps: (pid) => outputs[pid] };
    expect(agentAncestry(ancestry)).toEqual({ agent: false });
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).not.toThrow();
  });

  it("ignores kj's own command line on Windows when parent is a human shell", () => {
    const winTable = winRows([
      [400, 350, "node.exe", "node kj agents set solomon agy --global"],
      [350, 300, "pwsh.exe", "pwsh"],
      [300, 4, "explorer.exe", "C:\\Windows\\explorer.exe"],
    ]);
    const ancestry = { pid: 400, platform: "win32", winTable };
    expect(agentAncestry(ancestry)).toEqual({ agent: false });
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).not.toThrow();
  });

  it("ignores kj's own command line when kj sits directly under pid 1", () => {
    const ancestry = {
      pid: 400,
      platform: "linux",
      readProc: chain({ 400: { ppid: 1, cmd: "node /usr/local/bin/kj agents set solomon agy --global" } }),
    };
    expect(agentAncestry(ancestry)).toEqual({ agent: false });
  });
});

describe("agent ancestors still refuse and the refusal names the ancestor, never kj (HU-5662)", () => {
  it("refuses on Linux (/proc) when the parent is an agent, naming the parent and never kj", () => {
    const ancestry = {
      pid: 400,
      platform: "linux",
      readProc: chain({
        400: { ppid: 350, cmd: "node /usr/local/bin/kj agents set solomon agy --global" },
        350: { ppid: 1, cmd: "claude --session" },
      }),
    };
    const result = agentAncestry(ancestry);
    expect(result).toEqual({ agent: true, match: "claude --session" });
    expect(result.match).not.toContain("kj");
    let thrown = null;
    try { refuseAgentSession("kj agents set", humanCtx(ancestry)); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).toMatch(/desciende de un agente \(claude --session\)/);
    expect(thrown.message).not.toContain("solomon agy --global");
    expect(thrown.message).not.toContain("/usr/local/bin/kj");
  });

  it("refuses on Linux (/proc) when a deeper ancestor is an agent, even if kj names the same agent", () => {
    const ancestry = {
      pid: 400,
      platform: "linux",
      readProc: chain({
        400: { ppid: 350, cmd: "node /usr/local/bin/kj agents set coder codex --global" },
        350: { ppid: 300, cmd: "bash -c kj" },
        300: { ppid: 1, cmd: "codex --yolo" },
      }),
    };
    const result = agentAncestry(ancestry);
    expect(result).toEqual({ agent: true, match: "codex --yolo" });
    expect(result.match).not.toContain("kj");
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/desciende de un agente \(codex --yolo\)/);
  });

  it("refuses on macOS (ps) when an ancestor is an agent, naming the ancestor and never kj", () => {
    const outputs = {
      400: "  350 node /usr/local/bin/kj agents set solomon agy --global\n",
      350: "  300 /bin/zsh\n",
      300: "    1 gemini --prompt fix\n",
    };
    const ancestry = { pid: 400, platform: "darwin", hasProc: false, ps: (pid) => outputs[pid] };
    const result = agentAncestry(ancestry);
    expect(result).toEqual({ agent: true, match: "gemini --prompt fix" });
    expect(result.match).not.toContain("kj");
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/desciende de un agente \(gemini --prompt fix\)/);
  });

  it("refuses on Windows when an ancestor is an agent, naming the ancestor and never kj", () => {
    const winTable = winRows([
      [400, 350, "node.exe", "node kj agents set solomon agy --global"],
      [350, 300, "pwsh.exe", "pwsh"],
      [300, 4, "opencode.exe", null],
    ]);
    const ancestry = { pid: 400, platform: "win32", winTable };
    const result = agentAncestry(ancestry);
    expect(result).toEqual({ agent: true, match: "opencode.exe" });
    expect(result.match).not.toContain("kj");
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/desciende de un agente \(opencode\.exe\)/);
  });

  it("humanAct refusal names the matched ancestor and never kj's own command line", () => {
    const ancestry = {
      pid: 400,
      platform: "linux",
      readProc: chain({
        400: { ppid: 350, cmd: "node /usr/local/bin/kj agents set solomon agy --global" },
        350: { ppid: 1, cmd: "copilot-agent --run" },
      }),
    };
    let thrown = null;
    try { humanAct("agents-set", { ...humanCtx(ancestry), confirm: (nonce) => nonce }); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).toMatch(/desciende de un agente \(copilot-agent --run\)/);
    expect(thrown.message).not.toContain("solomon agy --global");
    expect(thrown.message).not.toContain("/usr/local/bin/kj");
  });
});

describe("unreadable ancestry still fails closed (HU-5662)", () => {
  it("fails closed on Linux (/proc) when the parent cannot be read, even if kj's command line names an agent", () => {
    const readProc = (pid) => {
      if (pid === 400) return { ppid: 350, cmd: "node /usr/local/bin/kj agents set solomon agy --global" };
      throw new Error("EACCES");
    };
    const ancestry = { pid: 400, platform: "linux", readProc };
    expect(agentAncestry(ancestry)).toMatchObject({ agent: false, unknown: true });
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/no se pudo comprobar la ascendencia/);
  });

  it("fails closed on Linux (/proc) when kj's own process entry cannot be read", () => {
    const ancestry = { pid: 400, platform: "linux", readProc: () => { throw new Error("EACCES"); } };
    expect(agentAncestry(ancestry)).toMatchObject({ agent: false, unknown: true });
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/no se pudo comprobar la ascendencia/);
  });

  it("fails closed on macOS (ps) when the parent cannot be read, even if kj's command line names an agent", () => {
    const outputs = {
      400: "  350 node /usr/local/bin/kj agents set solomon agy --global\n",
      350: "",
    };
    const ancestry = { pid: 400, platform: "darwin", hasProc: false, ps: (pid) => outputs[pid] };
    expect(agentAncestry(ancestry)).toMatchObject({ agent: false, unknown: true });
    expect(() => refuseAgentSession("kj agents set", humanCtx(ancestry))).toThrow(/no se pudo comprobar la ascendencia/);
  });

  it("fails closed on Windows when the process table is unreadable or lacks kj's own pid", () => {
    const unreadable = { pid: 400, platform: "win32", winTable: () => { throw new Error("no powershell"); } };
    const missingSelf = { pid: 400, platform: "win32", winTable: winRows([[1, 0, "System", null]]) };
    expect(agentAncestry(unreadable)).toMatchObject({ agent: false, unknown: true });
    expect(() => refuseAgentSession("kj agents set", humanCtx(unreadable))).toThrow(/no se pudo comprobar la ascendencia/);
    expect(agentAncestry(missingSelf)).toMatchObject({ agent: false, unknown: true });
    expect(() => refuseAgentSession("kj agents set", humanCtx(missingSelf))).toThrow(/no se pudo comprobar la ascendencia/);
  });
});
