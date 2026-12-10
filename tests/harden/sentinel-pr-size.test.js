// KJC-TSK-0910: el Sentinel dice el tamano de la rama mientras se edita, una
// vez por umbral, como contexto y nunca como bloqueo. El kj es un doble en el
// PATH: la suite no depende del kj instalado en la maquina.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";

let dir, bin, post;
const fakeKj = (size) => fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\necho '${JSON.stringify({ exempt: 0, base: "main", ...size })}'\n`, { mode: 0o755 });
const fakeSize = (added, net = added, testAdded = 10) => fakeKj({ added, net, testAdded });
const edit = () => spawnSync("node", [post], {
  input: JSON.stringify({ session_id: "s1", tool_name: "Edit", tool_input: { file_path: path.join(dir, "src", "a.js") } }),
  encoding: "utf8", cwd: dir, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
});
const note = (res) => (res.stdout ? JSON.parse(res.stdout).hookSpecificOutput.additionalContext : null);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sen-size-"));
  bin = path.join(dir, "fakebin");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "a.js"), "x\n");
  execSync("git init -q -b main && git config user.email a@b.c && git config user.name t && git add -A && git commit -q -m init", { cwd: dir });
  installSentinelHooks({ projectDir: dir, logger: { info() {} } });
  placeGuardCopies(dir);
  post = path.join(dir, ".karajan", "harness", "posttooluse.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("sentinel × branch size", () => {
  it("under 150, nothing is said", () => {
    fakeSize(90);
    const res = edit();
    expect(res.status).toBe(0);
    expect(note(res)).toBeNull();
  });

  // KJC-BUG-0435: the CI gate counts net lines; a rewrite in place is not growth.
  it("measures net lines, as CI does: a rewrite in place says nothing", () => {
    fakeSize(260, 40);
    expect(note(edit())).toBeNull();
  });

  it("past 150 it says so once, as context, and exits 0", () => {
    fakeSize(160);
    const first = edit();
    expect(first.status).toBe(0);
    expect(note(first)).toMatch(/160 lineas.*150/);
    expect(note(edit())).toBeNull(); // once per threshold
  });

  it("past 200 it says so again, naming the CI limit", () => {
    fakeSize(160);
    edit();
    fakeSize(210);
    expect(note(edit())).toMatch(/210 lineas.*200 del CI/);
  });

  // HU-5590: code and tests have their own limits (200 and 400). HU-5655: budget lines by language, absent in an older kj.
  const fakeSplit = (code, tests, budgets = {}) => fakeKj({ added: code + tests, net: code + tests, codeNet: code, testNet: tests, testAdded: tests, ...budgets });

  it("measures code and tests apart: 180 of code and 300 of tests is only past the code ideal", () => {
    fakeSplit(180, 300);
    const said = note(edit());
    expect(said).toMatch(/180 lineas netas de codigo y 300 de tests.*150/);
    expect(said).not.toMatch(/200 del CI|400/);
  });

  it("a kj without testNet never judges the test limit on gross additions", () => {
    fakeSize(510, 100, 410);
    expect(note(edit())).toBeNull();
    fakeSplit(20, 410);
    expect(note(edit())).toMatch(/tests pasan el limite de 400 del CI/);
  });

  it("a kj without testNet gives its total net and labels its test lines as gross additions", () => {
    fakeSize(160, 160, 30);
    const said = note(edit());
    expect(said).toMatch(/160 lineas netas contables \(30 de tests, en bruto\).*150/);
    expect(said).not.toMatch(/de codigo/);
  });

  it("tests past their 400 limit say so once, naming the test limit", () => {
    fakeSplit(20, 410);
    expect(note(edit())).toMatch(/20 lineas netas de codigo y 410 de tests.*tests pasan el limite de 400 del CI/);
    expect(note(edit())).toBeNull();
  });

  it("judges the budget lines by language and names them next to the raw ones; an older kj, the raw ones", () => {
    fakeSplit(300, 600, { codeBudget: 150, testBudget: 300 }); // Swift: half the lines
    expect(note(edit())).toBeNull();
    fakeSplit(331, 802, { codeBudget: 170.66666666666666, testBudget: 401 }); // 300 Swift and 31 Kotlin lines
    expect(note(edit())).toMatch(/331 lineas netas de codigo \(170\.67 lineas de presupuesto por lenguaje\) y 802 de tests \(401 lineas de presupuesto por lenguaje\); pasa de 150.*tests pasan el limite de 400/);
    fakeSplit(300, 600); // no budget lines: the raw ones are judged, as before
    expect(note(edit())).toMatch(/300 lineas netas de codigo y 600 de tests; pasa el limite de 200 del CI/);
  });
});
