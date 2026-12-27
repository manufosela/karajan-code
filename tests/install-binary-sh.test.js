// KJC-BUG-0101 — the standalone installer must let macOS (darwin-arm64)
// through the normal download flow now that the binary ships in the release.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_DIR = process.cwd();
const SH_PATH = path.join(REPO_DIR, "scripts", "install-binary.sh");
const script = readFileSync(SH_PATH, "utf8");
const SMOL_TOML_DIR = path.resolve(createRequire(import.meta.url).resolve("smol-toml"), "..", "..");
const POSTINSTALL_FILES = [
  "scripts/postinstall.js", "scripts/toml-value.js",
  "scripts/codex-mcp-block.js", "packages/ai-trash/src/atomic-write.js",
];
const ALLOWED_BIN = [
  "sh", "uname", "grep", "head", "cut", "sed", "tar", "gzip", "mkdir", "rm", "mv",
  "chmod", "mktemp", "sha256sum", "shasum", "cat", "cp", "dirname", "basename", "tr", "env", "ln",
];

function findBin(name) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function buildSandbox({ homeDirName = "home", installDirRel = ".local/bin", nodeGen = "MARKER_NODE_V1" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "kj-sh-install-"));
  const home = path.join(root, homeDirName);
  const installDir = path.join(home, installDirRel);
  const fakeBin = path.join(root, "bin");
  const tmp = path.join(root, "tmp");
  const pkgTpl = path.join(root, "pkg-tpl");
  mkdirSync(home, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  for (const rel of POSTINSTALL_FILES) {
    const dest = path.join(pkgTpl, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(path.join(REPO_DIR, rel), "utf8"));
  }
  mkdirSync(path.join(pkgTpl, "src", "mcp"), { recursive: true });
  writeFileSync(path.join(pkgTpl, "src", "mcp", "server.js"), "// stub mcp server\n");

  const plat = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const folderName = `node-v22.14.0-${plat}-${arch}`;
  const assetName = `${folderName}.tar.gz`;
  const archivePath = path.join(root, assetName);
  const shasumsPath = path.join(root, "SHASUMS256.txt");

  const buildArchive = (gen) => {
    const archiveSrc = path.join(root, `archive-src-${gen}`);
    const binDir = path.join(archiveSrc, folderName, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(path.join(binDir, "node"), `#!/bin/sh\nexport MARKER_NODE_GEN="${gen}"\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    const fakeNpm = `#!/bin/sh
set -eu
prefix="$(cd "$(dirname "$0")/.." && pwd)"
ignore=0; global_flag=0; prev=""
pkgs=""
for arg in "$@"; do
  if [ "$prev" = "--prefix" ]; then prefix="$arg"; prev=""; continue; fi
  case "$arg" in
    --prefix=*) prefix="\${arg#--prefix=}" ;;
    --prefix) prev="--prefix" ;;
    --ignore-scripts) ignore=1 ;;
    -g|--global) global_flag=1 ;;
    -*) ;;
    install|i) ;;
    *) pkgs="$pkgs $arg" ;;
  esac
done
[ -n "\${FAKE_NPM_LOG:-}" ] && printf '%s\\n' "$pkgs" >>"$FAKE_NPM_LOG"
for pkg_arg in $pkgs; do
  case " \${FAKE_NPM_FAIL_PKGS:-} " in *" $pkg_arg "*) echo "simulated npm error for $pkg_arg" >&2; exit 1 ;; esac
done
for pkg_arg in $pkgs; do
  tool_bin=""
  case "$pkg_arg" in
    @anthropic-ai/claude-code) tool_bin="claude" ;;
    @openai/codex) tool_bin="codex" ;;
    @tobilu/qmd) tool_bin="qmd" ;;
    squeezr-ai) tool_bin="squeezr" ;;
    lighthouse) tool_bin="lighthouse" ;;
  esac
  if [ -n "$tool_bin" ]; then
    mkdir -p "\${prefix}/bin" "\${prefix}/lib/node_modules/\${pkg_arg}"
    printf '{"name":"%s"}\\n' "$pkg_arg" >"\${prefix}/lib/node_modules/\${pkg_arg}/package.json"
    printf '#!/usr/bin/env node\\nconsole.log(JSON.stringify({ bin: "%s", nodeGen: process.env.MARKER_NODE_GEN || null, argv: process.argv.slice(2) }));\\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\\n' "$tool_bin" >"\${prefix}/bin/\${tool_bin}"
    chmod +x "\${prefix}/bin/\${tool_bin}"
    exit 0
  fi
