---
title: Configuration
description: Configure Karajan Code for your project — from quick setup to advanced pipeline tuning.
---

## Quick Setup

Run `kj init` to generate your configuration file:

```bash
kj init
```

This creates `~/.karajan/kj.config.yml` with sensible defaults. You're ready to go — most users only need to set `coder` and `reviewer`.

## Config File Location

| File | Purpose |
|------|---------|
| `~/.karajan/kj.config.yml` | Main configuration |
| `<project>/.karajan/kj.config.yml` | Project-level overrides, shared by the team |
| `<project>/.karajan/kj.config.local.yml` | Your own preferences for this project, never committed |
| `<project>/.karajan.yml` | Project pricing overrides only |

Override priority: **CLI flags > local config > project config > global config > defaults**.

Since v1.57.1, the YAML config loader tolerates duplicated keys in user config files. If a key appears more than once, the last value wins without raising an error.

### Trusting a repo's config

The project config travels with the repo, and some of its keys decide a command kj runs or a host it sends to. `kj trust` lets you see them before you accept them. Approving is a human act: type it in your own terminal, agent sessions are refused. What you approve is kept in `~/.karajan/trusted-repos.json` (or under `KARAJAN_HOME`): the Sentinel denies an agent's Edit or Write there and the host sandbox (`kj harden --sandbox`) denies what its scripts write; while the sandbox is off, or on without that deny, an agent session could write that file, and `kj trust` says so.

Until you approve a repo, or when one of those values changes after you did, kj does not use them: it works with your global and local config and the defaults instead, says once per process which keys it left out (never their values), and keeps them in the file if it rewrites it. Repos kj already governed when this arrived count as approved with the values they had, and with `CI` set nothing is left out.

```bash
kj trust            # this repo's state and each sensitive key with its value
kj trust --approve  # accept the values shown (asks you to confirm)
kj trust --revoke   # stop trusting them
```

---

## Essential Configuration

The minimum config to start working:

```yaml
coder: claude
reviewer: codex
```

That's it. Everything else has defaults. Here's what you'll typically customize next:

```yaml
coder: claude
reviewer: codex
review_mode: standard        # paranoid | strict | standard | relaxed | custom
max_iterations: 5            # coder-reviewer loop limit
base_branch: main            # git branch for diffs

development:
  methodology: tdd           # tdd | standard
```

---

## Common Scenarios

### Enable Full Pipeline

Activate all pipeline stages — triage, planner, tester, security audit, and supervisor:

```yaml
pipeline:
  triage:
    enabled: true
  planner:
    enabled: true
  tester:
    enabled: true
  security:
    enabled: true
  solomon:
    enabled: true
```

Or via CLI:

```bash
kj run "my task" --enable-triage --enable-planner --enable-tester --enable-security --enable-solomon
```

### Use Different AI Agents Per Role

Assign specific providers and models to each role:

```yaml
roles:
  coder:
    provider: claude
    model: claude-opus-4-6
  reviewer:
    provider: codex
  planner:
    provider: claude
  security:
    provider: claude
  discover:
    provider: claude
  hu-reviewer:
    provider: claude
    # Auto-activated by triage for medium/complex tasks (v1.38.0+)
  audit:
    provider: claude
  impeccable:
    provider: claude
```

### Git Automation

Automate commit, push, and PR creation after the pipeline completes:

```yaml
git:
  auto_commit: true
  auto_push: true
  auto_pr: true
  auto_rebase: true
  branch_prefix: feat/
```

### BecarIA Gateway

Publish pipeline results as comments and reviews on GitHub PRs via a GitHub App bot identity:

```yaml
becaria:
  enabled: true
  review_event: becaria-review
  comment_event: becaria-comment
  comment_prefix: true
```

BecarIA automatically enables `git.auto_commit`, `git.auto_push`, and `git.auto_pr`. See [Pipeline Flows](/docs/guides/flows/) for the full architecture.

### SonarQube

SonarQube is enabled by default. To use an external server instead of the managed Docker container:

```yaml
sonarqube:
  enabled: true
  external: true
  host: https://sonar.mycompany.com
  token: null   # Use KJ_SONAR_TOKEN env var instead
```

To disable SonarQube:

```yaml
sonarqube:
  enabled: false
```

### Budget Tracking (Estimated)

Karajan adds **no extra cost** — it runs CLI agents (Claude Code, Codex, etc.) under your existing subscriptions. The budget system tracks tokens and estimates what the session *would cost* if you were using APIs directly, based on published pricing rates. This is useful for comparing approaches and setting guardrails, not for billing.

```yaml
max_budget_usd: 5.00

budget:
  warn_threshold_pct: 80
  currency: usd
```

### Model/Provider Resolution (v1.57.2+)

