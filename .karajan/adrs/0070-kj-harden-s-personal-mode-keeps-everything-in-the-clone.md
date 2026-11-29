# kj harden's personal mode keeps everything in the clone

Status: accepted
Date: 2026-11-29

## Context

Field request (hoop-api, maxwell#282): someone uses kj in a repo shared with a team that does not. kj harden left team-versioned changes behind (CI workflows, AGENTS.md, CLAUDE.md, GEMINI.md, lint configs, .gitignore) and commits the team never asked for.

## Decision

With harden.personal set to true in the kj config, kj harden installs the hooks under .karajan/hooks (wired in the clone's local git config) and skips the CI workflows, the guidelines, the lint and format configs and .gitignore; .karajan/ goes whole to .git/info/exclude. The seal makes no git commit: it says 'personal mode: the supervisor lives only in this clone, nothing to commit' and ends ok. The provenance is still written locally (phone-signed when there is a phone, as today) so the local Sentinel verifies it. A repo that already tracks anything under .karajan/ or .claude/settings.json is refused before anything is written: personal mode is for a team that does not version kj.

## Consequences

No team commit and no team-versioned change. The protection stays local: CI never sees the seal, so it guards this clone alone.
