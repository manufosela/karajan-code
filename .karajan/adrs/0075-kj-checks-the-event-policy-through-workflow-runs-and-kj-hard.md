# kj checks the event policy through workflow runs, and kj harden names the two manual steps of a hardened repo

Status: proposed
Date: 2026-12-06

## Context

#5024. Since 2026-12-02 GitHub runs pull_request_target in a public repo only when an Actions event policy allows it; kj-policy.yml, kj-secrets.yml and kj-verdicts.yml rely on it so a PR cannot change the kj that judges it. kj reads the policy from GET repos/{o}/{r}/actions/policies, which needs Administration, and ADR 0037 keeps the agent's token without admin on purpose. So kj doctor, kj check, kj harden and the daily reminder warn that no policy allows the event even when it exists and works: a warning nobody can clear. Neither kj init nor kj harden tells the user that a hardened repo needs two manual steps (the agent token without admin, ADR 0037, and the event policy), and guides/recommended-setup.md still calls a repo-scope token good, against ADR 0037.

## Decision

(1) The event policy is verified from evidence the agent's token can read: a run of kj-policy.yml, kj-secrets.yml or kj-verdicts.yml with event pull_request_target created after 2026-12-02 proves the policy allows it (status ok). With no such run yet the status is pending (informative: open a PR to confirm), never a warning. Reading the policy endpoint stays as a first try for a token that can, and a 403 from it is not a finding. (2) kj harden ends by naming the two manual steps of a hardened repo, each with its link and how kj will confirm it: the agent token without admin (kj doctor's agent-token check) and the event policy (the runs above). kj init shows the same lines. (3) guides/recommended-setup.md follows ADR 0037: a fine-grained token without Administration, never a repo-scope one.

## Consequences

The warning goes away for every repo whose CI already runs, with no admin token on the laptop. A brand-new repo shows pending until its first PR, which is honest: until then nothing has run. The check depends on the workflow names kj installs; a repo that renamed them stays pending. Alternatives weighed: keep reading the endpoint and only soften the 403 (simple, but kj never confirms anything); a signed human act when the policy is created (exact, but one more human act per repo); as if the code did not exist, the canonical answer is to ask GitHub what actually ran, which is this decision.
