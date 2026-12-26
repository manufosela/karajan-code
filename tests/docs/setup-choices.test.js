/**
 * docs/prompts/start.md tells the user what the setup installs and how to leave
 * each piece out. A tool or an opt-out kj gains must show up there, and one it
 * drops must go.
 */
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { registerMeta } from "../../src/cli/register-meta.js";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { __test as installTools } from "../../src/commands/install-tools.js";

const read = (name) => readFileSync(new URL(`../../docs/prompts/${name}.md`, import.meta.url), "utf8");
const section = (text, heading) => text.split(/^## /m).find((part) => part.startsWith(heading)) ?? "";
const sorted = (items) => [...new Set(items)].toSorted();

const choices = section(read("start"), "1. Show what is coming");
const offered = [...choices.matchAll(/^\| (?!Item|-)([^|]+?) \|/gm)].map(([, name]) => name.toLowerCase().replace("sonarqube", "sonar"));

const program = new Command();
registerPipeline(program, { pkgVersion: "0.0.0" });
registerMeta(program, { pkgVersion: "0.0.0" });
const command = (...path) => path.reduce((parent, name) => parent.commands.find((c) => c.name() === name), program);
const optOuts = (cmd) => cmd.options.filter((o) => o.negate).map((o) => o.long);
const documented = (cmd) => [...choices.matchAll(new RegExp(`\`${cmd} (--no-[a-z-]+)\``, "g"))].map(([, flag]) => flag);

// Told as always part of Karajan, or as something the user installs by hand.
const NOT_OFFERED = ["git", "agent-cli", "docker"];
// kj init opt-outs that install nothing on the machine.
const NOT_INSTALLS = ["--no-interactive", "--no-ai-trash", "--no-harden", "--no-rulesync"];

describe("the setup choices in docs/prompts", () => {
  it("offers every tool kj installs, plus Ollama", () => {
    expect(sorted([...offered, ...NOT_OFFERED])).toEqual(sorted([...installTools.ALL_TOOLS, "ollama"]));
  });

  it("names every kj init opt-out that skips an install, and no other", () => {
    expect(sorted(documented("kj init"))).toEqual(sorted(optOuts(command("init")).filter((flag) => !NOT_INSTALLS.includes(flag))));
  });

  it("puts each kj init opt-out on the row of the tool it skips", () => {
    const rows = choices.toLowerCase().split("\n");
    for (const flag of documented("kj init")) {
      const tool = flag.replace("--no-", "");
      expect(rows.find((row) => row.startsWith(`| ${tool}`)), flag).toContain(`kj init ${flag}`);
    }
  });

  it("names a kj env install opt-out that exists", () => {
    expect(documented("kj env install")).toEqual(["--no-rag"]);
    expect(optOuts(command("env", "install"))).toContain("--no-rag");
  });

  it("install-machine.md lists the --only names, all but sonar", () => {
    const only = /with names from([\s\S]+?)\. `agent-cli`/.exec(read("install-machine"))?.[1] ?? "";
    expect(sorted([...only.matchAll(/`([a-z-]+)`/g)].map(([, name]) => name))).toEqual(sorted(installTools.ALL_TOOLS.filter((tool) => tool !== "sonar")));
  });

  it("go.md gives its notice before the first step, without waiting for an answer", () => {
    const go = read("go");
    expect(go.indexOf("## Before step 1")).toBeGreaterThan(-1);
    expect(go.indexOf("## Before step 1")).toBeLessThan(go.indexOf("## Steps"));
    expect(section(go, "Before step 1")).toMatch(/do not wait for an answer/);
  });
});
