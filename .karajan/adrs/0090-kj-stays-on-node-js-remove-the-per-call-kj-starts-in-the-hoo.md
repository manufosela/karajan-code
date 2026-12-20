# kj stays on Node.js: remove the per-call kj starts in the hooks before any runtime change; Bun-compiled hooks decided later

Status: proposed
Date: 2026-12-20

## Context

HU-5918: the user asked whether to move kj to Bun 1.5 (AOT, --trim, bun check). Measured in docs/maintainers/bun-runtime-analysis.md: Bun runs the suite 28% faster but kj does not start on Bun without a node:sea shim and 28 tests fail only there; Bun reports process.version v26; a Bash tool call costs about 1 s of hooks, of which about 0.9 s is two full kj CLI starts (kj policy eval, kj rules eval) plus gh and git calls inside the Sentinel guards, and only about 0.12 s is runtime start that Bun AOT removes.

## Decision

Keep Node.js as the runtime and npm as the main channel. First evaluate policy and rules in the hook process, cache gh/git facts per session, enable the Node compile cache and lazy-load CLI commands. Do not require Bun. Compiling kj-hook with Bun AOT is a separate later decision, once AOT is no longer experimental and the seal can verify a per-platform binary. bun check in CI only after the opt-in typecheck is fixed.

## Consequences

No new runtime for users and no distribution change; the largest measured cost goes away. Bun-only speed-ups (about 40% on CLI commands, 8-18 ms hook starts) are not taken now. Two Bun-compatibility issues stay open if Bun is revisited: the static node:sea imports and the 28 Bun-only test failures.
