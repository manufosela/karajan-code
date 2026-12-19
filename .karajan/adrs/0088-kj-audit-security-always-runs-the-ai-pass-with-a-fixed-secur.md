# kj audit --security always runs the AI pass with a fixed security checklist

Status: accepted
Date: 2026-12-19

## Context

On 2026-12-19 kj audit --security, which was deterministic only (prompt-injection scan, OSV, Semgrep, Sonar, npm signatures), missed the four HU Board flaws an audit agent found the same day: a cross-site GET reaching execSync, escaping without quotes, inline handlers fed raw values and ids with path traversal (#5856, #5858, #5860, #5862).

## Decision

kj audit --security always runs the deterministic collectors and then the AI pass of the audit role, restricted to the security dimension, without asking. The security checklist is fixed and also applies to the full audit: trace every input to every sink, GET routes with side effects and their origin control, escaping in each output context, and ids that build file paths. Decided by the user: an audit must be global and complete.

## Consequences

kj audit --security spends tokens on every run and needs an installed agent: without one it fails loudly instead of passing. Docs, briefs and the steward remedy stop calling it zero tokens.
