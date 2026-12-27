// KJC-TSK-0667 — the Windows installer must match the sh installer's
// npm-first contract: full product by default, SEA binary as explicit opt-in.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const script = readFileSync(`${process.cwd()}/scripts/install-binary.ps1`, "utf8");

describe("install-binary.ps1 npm-first parity — KJC-TSK-0667", () => {
  it("defaults to the npm route (full product)", () => {
    expect(script).toMatch(/npm install -g/);
    expect(script).toMatch(/full product/i);
  });

  it("gates the standalone binary behind KJ_STANDALONE and states its limits", () => {
    expect(script).toMatch(/KJ_STANDALONE/);
    expect(script).toMatch(/NO native-module features/i);
  });

  it("provisions the official Node LTS checksum-verified when Node is missing", () => {
    expect(script).toMatch(/SHASUMS256\.txt/);
    expect(script).toMatch(/node-v\[0-9\.\]\+-win-x64\\\.zip/);
    expect(script).toMatch(/Get-FileHash/);
    expect(script).toMatch(/checksum mismatch/i);
  });

  it("stages the install and keeps the previous one recoverable (backup + restore)", () => {
    expect(script).toMatch(/\.staging\./);
    expect(script).toMatch(/\.old\./);
    expect(script).toMatch(/previous install restored/i);
  });

  it("requires Node >= 22.12, same floor as the sh installer", () => {
    expect(script).toMatch(/nodeMajor = 22/);
    expect(script).toMatch(/nodeMinMinor = 12/);
  });

  it("stays Windows PowerShell 5.1 compatible (no pwsh-7-only ternary)", () => {
    expect(script).not.toMatch(/\?\s[^:]+\s:/); // `cond ? a : b` is pwsh 7+
  });

  it("ends pointing at doctor + install-tools, like the sh installer", () => {
    expect(script).toMatch(/kj doctor/);
    expect(script).toMatch(/kj install-tools/);
  });

  // HU-6166: staged npm install must suppress only MCP registration (via
  // KJ_REGISTER_MCP=0), preserving dependency lifecycle scripts (e.g. node-pty),
  // and register from $nodeHome after swapping $staging -> $nodeHome.
  it("suppresses only MCP registration during staged npm install and registers postinstall after swapping to nodeHome", () => {
    const stagingIdx = script.search(/\$staging\s*=/);
    const npmIdx = script.indexOf("npm.cmd");
    const swapIdx = script.search(/Move-Item\s+-Path\s+\$staging\s+-Destination\s+\$nodeHome/);
    const registerIdx = script.indexOf("postinstall.js");

    expect(stagingIdx).toBeGreaterThan(-1);
    expect(npmIdx).toBeGreaterThan(stagingIdx);
    expect(swapIdx).toBeGreaterThan(npmIdx);
    expect(registerIdx).toBeGreaterThan(swapIdx);

    const stagedCode = script
      .slice(stagingIdx, swapIdx)
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    const postSwapCode = script
      .slice(swapIdx)
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

    expect(stagedCode).not.toMatch(/--ignore-scripts|npm_config_ignore_scripts|npm_config_global\s*=\s*["']false["']/i);
    expect(stagedCode).toMatch(/KJ_REGISTER_MCP\s*=\s*["']?0["']?|SetEnvironmentVariable\(\s*["']KJ_REGISTER_MCP["']\s*,\s*["']0["']/);
    expect(postSwapCode).toMatch(/KJ_REGISTER_MCP\s*=\s*["']?1["']?|SetEnvironmentVariable\(\s*["']KJ_REGISTER_MCP["']\s*,\s*["']1["']/);
    expect(postSwapCode).toMatch(/\$nodeHome.*postinstall\.js/);
    expect(postSwapCode).not.toMatch(/\$staging.*postinstall\.js/);
  });

  // HU-6167: Windows wrappers in $installDir must include kj-hook and kj-rag-mcp
  // alongside kj and karajan-mcp, matching install-binary.sh.
  it("writes wrappers in $installDir for kj, karajan-mcp, kj-hook and kj-rag-mcp", () => {
    const fullSection = script
      .slice(0, script.indexOf("# --- Standalone route"))
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    const arrays = [...fullSection.matchAll(/@\(([^)]+)\)/g)].map((m) => m[1]);
    const hasAllFour = arrays.some((body) =>
      ["kj", "karajan-mcp", "kj-hook", "kj-rag-mcp"].every((cmd) => new RegExp(`["']${cmd}["']`).test(body)),
    );
    expect(hasAllFour).toBe(true);
    expect(fullSection).toMatch(/Set-Content\s+-Path\s+\(Join-Path\s+\$installDir\s+"\$\w+\.cmd"\)/);
  });

  // HU-6191: second install detects known npm tools in the previous $nodeHome,
  // reinstalls them into $staging before the swap, warns without aborting on
  // failure (naming the tool and `kj install-tools --only <tool>`), and
  // creates missing .cmd wrappers without replacing existing files.
  describe("second install preserves provisioned npm tools (HU-6191)", () => {
    const fullSection = script
      .slice(0, script.indexOf("# --- Standalone route"))
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

    it("detects and reinstalls claude, codex, qmd, squeezr and lighthouse into $staging before swapping", () => {
      const swapIdx = fullSection.search(/Move-Item\s+-Path\s+\$staging\s+-Destination\s+\$nodeHome/);
      const preSwap = fullSection.slice(0, swapIdx);

      for (const pkg of ["@anthropic-ai/claude-code", "@openai/codex", "@tobilu/qmd", "squeezr-ai", "lighthouse"]) {
        expect(preSwap).toContain(pkg);
      }
      for (const bin of ["claude", "codex", "qmd", "squeezr", "lighthouse"]) {
        expect(preSwap).toMatch(new RegExp(`["']${bin}["']`));
      }
      expect(preSwap).toMatch(/\$nodeHome/);
      expect(preSwap).toMatch(/--prefix.*\$staging|\$staging.*--prefix/);
    });

    it("warns with the tool name and kj install-tools --only command instead of aborting on reinstall failure", () => {
      const swapIdx = fullSection.search(/Move-Item\s+-Path\s+\$staging\s+-Destination\s+\$nodeHome/);
      const preSwap = fullSection.slice(0, swapIdx);

      expect(preSwap).toMatch(/kj install-tools --only/);
      expect(preSwap).toMatch(/agent-cli/);
      expect(preSwap).toMatch(/Write-Warning/);
    });

    it("writes wrappers for provisioned tools in $installDir without overwriting existing files", () => {
      const swapIdx = fullSection.search(/Move-Item\s+-Path\s+\$staging\s+-Destination\s+\$nodeHome/);
      const postSwap = fullSection.slice(swapIdx);

      for (const bin of ["claude", "codex", "qmd", "squeezr", "lighthouse"]) {
        expect(postSwap).toMatch(new RegExp(`["']${bin}["']`));
      }
      expect(postSwap).toMatch(/Test-Path/);
    });
  });
});
