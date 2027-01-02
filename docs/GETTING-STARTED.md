# Getting Started with Karajan Code

## Prerequisites

- Node.js ≥ 22.22 (Karajan v3.0.0 dropped Node 20 — see CHANGELOG for migration notes)
- Git
- At least one AI CLI installed: `claude`, `codex`, `agy`, `aider`, or `opencode`
- (Optional) Docker for local SonarQube
- RTK + Squeezr (token efficiency) — `kj init` installs both automatically. Opt out with `--no-rtk` / `--no-squeezr` if you don't want them.
- QMD (per-project semantic wiki) — `kj init` registers `docs/`, `.reviews/` and `.karajan/plans/` as searchable collections, and `kj qmd query "..."` runs against the active project. The RAG index serves the **agent**; QMD serves **you**. Opt out with `--no-qmd`.

### Optional scanners — `kj audit` + `kj webperf`

Karajan's audit pipeline runs deterministic scanners in parallel and feeds their findings into the LLM prompt. **None are required** — Karajan auto-skips any that aren't installed, with a friendly hint. Install whichever match the kind of project you audit.

| Tool | Install | Used by | Gives you |
|------|---------|---------|-----------|
| **SonarQube** | `docker compose -f ~/sonarqube/docker-compose.yml up -d` | `kj audit`, `kj review` | Code quality + security rules with line-precision; `kj audit` cross-references the LLM's findings against Sonar rule IDs |
| **OSV-Scanner** | `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` | `kj audit` | Dependency CVE coverage broader than `npm audit` (GitHub Advisory DB + GLSA + Go vuln DB + others). No account, no upload |
| **Semgrep** | `pipx install semgrep` (or `brew install semgrep`) | `kj audit` | SAST: XSS, SQLi, taint flow, hardcoded secrets, language-specific anti-patterns. Equivalent to `snyk code` but free for OSS. `--config auto` ships 2 000+ rules |
| **Lighthouse** | `npm install -g lighthouse` | `kj webperf`, `kj audit` (when scan exists) | Core Web Vitals (LCP, CLS, INP) + opportunity audits (render-blocking, unused CSS, image format, font-display) for frontend projects. `kj webperf` writes the result to `~/.karajan/webperf/<slug>/last.json` and `kj audit` reads it automatically |

Skip any of them per-run with the matching `--no-*` flag (`--no-sonar`, `--no-osv`, `--no-semgrep`).

### One-command install with `kj install-tools` (v2.18+)

You don't have to copy the commands above by hand. After `npm install -g @karajan-family/code`:

```bash
kj doctor                 # Shows what's missing and the install command for YOUR system
kj install-tools          # Interactive — installs every missing tool using the package manager you already have
kj install-tools --yes    # Non-interactive (CI / automation)
kj install-tools --dry-run                       # Plan-only, prints what it would do
kj install-tools --only semgrep,osv-scanner      # Subset
```

Behaviour per tool:

- **Semgrep**: picks `pipx install semgrep` if pipx is available, falls back to `brew install semgrep`, then `pip install semgrep`.
- **OSV-Scanner**: picks `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` if Go is available, falls back to `brew install osv-scanner`.
- **Lighthouse**: `npm install -g lighthouse`. **Only suggested on frontend / fullstack projects** — backend-only projects don't see lighthouse noise. Use `--only lighthouse` to force.
- **Docker**: never auto-installed (platform-specific). Prints docs URL and, on macOS, the `brew install --cask docker` hint.
- **Sonar**: requires Docker. If a `docker-compose.yml` exists in the cwd, suggests `docker compose up -d`; otherwise a one-shot `docker run` with the official SonarQube image.

`kj doctor` lists each missing tool with the exact install command picked for your system and ends with a one-line `Tip: run kj install-tools …` reminder, so the typical flow is:

```bash
kj doctor              # see what's missing
kj install-tools       # fix it
kj doctor              # confirm clean
```

## Install

```bash
npm install -g @karajan-family/code
```

> The package was published as `karajan-code` before joining the `@karajan-family` scope. The legacy name still installs the same versions and will keep working; new installs should use the scoped name.

Verify:
```bash
kj --version    # 5.63.0
kj doctor       # Check environment
```

> **npm 12 or newer:** npm only runs a dependency's install script when `allowScripts` covers it. kj's databases need no native build (they run on `node:sqlite`), but `node-pty`, the optional module behind the HU Board terminal, may be left unbuilt; everything else works. `kj doctor` says so and prints the exact command for your install: approve and rebuild inside kj's package directory (`npm install-scripts approve node-pty`, then `npm rebuild node-pty`). Reinstalling does not help, because the script is blocked again.

## First run

### Option A: Zero config (simplest)

```bash
mkdir my-project && cd my-project
git init -b main
kj bootstrap
```

