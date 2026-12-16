# Linear is the recommended board, the HU Board the fallback, the Planning Game an ad-hoc integration

Status: proposed
Date: 2026-12-16

## Context

A new user's agent followed the README to create tasks, picked the Planning Game named there and its MCP, and ended up in a Planning Game instance it had no access to. The maintainer decided (16 Dec 2026) that Karajan only recommends standard tools.

## Decision

Karajan recommends Linear as the board for card-first work (the agent's Linear MCP or LINEAR_API_KEY). The bundled HU Board is the fallback for projects without Linear. Other boards the agent can reach (Jira, Trello, GitHub Issues) keep working. The Planning Game becomes an optional ad-hoc integration: kj env install never offers it and general docs do not name it; it only works when a project declares state_backend: planning-game.

## Consequences

Installs with Linear reachable default to Linear and persist it; installs without Linear keep the HU Board. Projects that already declare state_backend: planning-game are unaffected. The Planning Game options stay documented only in the reference, marked optional.
