# The Karajan home keeps one Sonar token; a kj yml token that differs from the one in effect stays in its yml

Status: accepted
Date: 2026-12-08

## Context

ADR 0077 moves every Sonar secret out of the kj ymls into the Karajan home, which holds one token. Codex found on PR #5562 that when the global kj.config.yml and a repo's kj.config.local.yml hold different tokens, saving the local file moved its token to the home while the global yml's token, which outranks the home, took over in that repo without a word. The real installation was checked: one Sonar server and one token across every governed project, so two servers are a theoretical edge.

## Decision

The home keeps a single Sonar token and admin password, no per-server entries. Saving or migrating the global kj.config.yml moves its secret to the home as before. Saving or migrating a project or local kj yml moves its secret only when nothing else is in effect for it, or the value in effect (the global yml's, else the home's) is the same. When it differs, kj overwrites neither: the secret stays in its yml, the home keeps its value, and kj doctor reports the yml holding a secret.

## Consequences

One slot, no new read path. A repo with its own Sonar token keeps working and keeps that token in its yml until its user resolves it; kj doctor names the file and key every run. Two Sonar servers are not supported side by side in the home; KJ_SONAR_TOKEN still wins over everything.
