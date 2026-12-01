// HU-5202: a CLAUDE.md or GEMINI.md that imports AGENTS.md is the person's; the rest migrate only without loss.
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateLegacyAgentFiles, migrationLine } from "../../src/environment/agents-md.js";

let dir;
const read = (f) => readFileSync(join(dir, f), "utf8");
const write = (f, text) => writeFileSync(join(dir, f), text);
const block = (id, body) => `<!-- >>> kj:managed:${id} v1 >>> (note) -->\n${body}\n<!-- <<< kj:managed:${id} <<< -->`;
const migrate = (opts = {}) => migrateLegacyAgentFiles({ projectDir: dir, ...opts });

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-keep-claude-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the migration loses nothing (HU-5202)", () => {
  it.each(["CLAUDE.md", "GEMINI.md"])("a %s that imports AGENTS.md loses only the kj blocks", (file) => {
    const text = `\n@./AGENTS.md\n\n${block("playbook", "method")}\n\n  Mine.  \n${block("guidelines", "rules")}`;
    write("AGENTS.md", "# Rules\n");
    write(file, text);
    expect(migrate({ dryRun: true })).toEqual([]);
    expect(read(file)).toBe(text);
    expect(migrate()).toEqual([]);
    expect([read(file), read("AGENTS.md")]).toEqual(["\n@./AGENTS.md\n\n\n  Mine.  \n", "# Rules\n"]);
  });

  it.each([["CLAUDE.md", "AGENTS.md"], ["AGENTS.md", "CLAUDE.md"]])("the link %s -> %s is left alone", (link, target) => {
    write(target, "# Rules\n\nBe kind.\n");
    symlinkSync(target, join(dir, link));
    expect(migrate()).toEqual([]);
    expect(lstatSync(join(dir, link)).isSymbolicLink()).toBe(true);
    expect(read(link)).toBe("# Rules\n\nBe kind.\n");
  });

  it("an AGENTS.md that cannot be written leaves CLAUDE.md as it was", () => {
    symlinkSync(join(dir, "gone", "AGENTS.md"), join(dir, "AGENTS.md")); // dangling: the write fails
    write("CLAUDE.md", "Be kind.\n");
    expect(() => migrate()).toThrow(/ENOENT/);
    expect(read("CLAUDE.md")).toBe("Be kind.\n");
  });

  it.each([
    ["an indented line the move would trim", "Example:\n\n    npm test\n\nMore.\n", "# Rules\n"],
    ["an unclosed kj block", "Mine.\n\n<!-- >>> kj:managed:playbook v1 >>> (note) -->\nAlso mine.\n", "# Rules\n"],
    ["an unclosed kj block in AGENTS.md", "Mine.\n", "<!-- >>> kj:managed:playbook v1 >>> (note) -->\n"],
  ])("%s keeps the file, touches nothing and is said in one line", (_, text, agents) => {
    write("AGENTS.md", agents);
    write("CLAUDE.md", text);
    const [kept] = migrate();
    expect(kept).toEqual({ file: "CLAUDE.md", moved: 0, kept: true });
    expect([read("CLAUDE.md"), read("AGENTS.md")]).toEqual([text, agents]);
    expect(migrationLine(kept)).toMatch(/^CLAUDE\.md kept: .*without loss/);
  });

  it("a line AGENTS.md only holds inside a kj block moves too: kj regenerates that block", () => {
    const agents = block("playbook", "\nBe kind.\n");
    write("AGENTS.md", `${agents}\n`);
    write("CLAUDE.md", "Be kind.\r\n\r\nBe brief.\r\n");
    expect(migrate().map((m) => [m, migrationLine(m), migrationLine(m, true)])).toEqual([[{ file: "CLAUDE.md", moved: 2 }, ...["moved", "would move"].map((verb) => `CLAUDE.md: ${verb} into AGENTS.md (2 paragraph(s) written by hand)`)]]);
    expect(read("AGENTS.md")).toBe(`${agents}\n\nBe kind.\n\nBe brief.\n`);
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(false);
  });
});
