# Should kj run on Bun 1.5 instead of Node.js? (HU-5918)

Analysis only: no kj code was changed. Measured on 2026-12-20, Linux x64, kj 5.58.0, Node 22.23.4,
Bun 1.5.0 (released 2026-12-18), TypeScript 5.9.3. The decision is proposed in ADR 0090.

## Bun 1.5: what the official notes say (and what they do not)

Source: the Bun v1.5 blog post and the compiler docs on bun.com.

- **AOT** (`bun compile`, short for `bun build --compile --aot`) is marked *experimental*. Type errors
  fail the build; untyped code, `eval` and `new Function` are not forbidden, they take a slower path.
  `import()` only loads code that was in the build unless `--aot-allow-code-from-disk`. Files read with
  `node:fs` are not embedded: they go in with `--asset`.
- **`--trim`** removes unused Bun/Node APIs (hello world: 69.5 MB to 19.4 MB with `bun compile`).
- **`bun check`** is a port of typescript-go (TypeScript 7), "up to 3.7x faster than tsc 7.1", with an
  incremental mode (`-i`).
- **Claude Code** switched to AOT in 2.1.339: 40% less memory, 40% less CPU, 20% faster start, 22%
  smaller binary (memory −41% Linux, −59% macOS).
- Not in any official source: OpenCode 700 → 420 MB, Express 138 → 87 → 50 MB (Bun publishes 98 / 88 /
  53 MiB peak under load), "about half the CPU" (official: 40%), and "AOT forbids eval / dynamic import".

## 1. Compatibility, measured

**The whole suite** (3931 files, 12 724 tests), `vitest run` under each runtime:

| runtime | passed | failed | wall | CPU (user+sys) | max RSS |
|---|---|---|---|---|---|
| Node 22.23 | 12 704 | 17 (environment: installer e2e, SEA build, Ollama, MCP) | 4 min 08 s | 1690 s | 606 MB |
| Bun 1.4.4, as is | 9 186 | 231, and 472 files that do not load | n/a | n/a | n/a |
| Bun 1.5.0 + a `node:sea` shim | 12 676 | 45 (the same 17 + **28 Bun-only**) | 2 min 57 s | 1242 s | 514 MB |

- **Blocker: `node:sea`.** Bun has no `node:sea`. kj imports it statically in 4 modules
  (`src/utils/templates-root.js`, `src/utils/update-check.js`, `src/harden/harness-hooks.js`,
  `src/harden/sentinel-guards.js`), so on Bun the CLI, the hooks and the Sentinel do not start at all.
  With a preload shim that answers `isSea() === false`, everything below runs.
- **The 28 Bun-only failures** come from small behaviour differences:
  - `fs` return values: `null` where Node returns `undefined`, and `readdir` order;
  - IPv6 address parsing (`port-occupant`);
  - an HTTP status (404 where Node gives 400) in the Linear OAuth callback;
  - stdin handling in the transversal guard;
  - 12 tests of `kj tournament --design`;
  - 2 of `kj notebook`;
  - postinstall home resolution.

  Each is fixable; none was investigated in depth.
- **`process.version` lies.** Under Bun it reports `v26.12.1`: `kj doctor` says "Node 26 OK", so kj's
  Node version checks would judge a runtime that is not Node.
- **Native and special modules** (a probe under both runtimes):
  - work the same on both: `node:sqlite` with `sqlite-vec` (also `bun:sqlite`), `web-tree-sitter`,
    `node-datachannel`, `execa`, `child_process`, `express` and `helmet`, `ws`, `chokidar`,
    `@modelcontextprotocol/sdk`, WebCrypto and ed25519, `/proc/self/cmdline`, `process.ppid`,
    `worker_threads`;
  - `node-pty` is not built in this install on either runtime, so it is untested.
- **Same output.** `kj --version`, `kj review --check`, `kj next`, `kj hu list`, `kj gates` and
  `kj rag query` give the same stdout and exit code on both runtimes. `kj doctor` differs only in the
  runtime version and GPU detection lines.
- **The Sentinel** gives the same verdict, exit code and message on Node, on Bun, and as a Bun-compiled
  binary, both on a payload it allows and on one it denies.
