# Karajan governs the agents that develop software, and every new request is tested against that definition

Status: accepted
Date: 2026-12-31
Accepted: 2026-12-31, by the maintainer

## Context

Karajan 5.0 retired `kj run` because it was Karajan acting as the agent. Since then, ADR 0087 and ADR 0090 moved the launching of the steps back and forth: ADR 0087 left each step for the host agent to launch, and ADR 0090 had kj launch them. There was no written definition of what Karajan is to compare those changes with, so each one was judged on its own.

The definition below is the reference for those judgements. It does not change any existing feature; it states what Karajan is and gives a test that any new request can be checked against.

## Decision

Karajan governs the agents that develop software. It provides the method, the guides, the tools and the checks, and it lets nothing in that has not passed them. The code is written by each user's own agents, coordinated by the user's own agent. Karajan guarantees the process and the evidence that the process was followed; whether the code is right depends on those agents.

Every new request is tested with three questions, in this order:

1. Does it set a rule, give information or check something? Then it is Karajan.
2. Does it work the same when the step is launched by another agent or by a person? If not, it is execution, and it must be optional.
3. Does it make up for something one agent lacks, or is it one user's taste? Then it goes in that user's configuration or in a skill, not in Karajan.

A request that goes against this definition is raised before any work starts, with what it implies for the rest of Karajan. Then either it is not done, or the definition is changed on purpose, in the same places where it is written: this ADR and `docs/operating-contract.md`.

## Consequences

- New requests are checked against the three questions before they are scheduled.
- Requests that conflict with the definition are declined or sent for a deliberate change of the definition, in both documents.
- This ADR changes no command, gate, hook or template, and no earlier ADR.
