# Each card is a state machine: kj accepts only the step that comes next, and a step out of order needs an exception the user signs

Status: accepted
Date: 2026-12-17
Accepted by the user on 2026-12-17, in chat ("Sí, me parece bien"), together with the signed exceptions and documenting the state machine on the landing.

## Context

The host agent chains kj test, kj code, kj review and kj solomon by hand, and can get the order wrong: on 2026-12-17 (HU-5805) it ran kj review again on a diff Solomon had already ruled on, and the ruling was replaced. The kj run pipeline retired in 5.0 is not the answer: it made kj the agent. The user asked for a process with clear rules that the agent cannot get wrong or skip, while the agent keeps launching each step and its judgment for exceptions.

## Decision

kj keeps a state per card (tests written, red checked, code written, rejected n of 3, settled by Solomon, approved, committed, PR open, merged) and one table of legal transitions. Each kj command checks it: a step out of order is refused, naming the step that comes next, and never runs an agent. kj next --card <id> prints the exact next command. A step reads its inputs from the recorded state (the rejection a retry answers, the ruling a commit rests on), not from prose the agent writes. A Solomon ruling settles its diff: the losing side complies, and the diff is not reviewed again (HU-5826 is the first rule). When the agent finds a bug in kj or a case the table does not cover, the user signs an exception, a human act under ADR 0009 typed in their own terminal, that allows that one step once, with its reason, and the log keeps it. The board moves with each transition.

## Consequences

The agent can no longer reorder or skip a step, nor distort what another agent said, and the order lives in one tested table instead of gates spread across commands. Every legal path has to be in the table: a real case it misses stops the agent until the user signs an exception, and each such exception is a bug to add to the table. The rules already in place (the verdict bound to the diff, the 3-rejection gate, the Sentinel) move into the table over several cards.
