// HU-5194: runCommand forwards extendEnv to execa unchanged, and keeps execa's default otherwise.
import { describe, it, expect, vi } from "vitest";

const execaMock = vi.hoisted(() => vi.fn());
vi.mock("execa", () => ({ execa: execaMock }));

import { runCommand } from "../src/process.js";

const fakeSubprocess = () => Object.assign(Promise.resolve({ exitCode: 0, stdout: "", stderr: "" }), { finally: () => {} });

describe("runCommand extendEnv", () => {
  it("forwards extendEnv:false to execa", async () => {
    execaMock.mockReturnValue(fakeSubprocess());
    await runCommand("x", [], { extendEnv: false, env: { A: "1" } });
    expect(execaMock.mock.calls.at(-1)[2]).toMatchObject({ extendEnv: false, env: { A: "1" } });
  });

  it("does not set extendEnv for other callers", async () => {
    execaMock.mockReturnValue(fakeSubprocess());
    await runCommand("x", [], {});
    expect(execaMock.mock.calls.at(-1)[2]).not.toHaveProperty("extendEnv");
  });
});
