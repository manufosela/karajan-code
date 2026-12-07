# The coder, the reviewer and Solomon agree a contract in a shared notebook before the first line of code

Status: accepted
Date: 2026-12-07

## Context

On HU-5497 the reviewer (codex) rejected the coder (claude) round after round, each time with a new corner case, and Solomon (agy) was called to arbitrate as a judge. The three agents never shared what they knew: the reviewer saw each diff without the plan or the earlier debate, the tester wrote tests from the card alone, and Solomon only saw what the coder did wrong and someone else flagged. The rules were clear; the agents were not working together. The maintainer asked for collaboration, not competition (2026-12-06 and 2026-12-07): three capable minds that plan together from minute zero, each responsible for its part and all three for the whole, with brief reports and any departure from the agreement made visible instead of looped.

## Decision

On every non-trivial card (tier standard or deep) kj opens an ephemeral notebook for the card, deleted when the card closes. Before any test or code, the coder, the reviewer and Solomon write in it, in turn, the plan: use cases, corner cases, security and the rules that apply, until the three agree. That agreement is the card's contract and each one signs it. The tester writes the initial tests from the contract, the coder writes the code from it, and the reviewer reviews each diff against it with the whole notebook in context; a finding outside the contract is either a corner case nobody saw, which the three add to the contract, or it is not raised. Each party is responsible for its part and the three for the result. Solomon never writes or reviews code. When the loop stops (three rejections stay as the safety net), Solomon writes a brief report with the causes, and the coder and the reviewer each write a brief report with their point of view; the report says the way forward that follows from the contract. If a party departed from the contract (re-raised a settled point, weakened a test, ignored the plan), the report says so and kj shows it to the person, who decides whether a new rule is needed. Trivial cards keep the plain review without a notebook.

## Consequences

A planning round of three agents before the first line costs tokens and time on every non-trivial card; it is meant to save the rejection rounds that cost more. The contract is only as good as the planning: a corner case nobody saw still needs a review round, and it is added to the contract. Solomon stops being a judge whose ruling wins; departures are not punished by kj, they are made visible and the person writes the rule. The notebook is ephemeral, so the lasting record is the reports and the review history, not the debate.
