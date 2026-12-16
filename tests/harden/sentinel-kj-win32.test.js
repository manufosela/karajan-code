// HU-5795 (#5795): on Windows kj is kj.cmd, so the Sentinel has to run it through cmd.exe.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { quoteKjArg, runKj, startKj } from "../../src/harden/sentinel/sentinel-lib.mjs";

const DIR = fileURLToPath(new URL("../../src/harden/sentinel/", import.meta.url));

describe("quoteKjArg", () => {
  it.each([
    ["plain", String.raw`^^^"plain^^^"`],
    ["two words", String.raw`^^^"two^^^ words^^^"`],
    [`{"a":"b c"}`, String.raw`^^^"{\^^^"a\^^^":\^^^"b^^^ c\^^^"}^^^"`],
    ["a&b|c%d^e!f", String.raw`^^^"a^^^&b^^^|c^^^%d^^^^e^^^!f^^^"`],
    ["dir\\", String.raw`^^^"dir\\^^^"`],
    ['a\\"b', String.raw`^^^"a\\\^^^"b^^^"`],
  ])("escapes %s for cmd.exe and the .cmd shim", (arg, expected) => {
    expect(quoteKjArg(arg)).toBe(expected);
  });

  it("keeps what follows a newline, which cmd.exe would drop", () => {
    expect(quoteKjArg("a\r\nb\nc")).toBe(quoteKjArg("a ; b ; c"));
  });
});

describe.each([["runKj", runKj], ["startKj", startKj]])("%s", (_name, kj) => {
  const opts = { cwd: "/repo", encoding: "utf8" };

  it("on win32 hands the shell one command line and no args array", () => {
    const run = vi.fn(() => "result");
    expect(kj(["hu", "take", "HU-1"], opts, { platform: "win32", run })).toBe("result");
    const line = ["kj", ...["hu", "take", "HU-1"].map(quoteKjArg)].join(" ");
    expect(run.mock.calls).toEqual([[line, { ...opts, shell: true }]]);
  });

  it("elsewhere runs kj directly, unchanged", () => {
    const run = vi.fn();
    kj(["hu", "take", "HU-1"], opts, { platform: "linux", run });
    expect(run.mock.calls).toEqual([["kj", ["hu", "take", "HU-1"], opts]]);
  });
});

describe("sentinel sources", () => {
  it("no script spawns kj without the helper", () => {
    const direct = /spawn(Sync)?\(\s*["']kj["']|run: spawn(Sync)?\b/;
    const offenders = fs.readdirSync(DIR).filter((f) => direct.test(fs.readFileSync(DIR + f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
