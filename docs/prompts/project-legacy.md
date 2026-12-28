# Karajan — adopt Karajan in an EXISTING project (agent instructions)

Goal: this codebase keeps its history, tooling and conventions — Karajan
governs from here on without breaking anything that already works. Requires
kj on the machine
([install-machine.md](https://karajancode.com/install-machine.md) if not).
The HARD RULE from [start.md](https://karajancode.com/start.md) applies.

If the user sent you straight here, do
[start.md](https://karajancode.com/start.md) steps 1 and 2 first, before touching
anything, and come back. If not, reuse the choices already made.

## 1. Respect what exists

- Work on a branch, never directly on the default branch.
- kj seeds configs only when NO variant exists (an `eslint.config.mjs`, a
  `.prettierrc`, a biome.json… all count as "exists"). If `kj harden`
  reports something as `covered` or `skipped`, that is correct behavior —
  do not force kj's defaults over the project's own.

## 2. Understand the codebase

```sh
kj onboard        # brownfield analysis → Architecture Brief
```

It sends a summary of the codebase to the user's agent. Say so before running it.

Read the brief before proposing anything.

## 3. Activate the environment

Add the flags for what the user left out, here and on every retry. For example:
`kj init --no-rtk --no-qmd`, `kj env install --no-rag`.

```sh
kj init                    # detects the stack; respects existing config
kj env install             # method into the rules files + RAG over the EXISTING code
kj harden                  # hooks; seed-if-absent, never eclipses real configs
kj review --install-gate   # commits now REQUIRE a cross-AI verdict
git config core.hooksPath .karajan/hooks
```

`kj env install` exits 3 if this clone has no declared identity. Declare the one
the user confirmed: `kj identity set --gh <user> --email <email>`.

The RAG index over the existing code is the main prize: from now on you query
it (`kj rag query`) instead of guessing what the codebase does.

## 4. Contract via the project's own flow

Commit `.karajan/review-gate`, `.karajan/hooks/`, `.karajan/adrs/` and the
rules files through the project's normal flow (branch + PR if that is how
this repo works). Every teammate who pulls inherits the environment.

## 5. Hand over

Run `kj doctor --check-only`, summarize the Architecture Brief to the user, and
ask what to develop next. Track it with `kj hu add "<story>"` (card first) and work
under the method: RAG before assuming, tests first, cross-AI review before
every commit, atomic branch + PR.