- **Compiling kj itself fails.** A standalone binary of the CLI builds but does not start: kj reads
  `package.json` and `templates/` from disk next to its modules. The existing Node SEA build already
  solves this with esbuild plugins; Bun would need the same work with `--asset`.
- **Compiling the hooks works.** `kj-hook` compiles and runs unchanged (JIT, AOT and AOT `--trim`).

## 2. Provenance of human acts (ADR 0009) and the Sentinel

- `agentAncestry` reads `/proc/<pid>/stat` and `cmdline` (or `ps`, or the Windows process table) of the
  ancestors. That is the kernel's view, not the runtime's: it works the same under Bun and in a compiled
  binary. Under Bun the process's own cmdline is `bun …` or the binary path, and it is skipped anyway.
  Claude Code itself is now a Bun-compiled binary named `claude`, so it still matches.
- The other layers (environment, `isTTY`, the nonce read from `/dev/tty`) use plain Node APIs that Bun
  implements; the probe and the human-act tests pass under Bun.
- A compiled binary helps here. Bun's AOT executables ignore `BUN_INSPECT` and most `BUN_OPTIONS`, so
  nothing can be preloaded into them through the environment. A binary is one more artifact to verify,
  though: the seal and `kj harden` check script bytes today, and would have to check the binary's hash
  per platform.

## 3. Distribution

- Today kj ships two ways:
  - **npm** (`karajan-code`, Node ≥ 22.12): the full product;
  - **a Node SEA standalone binary** (`install-binary.sh`): CLI only, without the RAG, the board or MCP,
    because of native modules.

  `kj update` already tells the two channels apart through `isSea()`.
- **Requiring Bun.** Every user installs one more runtime. `npm i -g` still works, but the bins'
  `#!/usr/bin/env node` would have to change, and `kj update` and the installer would gain a third
  channel. Existing installs would break until they get Bun.
- **A Bun binary per platform** (`linux-x64`, `linux-arm64`, `darwin-*`, `win-x64`): Bun only compiles
  for the platform it runs on with AOT, so CI needs a runner per platform. `sqlite-vec`'s `.so` and the
  templates must be embedded and extracted. This replaces the SEA channel, not npm.
- **Both.** npm on Node stays the default and the binary is an alternative. This is today's model with a
  different binary builder.

## 4. Measured gain

Median of 30 runs (15, 10 or 8 for the long ones). CPU is user+sys.

| command | Node | Node + compile cache | Bun | Bun JIT binary | Bun AOT binary (`--trim`) |
|---|---|---|---|---|---|
| empty runtime | 18 ms, 42 MB | — | 3 ms, 12 MB | — | — |
| Sentinel guard, Read payload | 52 ms, 56 CPU, 55 MB | 50 ms | 34 ms, 29 MB | 32 ms, 24 MB | **18 ms**, 18 CPU, 26 MB |
| `kj-hook pretooluse` (write gate) | 27 ms, 48 MB | — | 18 ms, 26 MB | 15 ms | **8 ms**, 23 MB |
| `kj --version` | 410 ms, 578 CPU, 116 MB | 338 ms | **210 ms**, 330 CPU, 80 MB | does not start | does not start |
| `kj review --check` | 536 ms, 127 MB | 468 ms | **323 ms**, 90 MB | — | — |
| `kj next --card` | 1126 ms, 192 MB | 1135 ms | **844 ms**, 171 MB | — | — |
| `kj rag query` | 674 ms, 125 MB | 654 ms | **466 ms**, 91 MB | — | — |

**Binary sizes:**

| binary | size |
|---|---|
| `kj-hook`, JIT | 161 MB |
| `kj-hook`, AOT | 76 MB |
| `kj-hook`, AOT `--trim` | 47 MB |
| `kj`, AOT | 102 MB |

### The finding that matters most: the hooks' cost is not the runtime

One Bash tool call runs six `kj-hook` processes. In that real case, run one after another, they cost
**1033 ms** on Node and **913 ms** as AOT binaries: a 12% saving. Per guard:

| guard | Node | AOT |
|---|---|---|
| `pretooluse` | 36 ms | 8 ms |
| `pretooluse-sentinel` | 487 ms | 448 ms |
| `pretooluse-rules` | 517 ms | 495 ms |
| `testrun` | 39 ms | 10 ms |
| `posttooluse` | 52 ms | 16 ms |

