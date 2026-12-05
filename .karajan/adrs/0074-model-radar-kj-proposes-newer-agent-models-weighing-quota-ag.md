# Model radar: kj proposes newer agent models, weighing quota against benefit

Status: accepted
Date: 2026-12-05

## Context

Models change every month. The codex table of kj still named the retired gpt-5.6 series until HU-5414, and the reviewer ran on the default model of the CLI, which drains subscription quota early. The work is intensive and on subscriptions: neither stopping on exhausted quota nor lowering quality is acceptable, so the model per role is a balance of quota against benefit to revisit as models change (request of the maintainer, 2026-12-05).

## Decision

kj keeps a model radar. At most once a day, riding on a kj command and never blocking it, it reads the models each agent offers today (codex: the models cache of its CLI; agy: agy models; claude: its aliases already follow the latest model, so only a new family or a retired alias counts) and compares them with the model tables of kj (tiers per level, reviewer model per card tier). A newer model of a family kj uses becomes a proposal; a model in a table that the agent no longer offers becomes a warning before any call fails on it. kj never switches a model by itself: the person accepts or dismisses each proposal. Each proposal weighs quota against benefit with the usage record of kj, per model and role: tokens and duration (quota), review correction rounds and rejections (quality). A new model has no record yet, so kj proposes a trial on standard cards and compares after it, before moving the deep tier.

## Consequences

One daily look at local caches and CLI listings, no network of its own and no API keys. Proposals need a person to act. The quality signal (correction rounds, rejections) is a proxy that says nothing for a model never tried, hence the trial step. Claude is checked only for new families, since its aliases already follow the latest model.