done
[ "\${npm_config_ignore_scripts:-}" = "true" ] || [ "\${npm_config_ignore_scripts:-}" = "1" ] && ignore=1
[ "\${NPM_CONFIG_IGNORE_SCRIPTS:-}" = "true" ] || [ "\${NPM_CONFIG_IGNORE_SCRIPTS:-}" = "1" ] && ignore=1
pkg="\${prefix}/lib/node_modules/karajan-code"
mkdir -p "\${pkg}/scripts" "\${pkg}/packages/ai-trash/src" "\${pkg}/src/mcp" "\${pkg}/node_modules" "\${prefix}/bin"
for f in ${POSTINSTALL_FILES.join(" ")} src/mcp/server.js; do
  cp "${pkgTpl}/\${f}" "\${pkg}/\${f}"
done
ln -s "${SMOL_TOML_DIR}" "\${pkg}/node_modules/smol-toml"
ln -s "${path.join(REPO_DIR, "packages", "core")}" "\${pkg}/node_modules/karajan-core"
for bin in kj karajan-mcp kj-hook kj-rag-mcp; do
  printf '#!/usr/bin/env node\\nconsole.log(JSON.stringify({ bin: "%s", nodeGen: process.env.MARKER_NODE_GEN || null, argv: process.argv.slice(2) }));\\nprocess.exit(Number(process.env.MARKER_EXIT_CODE || 0));\\n' "\${bin}" >"\${prefix}/bin/\${bin}"
  chmod +x "\${prefix}/bin/\${bin}"
done
if [ "$ignore" -eq 0 ]; then
  # Simulate a dependency lifecycle script (e.g. node-pty native build);
  # -g overrides npm_config_global=false just as real npm does.
  printf '%s\\n' "MARKER_DEP_SCRIPT_HU6166" >"\${pkg}/dep-lifecycle.marker"
  if [ "$global_flag" -eq 1 ]; then
    npm_config_global="true" "\${prefix}/bin/node" "\${pkg}/scripts/postinstall.js"
  else
    npm_config_global="\${npm_config_global:-false}" "\${prefix}/bin/node" "\${pkg}/scripts/postinstall.js"
  fi
fi
[ "\${FAKE_NPM_FAIL_AFTER_POSTINSTALL:-0}" = "1" ] && exit 1
exit 0
`;
    writeFileSync(path.join(binDir, "npm"), fakeNpm, { mode: 0o755 });
    spawnSync("tar", ["-czf", archivePath, "-C", archiveSrc, folderName], { stdio: "ignore" });
    const digest = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
    writeFileSync(shasumsPath, `${digest}  ${assetName}\n`);
  };
  buildArchive(nodeGen);

  for (const name of ALLOWED_BIN) {
    const real = findBin(name);
    if (real) symlinkSync(real, path.join(fakeBin, name));
  }
  const fakeCurl = `#!/bin/sh
out=""; url=""; prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then out="$arg"; prev=""; continue; fi
  case "$arg" in -o) prev="-o" ;; http://*|https://*) url="$arg" ;; esac
done
case "$url" in
  */SHASUMS256.txt) cp "${shasumsPath}" "$out" ;;
  */${assetName}) cp "${archivePath}" "$out" ;;
  *) exit 1 ;;