`kj bootstrap` puts the new repository under the method without asking anything: the config, the method in your agent's rule files (`AGENTS.md`, `CLAUDE.md`), the gates (git hooks, the Sentinel and the review gate), the RAG index, and a first commit with the files kj generated. If a step needs you, it stops and says which one.

In a folder that already holds your code, commit the project to git first: with no commit yet, kj stops and prints the command.

Then open Claude Code in the folder and ask it for the change. It works the card with these commands in its own session, where the Sentinel's hooks record what it does (Claude Code is the host that runs them) and the review checks that record.

```bash
kj hu add "Build a REST API for a todo list with Express and Vitest tests"
git switch -c feat/HU-0001-todo-api
kj code --card HU-0001
kj rag query "what does the todo list API touch?"
git status --short                 # the files the coder wrote
git add <file> <file>              # stage the intended changes, by name
git diff --cached --stat           # the exact diff the review will judge
kj review --staged
git commit -m "feat: add the todo list REST API"
```

`kj hu add` prints the card's id: `✓ HU created: HU-0001 (pending, …)`. The first card of a new project is `HU-0001`; if it printed another id, use that one wherever the commands say `HU-0001`, the branch name included.

Karajan does not write the code by itself; it governs how it gets written:
1. `kj hu add` puts the card on the board before any work starts (`kj board start` shows it). The branch carries its id: the review only accepts work on a branch that names a live card.
2. `kj code --card HU-0001` has the coder write the change, test first, with what the RAG knows about the card; or your agent writes it. Nothing is staged or committed: the change stays in the working tree.
3. `kj rag query`: before the review, your agent asks the RAG what the change touches and where else that concept lives. The review checks that its session did.
4. `git add` by name, then `git diff --cached --stat`: you choose what is reviewed. `kj review --staged` reads only the staged diff; an edit left unstaged is not reviewed.
5. `kj review --staged` runs SonarQube on the changed code (with Docker running, kj starts it), then asks a different AI for a verdict bound to the exact diff. Only an approved diff gets committed: the pre-commit gate checks the verdict, and a diff changed after its review needs a new one.

`kj brief <role>` tells your agent what a role (planner, architect, tester, security) must make true before it starts.

### Option B: Interactive setup

```bash
kj init
```

The wizard asks:
- Which AI agents to use (detected automatically)
- SonarQube on/off
- TDD enforcement
- HU Board on/off
- Language (en/es)

Writes `~/.karajan/kj.config.yml`. Override per-project with `.karajan/kj.config.yml`.

`kj init` also starts the SonarQube container when Docker is available. Pass `--no-sonar` to skip it (CI, scripts, another agent bootstrapping the project) and run `kj sonar start` when you need it.

## Common commands

```bash
kj hu add "task"             # Put a card on the board before the work
kj hu list                   # Cards on the board
kj brief planner             # What the planner must make true
kj code --card <id>          # Coder writes the card's change
kj review --staged           # Cross-AI review of the staged diff (git add <file> first)
kj audit                     # Audit whole codebase
kj doctor                    # Environment check
kj harden                    # Install the quality harness (hooks, config, CI, guidelines)
kj check                     # Verify the harness is present and intact
kj mutate                    # Mutation-test your last change (do your tests catch mutants?)

# Plan management (v2.5+)
kj plan list                 # List plans for this project
kj plan show <planId>        # Show plan details + HU table
kj plan validate <planId>    # Check structure, deps, IDs
kj plan ready <planId>       # Certify all HUs, mark ready to execute
kj plan add-hu <planId>      # Add HU (--title, --type, --deps, --scope)
kj plan remove-hu <planId> <huId>  # Remove HU from plan
kj plan delete <planId>      # Delete plan from disk

# HU Board dashboard
kj board start               # Start web dashboard (port 4000, fallback 4001-4009)
kj board open                # Start + open in browser
kj board status              # Check if running
kj board stop                # Stop the board
```

## Quality harness — `kj harden` + `kj check`

`kj harden` brings the guardrails Karajan was built with to **any** repo — new
or existing — in one command. It is idempotent, stack-aware, and never
overwrites content you wrote: everything it manages lives inside `kj:managed`
markers, so re-running only refreshes its own blocks.

```bash
kj harden                       # Install the standard profile
kj harden --profile strict      # Add the shrink-budget gate too
kj harden --dry-run             # Show what would change, write nothing
kj harden --no-ci --no-guidelines   # Hooks + config only
kj harden --sandbox             # Also turn the host Bash sandbox on
```

What it installs (per the detected stack):

