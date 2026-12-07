# The kj config is per installation and holds no secret; every change of shape ships with the migration kj runs on update

Status: accepted
Date: 2026-12-07

## Context

ADR 0032 (2026-10-26) made .karajan/kj.config.yml travel in git (KJC-TSK-1234) and said existing projects needed a migration to split personal config into kj.config.local.yml. That migration was never built: every repo that ran kj init or kj harden afterwards got its personal config (roles, agents, a local Sonar host, the board port and, in older installs, the Sonar token) re-included in git and ready to commit. kj also still wrote the Sonar token into the global kj.config.yml and its messages told users to keep secrets in a yml.

## Decision

Amends ADR 0032, by the maintainer on 2026-12-07. (1) The project config is per installation: .karajan/kj.config.yml stays ignored by git like the rest of .karajan/*, kj init and kj harden never re-include it and remove the re-include an earlier kj wrote. What the team shares already travels in its own files (policy.yml, rules.yml, board.yml, coder-rules.md, review-rules.md). (2) No kj yml holds a token or anything critical: the global config, the project config and kj.config.local.yml. The tokens kj needs live in the environment (KJ_SONAR_TOKEN) or in the Karajan home credentials (sonar.token, mode 0600); kj init sets them up and generates the global and local config of that installation. (3) Every change of shape in what kj writes ships with its migration: when kj is installed or updated it migrates the Karajan home and every project it governs on the machine (the repos in trusted-repos.json), and the first kj command in a project with pending migrations runs them, so no session of an existing project is left broken. (4) kj doctor detects a secret in any kj yml and a kj.config.yml that git tracks or re-includes.

## Consequences

A team member configures kj on each installation; nothing personal or secret reaches the repo. Updating kj may leave a one-line .gitignore change in each governed repo, to commit through its normal flow, and moves tokens out of yml files into the Karajan home. A kj.config.yml a team already committed is reported with the command to untrack it; kj never rewrites a repo history or index on its own. Cards: HU-5556, HU-5557, HU-5558, HU-5559.