esac
`;
  writeFileSync(path.join(fakeBin, "curl"), fakeCurl, { mode: 0o755 });
  chmodSync(path.join(fakeBin, "curl"), 0o755);

  const runInstaller = (extraEnv = {}) => spawnSync("sh", [SH_PATH], {
    env: { HOME: home, PATH: fakeBin, TMPDIR: tmp, KJ_INSTALL_DIR: installDir, ...extraEnv },
    encoding: "utf8",
  });

  const runInNormalShell = (cmd, args = [], extraEnv = {}) => spawnSync(
    path.join(fakeBin, "sh"),
    ["-c", `${cmd} "$@"`, "_", ...args],
    { env: { HOME: home, PATH: `${installDir}:${fakeBin}`, ...extraEnv }, encoding: "utf8" },
  );

  return { root, home, installDir, fakeBin, buildArchive, runInstaller, runInNormalShell };
}

describe("install-binary.sh macOS gating — KJC-BUG-0101", () => {
  it("no longer degrades macOS to the npm path", () => {
    expect(script).not.toMatch(/not available yet/i);
  });

  it("allows darwin-arm64 through the download flow", () => {
    expect(script).toMatch(/darwin-arm64\)\s*;;/);
  });

  it("lists darwin-arm64 as an available prebuilt target", () => {
    expect(script).toMatch(/available: linux-x64, darwin-arm64/i);
  });

  // KJC-TSK-0658: the default route is npm-first (full product); the SEA
  // binary is an explicit opt-in that states its limitations.
  it("defaults to the npm route and gates the binary behind --standalone", () => {
    expect(script).toMatch(/npm install -g/);
    expect(script).toMatch(/--standalone/);
    expect(script).toMatch(/SHASUMS256\.txt/); // provisioned Node is checksum-verified
  });
});

describe("install-binary.sh MCP registration in final ~/.karajan/node (HU-6166)", () => {
  let sandboxRoot;
  afterEach(() => {
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  it("registers karajan-mcp under ~/.karajan/node (never staging) and the server exists", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    const res = sb.runInstaller();
    expect(res.status).toBe(0);

    const claudeCfg = JSON.parse(readFileSync(path.join(sb.home, ".claude.json"), "utf8"));
    const registered = claudeCfg.mcpServers?.["karajan-mcp"]?.args?.[0];
    const codexToml = readFileSync(path.join(sb.home, ".codex", "config.toml"), "utf8");
    const finalNode = path.join(sb.home, ".karajan", "node");

    expect(registered).toContain(finalNode);
    expect(registered).not.toMatch(/staging/);
    expect(existsSync(registered)).toBe(true);
    expect(existsSync(path.join(finalNode, "lib", "node_modules", "karajan-code", "dep-lifecycle.marker"))).toBe(true);
    expect(codexToml).toContain(registered);
    expect(codexToml).not.toMatch(/staging/);
  });

  it("leaves existing registrations untouched when the staged install fails half-way", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    const prevServer = path.join(sb.home, ".karajan", "node", "lib", "node_modules", "karajan-code", "src", "mcp", "server.js");
    mkdirSync(path.dirname(prevServer), { recursive: true });
    writeFileSync(prevServer, "// previous server\n");
    const prevClaude = JSON.stringify({
      mcpServers: { "karajan-mcp": { command: "node", args: [prevServer], env: { KARAJAN_HOME: path.join(sb.home, ".karajan") } } },
    }, null, 2);
    const prevCodex = `# BEGIN karajan-mcp\n[mcp_servers."karajan-mcp"]\ncommand = "node"\nargs = ['${prevServer}']\n# END karajan-mcp\n`;
    mkdirSync(path.join(sb.home, ".codex"), { recursive: true });
    writeFileSync(path.join(sb.home, ".claude.json"), prevClaude);
    writeFileSync(path.join(sb.home, ".codex", "config.toml"), prevCodex);

    const res = sb.runInstaller({ FAKE_NPM_FAIL_AFTER_POSTINSTALL: "1" });
    expect(res.status).not.toBe(0);
    expect(readFileSync(path.join(sb.home, ".claude.json"), "utf8")).toBe(prevClaude);
    expect(readFileSync(path.join(sb.home, ".codex", "config.toml"), "utf8")).toBe(prevCodex);
    expect(existsSync(prevServer)).toBe(true);
  });

  it("repairs a dead node.staging.<pid> registration while keeping user env keys", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    const deadServer = path.join(sb.home, ".karajan", "node.staging.99999", "lib", "node_modules", "karajan-code", "src", "mcp", "server.js");
    mkdirSync(path.join(sb.home, ".codex"), { recursive: true });
    writeFileSync(path.join(sb.home, ".claude.json"), JSON.stringify({
      mcpServers: {
        "karajan-mcp": {
          type: "stdio", command: "node", args: [deadServer],
          env: { KARAJAN_HOME: path.join(sb.home, ".karajan"), MARKER_USER_ENV: "MARKER_KEEP_HU6166" },
        },
      },
    }, null, 2));
    writeFileSync(
      path.join(sb.home, ".codex", "config.toml"),
      `# BEGIN karajan-mcp\n[mcp_servers."karajan-mcp"]\ncommand = "node"\nargs = ['${deadServer}']\n# END karajan-mcp\n`,
    );

    const res = sb.runInstaller();
    expect(res.status).toBe(0);

    const claudeEntry = JSON.parse(readFileSync(path.join(sb.home, ".claude.json"), "utf8")).mcpServers["karajan-mcp"];
    const codexToml = readFileSync(path.join(sb.home, ".codex", "config.toml"), "utf8");
    const finalNode = path.join(sb.home, ".karajan", "node");

    expect(claudeEntry.args[0]).toContain(finalNode);
    expect(claudeEntry.args[0]).not.toMatch(/staging/);
    expect(existsSync(claudeEntry.args[0])).toBe(true);
    expect(claudeEntry.env.MARKER_USER_ENV).toBe("MARKER_KEEP_HU6166");
    expect(codexToml).toContain(claudeEntry.args[0]);
    expect(codexToml).not.toMatch(/staging/);
  });
});

