# The line budget binds each commit; a PR is one purpose of whatever size it needs

Status: proposed
Date: 2026-12-15

## Context

Teams using kj in agentic review (asked by the user on 2026-12-15 after a team discussion) find that PRs capped at 200-400 lines fragment one feature into many PRs: the reviewer of PR 2/5 proposes what PR 4/5 already does, and every PR costs its own CI, QA and deploy. Yet a reviewer agent misses more the larger the diff it reads, and every fix re-reviews the whole diff, so removing the limit outright degrades the review. The user decided: atomic commits, PRs as big as one purpose needs.

## Decision

The line budget (method_gates.commit_size_max and commit_test_size_max, 200 and 400 by default, weighted by language as ADR 0080 says, each team may set its own) binds each COMMIT: kj review --staged judges the staged diff against it and the commit is partitioned when it is over. A PR is one purpose, one card of the tracker, of whatever size it needs: kj pr-size, the Sentinel and the generated shrink-budget workflow judge it against a ceiling (method_gates.pr_size_ceiling and pr_test_size_ceiling, 2000 and 4000 by default) that WARNS by default and blocks only where the project sets pr_size: block. Before merge the whole PR gets one more cross-AI review of base..HEAD with the card contract, so the reviewer sees the feature entire. The old pr_size_max and pr_test_size_max of a project config are read as its commit budget until it is migrated, and kj says so once; a policy net_lines_added max stays the commit budget's single source where it is declared. Alternatives: keep the per-PR limit (fragments context, the field complaint); no limit at all (the reviewer reads thousands of lines at once and each retry re-reads them all); stacked sub-PRs into a feature branch (same review unit, but n PRs to drive and no tool support). Greenfield answer: review where the change is small, deliver where it is whole.

## Consequences

Review quality is kept per commit, and context per PR. A PR can now take hours to review entire; the final review is one more model run per PR. Projects that relied on the PR cap (this repo shrink-budget at 200) must regenerate and seal their governance files. A commit can no longer be the unit a human reverts alone if its PR is merged whole; squash-merge loses the commit-level history, so the docs recommend merge commits.
