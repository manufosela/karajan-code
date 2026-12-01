import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "../../packages/ai-trash/src/atomic-write.js";
import { LEGACY_HOOK_COMMAND, USER_HOOK_COMMAND } from "../../packages/ai-trash/src/install.js";
import { uninstallCommand } from "../../src/commands/uninstall.js";

const HUMAN = { env: {}, tty: true, ancestry: { pid: 9, platform: "linux", readProc: () => ({ ppid: 1, cmd: "bash" }) } };
const server = (dir, file = "src/mcp/server.js") => ({ command: "node", args: [`${dir}/${file}`], cwd: dir });
const hooks = (...entries) => `${JSON.stringify({ theme: "dark", hooks: { PreToolUse: entries.map((commands) => ({ matcher: "Bash", hooks: commands.map((command) => ({ type: "command", command })) })) } }, null, 2)}\n`;
const servers = (own, local) => `${JSON.stringify({ mcpServers: { ...own, mine: server("/x") }, projects: { "/p": { mcpServers: local }, "/q": { mcpServers: { "karajan-mcp": server("/x", "other.js") } } } }, null, 2)}\n`;
const BLOCK = '\n# BEGIN karajan-mcp\n[mcp_servers."karajan-mcp"]\ncommand = "node"\n# END karajan-mcp\n';
const [SETTINGS, CLAUDE, CODEX, BASHRC] = [".claude/settings.json", ".claude.json", ".codex/config.toml", ".bashrc"];
const FOREIGN = { [SETTINGS]: hooks(["my-guard"]), [CLAUDE]: servers({}, {}), [CODEX]: 'model = "o"\n', [BASHRC]: "export A=1\nexport B=2\n" };
const WITH_KJ = {
  [SETTINGS]: hooks(["my-guard", USER_HOOK_COMMAND], [LEGACY_HOOK_COMMAND]),
  [CLAUDE]: servers({ "karajan-mcp": server("/kj") },{ "kj-rag": { command: "kj-rag-mcp" } }),
  [CODEX]: `model = "o"\n${BLOCK}`,
  [BASHRC]: 'export A=1\n\n# karajan-code env\n[ -f "/k/karajan.env" ] && source "/k/karajan.env"\nexport B=2\n',
};

describe("kj uninstall (HU-5200)", () => {
  let home, out;
  const write = async (files) => { for (const [file, text] of Object.entries(files)) { await mkdir(dirname(join(home, file)), { recursive: true }); await writeFile(join(home, file), text); } };
  const files = async () => Object.fromEntries(await Promise.all(Object.keys(FOREIGN).map(async (file) => [file, await readFile(join(home, file), "utf8")])));
  const noDocker = { run: async () => ({ exitCode: 1, stdout: "", stderr: "" }) };
  const uninstall = (opts) => uninstallCommand({ home, env: {}, human: HUMAN, runtime: noDocker, print: (text) => out.push(text), ...opts });
  beforeEach(async () => {
    [home, out] = [await mkdtemp(join(tmpdir(), "kj-uninstall-")), []];
    await write(WITH_KJ);
  });

  it("without --yes prints the plan and changes nothing", async () => {
    expect((await uninstall()).items.map((i) => i.kind)).toEqual(["hook", "mcp", "mcp", "shell"]);
    expect(await files()).toEqual(WITH_KJ);
    expect(out.join("\n")).toMatch(/would remove: karajan-mcp \(user\), kj-rag \(\/p\)[\s\S]*left: docker containers[\s\S]*npm rm -g/);
  });

  it("--yes removes kj's lines and keeps the foreign ones byte for byte", async () => {
    expect((await uninstall({ yes: true })).failed).toBe(0);
    expect(await files()).toEqual(FOREIGN);
  });

  it("--yes is refused to an agent session", async () => {
    await expect(uninstall({ yes: true, human: { ...HUMAN, env: { CLAUDECODE: "1" } } })).rejects.toThrow(/acto humano/);
    expect(await files()).toEqual(WITH_KJ);
  });

  it("a removal that fails is said and the others go on", async () => {
    const failing = async (file, ...rest) => { if (file.endsWith("settings.json")) throw new Error("no permission"); return writeFileAtomic(file, ...rest); };
    expect((await uninstall({ yes: true, write: failing })).failed).toBe(1);
    expect(out.join("\n")).toMatch(/✗ kj-trash hook.*no permission/);
    expect(await files()).toEqual({ ...FOREIGN, [SETTINGS]: WITH_KJ[SETTINGS] });
  });

  it("leaves, and says, what it cannot take out without touching foreign text", async () => {
    const odd = { [SETTINGS]: "{ broken", [CLAUDE]: WITH_KJ[CLAUDE].replace("{", "{ "), [CODEX]: `${BLOCK.replace("# END", "[mine]\na = 1\n# END")}`, [BASHRC]: "# karajan-code env\nexport MINE=1\n" };
    await write(odd);
    const { items, left } = await uninstall({ yes: true });
    expect([items, await files()]).toEqual([[], odd]);
    expect(left.map(({ what }) => what)).toEqual(expect.arrayContaining(Object.keys(odd).map((file) => join(home, file))));
  });
});