describe("install-binary.sh wrappers on PATH (HU-6167)", () => {
  let sandboxRoot;
  afterEach(() => {
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  it("puts working wrappers for kj, karajan-mcp, kj-hook and kj-rag-mcp in the install folder", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    expect(sb.runInstaller().status).toBe(0);

    const installDir = path.join(sb.home, ".local", "bin");
    const shBin = path.join(sb.fakeBin, "sh");
    for (const cmd of ["kj", "karajan-mcp", "kj-hook", "kj-rag-mcp"]) {
      const res = spawnSync(shBin, ["-c", `${cmd} "$@"`, "_", "MARKER_ARG_HU6167", "with space"], {
        env: { HOME: sb.home, PATH: `${installDir}:${sb.fakeBin}`, MARKER_EXIT_CODE: "7" },
        encoding: "utf8",
      });
      expect(res.status, `${cmd}: ${res.stderr}`).toBe(7);
      expect(JSON.parse(res.stdout)).toEqual({ bin: cmd, nodeGen: "MARKER_NODE_V1", argv: ["MARKER_ARG_HU6167", "with space"] });
    }
  });
});

describe("install-binary.sh second install preserves provisioned npm tools (HU-6191)", () => {
  let sandboxRoot;
  afterEach(() => {
    if (sandboxRoot) rmSync(sandboxRoot, { recursive: true, force: true });
    sandboxRoot = null;
  });

  const TOOL_PKGS = [
    ["claude", "@anthropic-ai/claude-code"],
    ["codex", "@openai/codex"],
    ["qmd", "@tobilu/qmd"],
    ["squeezr", "squeezr-ai"],
    ["lighthouse", "lighthouse"],
  ];

  function seedToolsInProvisionedNode(sb, bins = TOOL_PKGS.map(([b]) => b)) {
    const nodeBin = path.join(sb.home, ".karajan", "node", "bin");
    const npmCmd = path.join(nodeBin, "npm");
    for (const [bin, pkg] of TOOL_PKGS) {
      if (!bins.includes(bin)) continue;
      const res = spawnSync(npmCmd, ["install", "-g", pkg], {
        env: { HOME: sb.home, PATH: `${nodeBin}:${sb.fakeBin}` },
        encoding: "utf8",
      });
      if (res.status !== 0) throw new Error(`seed ${pkg} failed: ${res.stderr}`);
    }
  }

  it("reinstalls claude, codex, qmd, squeezr and lighthouse on the new Node, skips user globals and preserves existing installDir files", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    expect(sb.runInstaller().status).toBe(0);

    seedToolsInProvisionedNode(sb);
    // Simulate stale node_modules and an unrelated user global package that kj must not reinstall.
    writeFileSync(path.join(sb.home, ".karajan", "node", "lib", "node_modules", "@tobilu", "qmd", "MARKER_STALE_NM.txt"), "stale");
    mkdirSync(path.join(sb.home, ".karajan", "node", "lib", "node_modules", "MARKER_USER_EXTRA_PKG"), { recursive: true });
    writeFileSync(path.join(sb.home, ".karajan", "node", "bin", "MARKER_USER_EXTRA_PKG"), "#!/bin/sh\necho extra\n", { mode: 0o755 });
    // Existing wrappers for claude/codex/qmd, missing wrapper for squeezr, and a user-owned lighthouse file.
    const nodeBin = path.join(sb.home, ".karajan", "node", "bin");
    for (const bin of ["claude", "codex", "qmd"]) {
      writeFileSync(path.join(sb.installDir, bin), `#!/bin/sh\nexport PATH="${nodeBin}:$PATH"\nexec "${nodeBin}/${bin}" "$@"\n`, { mode: 0o755 });
    }
    writeFileSync(path.join(sb.installDir, "lighthouse"), "#!/bin/sh\necho MARKER_USER_LIGHTHOUSE_HU6191\n", { mode: 0o755 });

    sb.buildArchive("MARKER_NODE_V2");
    const npmLog = path.join(sb.root, "npm-install.log");
    const res = sb.runInstaller({ FAKE_NPM_LOG: npmLog });
    expect(res.status, res.stderr).toBe(0);

    for (const cmd of ["kj", "claude", "codex", "qmd", "squeezr"]) {
      const run = sb.runInNormalShell(cmd, ["MARKER_ARG_HU6191"]);
      expect(run.status, `${cmd}: ${run.stderr}`).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({ bin: cmd, nodeGen: "MARKER_NODE_V2", argv: ["MARKER_ARG_HU6191"] });
    }
    expect(readFileSync(path.join(sb.installDir, "lighthouse"), "utf8")).toContain("MARKER_USER_LIGHTHOUSE_HU6191");
    expect(existsSync(path.join(nodeBin, "lighthouse"))).toBe(true);
    expect(existsSync(path.join(sb.home, ".karajan", "node", "lib", "node_modules", "@tobilu", "qmd", "MARKER_STALE_NM.txt"))).toBe(false);
    expect(readFileSync(npmLog, "utf8")).not.toContain("MARKER_USER_EXTRA_PKG");
  });

  it("keeps kj installed on the new Node and names the missing tool + kj install-tools --only qmd when qmd fails", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    expect(sb.runInstaller().status).toBe(0);
    seedToolsInProvisionedNode(sb, ["claude", "qmd", "squeezr"]);

    sb.buildArchive("MARKER_NODE_V2");
    const res = sb.runInstaller({ FAKE_NPM_FAIL_PKGS: "@tobilu/qmd" });
    expect(res.status, res.stderr).toBe(0);

    for (const cmd of ["kj", "claude", "squeezr"]) {
      const run = sb.runInNormalShell(cmd, ["--version"]);
      expect(run.status, `${cmd}: ${run.stderr}`).toBe(0);
      expect(JSON.parse(run.stdout).nodeGen).toBe("MARKER_NODE_V2");
    }
    const output = `${res.stdout}\n${res.stderr}`;
    expect(output).toMatch(/\bqmd\b/);
    expect(output).toContain("kj install-tools --only qmd");
  });

  it("names claude and kj install-tools --only agent-cli when claude fails during second install", () => {
    const sb = buildSandbox();
    sandboxRoot = sb.root;
    expect(sb.runInstaller().status).toBe(0);
    seedToolsInProvisionedNode(sb, ["claude", "squeezr"]);

    sb.buildArchive("MARKER_NODE_V2");
    const res = sb.runInstaller({ FAKE_NPM_FAIL_PKGS: "@anthropic-ai/claude-code" });
    expect(res.status, res.stderr).toBe(0);

    for (const cmd of ["kj", "squeezr"]) {
      const run = sb.runInNormalShell(cmd, ["--version"]);
      expect(run.status, `${cmd}: ${run.stderr}`).toBe(0);
      expect(JSON.parse(run.stdout).nodeGen).toBe("MARKER_NODE_V2");
    }
    const output = `${res.stdout}\n${res.stderr}`;
    expect(output).toMatch(/\bclaude\b/);
    expect(output).toContain("kj install-tools --only agent-cli");
  });

  it("handles paths with spaces in HOME and KJ_INSTALL_DIR across both installs", () => {
    const sb = buildSandbox({ homeDirName: "home with spaces", installDirRel: "bin dir/kj" });
    sandboxRoot = sb.root;
    expect(sb.runInstaller().status).toBe(0);
    seedToolsInProvisionedNode(sb, ["qmd"]);

    sb.buildArchive("MARKER_NODE_V2");
    const res = sb.runInstaller();
    expect(res.status, res.stderr).toBe(0);

    for (const cmd of ["kj", "qmd"]) {
      const run = sb.runInNormalShell(cmd, ["MARKER_ARG_HU6191", "arg with space"]);
      expect(run.status, `${cmd}: ${run.stderr}`).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({ bin: cmd, nodeGen: "MARKER_NODE_V2", argv: ["MARKER_ARG_HU6191", "arg with space"] });
    }
  });
});