When the `model` field uses a prefixed format like `codex/gpt-6.2-sol`, Karajan automatically infers the provider from the prefix and strips it from the model name. For example, `model: "codex/gpt-6.2-sol"` resolves to `provider: codex, model: gpt-6.2-sol`. If a provider is set explicitly and the model prefix conflicts (e.g., `provider: claude` with `model: codex/gpt-6.2-sol`), the incompatible model is dropped and the provider's default model is used instead. This makes configuration more forgiving and reduces misconfiguration errors.

A kj config that still names `gemini` runs on `agy` (Antigravity), with a notice of which keys to change.

### Smart Model Selection

Let Karajan automatically pick the best model tier based on task complexity:

```yaml
model_selection:
  enabled: true
  tiers:
    fast:
      model: claude-sonnet-4-6
    balanced:
      model: claude-opus-4-6
  role_overrides:
    reviewer:
      model: claude-opus-4-6
```

### Model Routing per HU

When a task runs as several HUs, each HU's coder runs on the model its tier calls for, so simple HUs don't pay for the most capable model. The tier comes from the decomposition: the number of acceptance criteria, sensitive zones (auth, secrets, migrations, security) and the planner's own judgement; the higher one wins.

| HU tier | First iteration (claude) | After a failed iteration |
|---------|--------------------------|--------------------------|
| trivial | `claude-haiku-5-5`, effort `low` | `claude-opus-5-6`, effort `max` |
| standard | `claude-sonnet-5-6`, effort `medium` | `claude-opus-5-6`, effort `max` |
| deep | `claude-opus-5-6`, claude's default effort | `claude-opus-5-6`, effort `max` |

A role that runs on claude with no model declared uses `claude-opus-5-6`. kj passes full ids because the `opus`, `sonnet` and `haiku` aliases of the claude CLI do not always follow the newest version. An alias you declare yourself reaches claude exactly as you wrote it. When your account does not have `claude-opus-5-6`, `claude-sonnet-5-6` or `claude-haiku-5-5`, kj says so once and goes on with the alias of its family, even if you declared that id yourself; any other model you declare is never swapped for an alias.

`kj plan` writes each HU's `coder_model` from its tier, and you can change it on the HU Board: the run uses yours. Only the coder is routed; the reviewer and Solomon keep their model. A model you chose always wins (`roles.coder.model`, `--coder-model`, `model_profile`, `model_routing.fixed.coder`). Effort applies to claude only.

```yaml
model_routing:
  enabled: false          # turn routing off for this project
  by_provider:            # other models per level
    claude: { trivial: claude-haiku-5-5, medium: claude-sonnet-5-5, complex: claude-opus-5-5 }
```

`by_provider` names model levels, not tiers: a trivial HU uses `trivial`, a standard one `medium`, and a climb after a failure `complex`.

`kj report` shows, per coder model, cost and first-time failures, and how many HUs were routed and how many climbed to the top model, so you can tell whether routing pays off.

### Language (i18n)

Configure the language for pipeline messages and user stories:

```yaml
language: en             # Pipeline language (en | es). Auto-detected from OS locale by kj init
hu_language: en          # Language for user stories / HUs (en | es). Independent from pipeline language
```

Agents respond in the configured `language`. The `hu_language` controls the language used for generated user stories (HUs) and acceptance criteria. Both default to English and can be set independently.

### Telemetry

Karajan collects anonymous usage statistics (version, OS, command, pipeline duration, success rate) to help improve the tool. No task descriptions, code, or personal information is collected. Telemetry is enabled by default.

To opt out:

```yaml
telemetry: false
```

Or via environment variable: `KJ_TELEMETRY=false`.

### HU Board Authentication

Protect your HU Board dashboard with a Bearer token:

```yaml
hu_board:
  token: "your-secret-token"
```

Or via environment variable: `HU_BOARD_TOKEN=your-secret-token`. When set, all HU Board API requests require an `Authorization: Bearer <token>` header.

### Fail-Fast on Repeated Errors

Stop the pipeline early when the same error keeps repeating:

```yaml
failFast:
  repeatThreshold: 2    # exit after 2 identical failures
```

---

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `KJ_HOME` | Override config/sessions directory (default: `~/.karajan`) |
| `KJ_SONAR_TOKEN` | SonarQube authentication token |
| `KJ_SONAR_ADMIN_USER` | SonarQube admin username |
| `KJ_SONAR_ADMIN_PASSWORD` | SonarQube admin password |
| `KJ_SONAR_PROJECT_KEY` | Override SonarQube project key |
| `HU_BOARD_TOKEN` | Bearer token for HU Board authentication |
| `KJ_TELEMETRY` | Set to `false` to disable telemetry |
| `VISUAL` / `EDITOR` | Editor for `kj config --edit` |

Environment variables take precedence over config file values.

---

## Custom Role Instructions

Override the built-in prompts for any role by placing Markdown files:

```
# Project-level (highest priority)
<project>/.karajan/roles/coder.md
<project>/.karajan/roles/reviewer.md

# Global
~/.karajan/roles/reviewer-paranoid.md
```

See [Configuration Reference](/docs/reference/configuration/) for the complete field reference.