- **The host Bash sandbox, only with `--sandbox`.** It is off by default:
  inside it, the agent cannot push, open the PR with `gh` or reach Sonar on
  localhost, and the Sentinel guards the harness without it. With `--sandbox`
  it goes to `.claude/settings.local.json`, only where it can start on this
  machine (Linux: bubblewrap and socat; macOS: the system
  sandbox). Writes stay in the project, plus kj's state and the package caches;
  the supervisor and the phone key are out of reach; `gh` and `kj review` run
  outside it.
  Where it cannot start, nothing is written and kj says what is missing. A
  `sandbox.enabled: false` you set is left as it is.
- **Git hooks** under `.karajan/hooks/` (via `core.hooksPath`, so it never
  fights husky): pre-commit lint+format, commit-msg (Conventional Commits +
  100-char cap + AI-attribution block — pure POSIX, no Node), pre-push tests +
  git-identity guard, post-merge reindex. **Native commands per language**
  (`go vet`/`ruff`/`npm`…), so hardening a Go or Python repo never makes Node a
  commit-time dependency. The pre-commit's format step writes nothing: it runs
  `format:check`; without one, a `format` script that is a known check, or a lone
  `prettier --write` turned into `--check`. Any other `format` script leaves the
  step out, and `kj harden` says which script to add. The lint step runs
  `lint:check` first; without it, a `lint` script with a known fixing flag
  (`--fix`, `--write`…) has the flag removed when it is one plain command, or the
  step is left out with a line. A `lint` script that writes without a flag is not
  detected.
- **Config**: `.editorconfig`, `commitlint.config.js`, and per-language
  lint/format (`eslint` with the ES2025 deprecated-API blacklist + `prettier`
  for JS/TS, `ruff.toml` for Python, `.golangci.yml` for Go). In a fullstack
  monorepo each language gets its config inside its own folder.