strace shows why the two slow guards are slow. Each one starts about 15 processes:
- a whole `kj policy eval` or `kj rules eval`, which is a full CLI start, 400 ms by itself;
- `gh auth token`;
- several `git rev-parse` and `git -C …`.

Bun or AOT cannot remove that: the child is the global `kj` on Node. Evaluating the policy and the
rules in the same process, and caching git and gh facts within a session, would take about 0.9 s off
every Bash tool call. That is roughly 8 times what AOT saves.

**`bun check` vs tsc** on the repo's own opt-in typecheck (about 25 files):

| | tsc 5.9 | `bun check` |
|---|---|---|
| time | 0.48–0.53 s | 0.022 s (23x faster) |
| memory | about 167 MB | 57 MB |
| incremental, nothing changed | — | 5 ms |

- **Errors found:** 75 with tsc and 73 with `bun check`. Almost all are `Cannot find module 'node:fs'`,
  because the config has `types: []` and no `@types/node`: the typecheck reports noise today and is not
  in CI.
- **The config must change first.** `bun check` refuses the repo's `tsconfig.json`, which has two
  options TypeScript 7 removed (`moduleResolution: node`, `alwaysStrict`). The measurement used a copy
  of it with those two options changed.

## Approaches

**A. Greenfield: no per-call start at all.** If kj did not exist, a governor consulted on every tool call
would be a resident process: one kj daemon per session or project, with the hooks as tiny clients over
a local socket (a few ms), or a single native binary.
- Gain: the start cost disappears, so the cost is the real work only.
- Cost: a lifecycle to manage (start, stale socket, upgrade while running) and a new attack surface
  (who may talk to the socket). It is a redesign of the hook model (ADR 0030).

**B. Move kj to the Bun runtime.**
- Gain: about 40% less time and 30% less memory on every CLI command.
- Cost:
  - users must install Bun;
  - replace `node:sea` and fix the 28 Bun-only behaviours;
  - kj's Node version checks become meaningless;
  - the whole suite must be kept green on a second runtime.

  It does not fix the slow guards.

**C. Ship Bun-compiled binaries (AOT) as the standalone channel, npm on Node unchanged.**
- Gain: hooks start in 8–18 ms.
- Cost:
  - AOT is experimental;
  - a CI runner per platform;
  - the assets (templates, `package.json`, `sqlite-vec`) must be embedded;
  - the seal must verify a binary per platform.

  The gain is 12% of a Bash call's hook time.

**D. Stay on Node and remove the real cost (recommended).**
- Evaluate `kj policy` and `kj rules` in the hook's own process instead of spawning the CLI.
- Cache `gh auth token` and the git facts per session.
- Turn on Node's compile cache (`module.enableCompileCache()`, −18% on `kj --version`).
- Lazy-load the CLI's command modules (a bare Node start is 18 ms and `kj --version` is 410 ms).
- In CI, nothing changes until the typecheck is fixed. After that, `bun check` is a cheap extra job.

## Recommendation

**D**, with **C** as a later and separate decision for `kj-hook` only.

- **The cost is in-process work, not startup.** The measured cost of a Bash tool call is ~1 s of hooks.
  About 0.9 s of it is two full kj CLI starts and their git and gh calls, which no runtime removes.
  The rest, the runtime's own start, is ~0.12 s.
- **D costs the least.** It needs no new dependency for users, no change to distribution, and no second
  runtime to keep green.
- **Moving everything to Bun (B)** buys ~40% on CLI commands that already take well under a second.
  The price is a hard requirement on users, a broken first start (`node:sea`), and a runtime that
  claims to be Node 26.
- **Revisit C when:**
  - Bun's AOT leaves *experimental*;
  - D has made the guards cheap, so the start is a bigger share of what is left;
  - the seal knows how to verify a per-platform binary.

  Its security plus, hooks that the environment cannot preload code into, is real and worth keeping in
  mind.

## Risks and things this did not check

- `node-pty` (not built here) and Windows/macOS behaviour were not measured.
- Only Bun's JIT and AOT binaries of `kj-hook` were tested, not a full standalone `kj`.
- The 28 Bun-only failures were classified, not root-caused.
