# The generated pre-commit blocks on lint and format only when what they read is what is staged (HU-5301)

Status: accepted
Date: 2026-12-16

## Context

The pre-commit kj harden generates runs the native lint and format-check commands, which read the working tree. An unstaged lint or format error blocks a commit whose staged snapshot is clean (#5301). Linting a staged snapshot in a temp copy is fragile across stacks (node_modules, venvs); stashing unstaged changes is unsafe where sessions share the stash stack; running the repo hook first and kj lint only as a fallback drops kj lint whenever any repo hook exists.

## Decision

The hook still runs lint and format-check. A failure blocks the commit when the working tree has no unstaged changes to tracked files (what was checked is what is staged). With unstaged changes, a failure is printed as a warning naming them and does not block: the CI lint job and the review stay the gate. The template change is appended to TEMPLATE_HISTORY.

## Consequences

A staged lint error committed alongside unstaged edits is caught in CI, not locally. A clean staged commit is never blocked by an unstaged error.