- **CI workflows**: an AI-attribution gate, a stack-aware Quality workflow, and
  (on `strict`/publishable packages) shrink-budget + pack-smoke. Add
  `--mutation` to also seed an opt-in nightly mutation job (see
  [`kj mutate`](#mutation-testing--kj-mutate) below) — never a PR gate.
  When your own CI already runs the tests, kj adds no Quality workflow; when
  `test` runs end to end tools, the workflow runs `test:unit`, or no tests.
- **Agent guidelines**: a distilled rule set seeded into `AGENTS.md` and
  `CLAUDE.md` (migrating any legacy block cleanly).

`kj init` runs the same engine automatically, so a freshly initialised project
is hardened out of the box (opt out with `kj init --no-harden`).

```bash
kj check            # Exit 0 if the harness is intact, non-zero + report on drift
kj check --json     # Machine-readable, for CI
```

`kj check` catches drift — a deleted hook, a stripped marker, or a language you
added after hardening whose config was never seeded — and tells you to re-run
`kj harden`.

## Mutation testing — `kj mutate`

Coverage tells you a line *ran*; it doesn't tell you a test would *fail* if that
line were wrong. Mutation testing does: it flips the logic (a `>` becomes `>=`,
a `+` becomes `-`, a `return true` becomes `return false`) and reruns your
suite. A mutant your tests kill is a bug they'd have caught; a **survivor** is a
blind spot.

`kj mutate` runs it **diff-scoped by default** — only the code you changed since
`HEAD~1`, not the whole repo. That is the 80/20: cheap, fast, and aimed exactly
at the lines under review.

```bash
kj mutate                       # Mutate the diff vs HEAD~1 (the default)
kj mutate --since main          # Mutate everything changed since main
kj mutate src/foo.js            # Mutate an explicit path (ignore the diff)
kj mutate --max-survivors 3     # Tolerate up to 3 survivors before exit 1
kj mutate --json                # Normalised result as JSON (score, survivors)
```

It drives the right runner for the detected stack — no silent fallback to a
different tool if yours isn't installed:

| Stack        | Runner          | Install                                            |
| ------------ | --------------- | -------------------------------------------------- |
| JS / TS      | Stryker         | `npm install --save-dev @stryker-mutator/core`     |
| Python       | mutmut          | `pip install mutmut`                               |
| PHP          | Infection       | `composer require --dev infection/infection`       |
| Go           | go-mutesting    | `go install github.com/avito-tech/go-mutesting/…`  |
| Java         | PIT             | `org.pitest:pitest-maven` / `gradle-pitest-plugin` |
| Swift/Kotlin | *not supported* | reported explicitly — never a wrong-tool fallback  |

Exit codes make it CI-friendly: **0** when the scope is clean (or empty), **1**
when survivors exceed `--max-survivors` (or the tool produced no report), **2**
when the stack has no mutation runner.

Three ways to fold it into a workflow, cheapest first:

1. **On demand** — run `kj mutate` yourself before opening a PR.
2. **Reviewer signal** — set `KJ_REVIEW_MUTATION=1` and the reviewer role adds
   an advisory note on the diff's survivors (off by default; never blocks).
3. **CI job** — `kj harden --mutation` seeds a nightly/manual GitHub Actions
   workflow (`kj-mutation.yml`). It runs on a schedule + `workflow_dispatch`,
   never on `pull_request`, and the mutate step is `continue-on-error`, so a red
   run informs without ever gating a merge.

## Planning workflow (v5)

Your agent plans the work and each piece goes on the board as a card. Nothing runs before its card exists.

```bash
# Plan with the planner's brief, then put each piece on the board
kj brief planner
kj hu add "Add refresh token endpoint"
kj hu add "Refactor the authentication layer to use JWT"

# Then one card at a time, on a branch from main named after its id
git switch -c feat/HU-0002-refresh-token main
kj code --card HU-0002
kj rag query "where else are tokens issued or checked?"
git status --short                 # the files the coder wrote
git add <file> <file>              # stage the intended changes, by name
git diff --cached --stat           # the exact diff the review will judge
kj review --staged
git commit -m "feat: add the refresh token endpoint"
```

Each `kj hu add` prints its card's id; `HU-0002` stands for the one printed for the refresh token card, so use yours. The cards live on the HU Board (`kj board start`); `kj hu list` shows them with their ids.

## Configuration

Minimal `.karajan/kj.config.yml`:

```yaml
coder: claude
reviewer: codex
max_iterations: 5
max_budget_usd: 5

pipeline:
  planner: { enabled: true }
  researcher: { enabled: true }
  tester: { enabled: true }
  security: { enabled: true }
  brain: { enabled: true }    # v2 — Karajan Brain

sonarqube:
  enabled: true               # Auto-starts Docker if available

git:
  auto_commit: true
  auto_push: false
  auto_pr: false
```

Full reference: [configuration.md](configuration.md).

## Karajan Brain (v2 feature)

Enable the central AI orchestrator:

```yaml
brain:
  enabled: true
  provider: claude            # preferred AI for Brain decisions
```

When enabled, Brain:
- Routes role-to-role communication with intelligence
- Enriches vague feedback with concrete file paths and action plans
- Compresses outputs between roles (40-70% token savings)
- Verifies coder produced real changes (not 0-file iterations)
- Executes direct actions (npm install, .gitignore updates)
- Consults Solomon (AI judge) only on genuine dilemmas

## Where Karajan stores data

Everything Karajan keeps across runs now lives under a single home root: **`~/.karajan/`**. (Until v2.18.x, plans and standby state lived under `~/.kj/`. From v2.19 the layout is unified; the legacy `~/.kj/` is auto-migrated on the next `kj` command with a tarball backup at `~/.karajan/backup/`.)

| Path | What's there |
|------|--------------|
| `~/.karajan/plans/<slug>/` | Persisted `kj plan` outputs (one subdir per project) |
| `~/.karajan/sessions/<id>/` | Active and completed CLI run sessions |
| `~/.karajan/hu-stories/<id>/` | HU story batches generated by auto-decomposition |
| `~/.karajan/standby/<id>.json` | Hibernated runs (quota / rate-limit recovery) |
| `~/.karajan/runs/<id>.json` | Active run registry (CLI ↔ HU Board sync) |
| `~/.karajan/worktrees/` | Isolated git worktrees |
| `~/.karajan/kj.config.yml` | Global config (overridden per-project by `<project>/.karajan/kj.config.yml`) |
| `~/.karajan/backup/` | Tarballs created by the auto-migrator (safe to remove once you confirm nothing is missing) |
| `<project>/.kj/run.log` | Real-time run log followed by `kj-tail` |
| `<project>/.reviews/session_<id>/` | Per-session journal (triage.md, plan.md, iterations.md, summary.md, …) |

Override the root by exporting `KARAJAN_HOME=/some/path` (legacy `KJ_HOME` still honoured, with a deprecation warning).

> **Footprint & HW**: typical `~/.karajan/` weight is ~40 MB after a few weeks of use. For the full sizing table (npm tarball, Docker images, Ollama models, qmd cache) and HW requirements per install profile, see the [Footprint & hardware requirements section in README](../README.md#footprint--hardware-requirements).

## Pipeline visualization

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full architecture diagram and component documentation.

## Troubleshooting

Common issues: [troubleshooting.md](troubleshooting.md)

## Next steps

- Read [ARCHITECTURE.md](ARCHITECTURE.md) to understand the pipeline
- Starting from a high-level spec? `kj spec refine --task-file spec.md [--e2e <tests>]` proposes a detailed spec to accept before your agent plans it (`kj brief planner`, then `kj hu add`)
- Check [SKILLS.md](SKILLS.md) for OpenSkills integration
- Browse [templates/roles/](../templates/roles/) to see role definitions
- If migrating from v1: [MIGRATION-v2.md](../MIGRATION-v2.md)
