# A versioned .githooks folder holds the project-local checks that survive kj harden

Status: proposed
Date: 2026-12-19

## Context

Issue #5853 point 4: a team that edited the generated hooks by hand lost its blocks when kj harden regenerated them; the generated hooks are sealed and always regenerated. kj already chains a team folder (HU-5180), but only the one git pointed to before hardening, or husky.

## Decision

When no team folder is configured or remembered, kj harden chains a .githooks folder of the repo if it exists, through the same shims of HU-5180. A team puts its own checks in .githooks/<name>; every generated hook runs them, the pre-commit one before the review gate, so a local check can only add refusals on top of the kj checks. Decision delegated to the agent by the user (rule of 15-dic: do the recommended option), recorded for review.

## Consequences

One more conventional folder name kj reads; .githooks is the usual name for versioned hooks. The generated hooks stay generated and sealed, so hand edits to them are still overwritten, and kj harden says where local checks go.
