import { describe, expect, it } from "vitest";
import { parse } from "smol-toml";
import { upsertCodexMcpBlock } from "../scripts/codex-mcp-block.js";

const BLOCK = '[mcp_servers."karajan-mcp"]\ncommand = "node"\n[mcp_servers."karajan-mcp".env]\nKARAJAN_HOME = "/h"';
const MARKED = `# BEGIN karajan-mcp\n${BLOCK}\n# END karajan-mcp`;

describe("upsertCodexMcpBlock (HU-5142)", () => {
  it("appends one marked block to a clean file", () => {
    expect(upsertCodexMcpBlock('model = "x"\n', BLOCK, parse)).toBe(`model = "x"\n\n${MARKED}\n`);
  });

  it("writes only the block into an empty file", () => {
    expect(upsertCodexMcpBlock("", BLOCK, parse)).toBe(`${MARKED}\n`);
  });

  it("appends next to the user's own MCP server, whose table is not emptied", () => {
    const mine = '[mcp_servers.mine]\ncommand = "x"';
    expect(upsertCodexMcpBlock(`${mine}\n`, BLOCK, parse)).toBe(`${mine}\n\n${MARKED}\n`);
  });

  it("replaces its own block in place and keeps the rest byte for byte", () => {
    const before = 'model = "x"\n\n\n\n[profile]\nprompt = """\n[other]\n"""\n\n';
    const after = "\n\n\n[mine]  # comment\na = 1";
    const old = '# BEGIN karajan-mcp\n[mcp_servers."karajan-mcp"]\ncommand = "old"\n# END karajan-mcp';
    expect(upsertCodexMcpBlock(`${before}${old}${after}`, BLOCK, parse)).toBe(`${before}${MARKED}${after}`);
  });

  const table = '[mcp_servers."karajan-mcp"]\ncommand = "node"';
  it.each([
    ["an unmarked table, a stray END and a marked block", `${table}\n# END karajan-mcp\n[other]\na = 1\n${MARKED}\n`],
    ["a table outside the markers", `${MARKED}\n[mcp_servers.karajan-mcp.tools]\na = 1\n`],
    ["a stray BEGIN", "# BEGIN karajan-mcp\n[other]\na = 1\n"],
    ["a repeated block", `${MARKED}\n${MARKED}\n`],
    ["an END before the BEGIN", "# END karajan-mcp\n# BEGIN karajan-mcp\n"],
    ["a prompt that only mentions it (over-detection)", 'prompt = "use karajan-mcp"\n'],
    ["a result that is not valid TOML", "broken = [\n"],
    ["markers inside a multiline prompt", 'prompt = """\n# BEGIN karajan-mcp\nmine\n# END karajan-mcp\n"""\n'],
    ["a user's table between the markers", '# BEGIN karajan-mcp\n[mine]\na = 1\n# END karajan-mcp\n'],
    ["a user's key that the block would capture", `${MARKED}\nmine = 1\n`],
    ["an original that does not parse", "# BEGIN karajan-mcp\nbroken = [\n# END karajan-mcp\n"]
  ])("refuses to write with %s", (_label, toml) => {
    expect(upsertCodexMcpBlock(toml, BLOCK, parse)).toBeNull();
  });
});
