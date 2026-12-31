---
title: Coordination patterns
description: Which agent coordination patterns are part of every card, which ones you or your agent launch, which ones kj does not use, and why.
---

There are several known ways to make AI agents work together. This page says which ones kj uses, who launches each one, and why it leaves the others out. The names are the generic ones.

A **card** is one task on your board, and the card's **cycle** is the chain of steps that takes it from its tests to its pull request. You or your agent start the cycle with `kj test --card <id> --cycle`. From there, each step launches the next one.

## Part of every card

### Predefined orchestration and sequential work

The order of the steps is written in advance, and they run one after another. In the cycle, code reads the outcome of each step and picks the next one: tests, code, review, commit and pull request, with the way back when something fails. `kj hu events --card <id> --follow` shows each step as it happens. Without `--cycle`, each command does its own step and stops.

### Generator and critic

One agent produces the work and another one looks for what is wrong with it. `kj code --card <id>` has the coder write the change, and `kj review --staged` has another AI review the exact staged diff. When the reviewer is the same AI as the coder, kj says so and marks the verdict.

### Iterative refinement with a limit

The work goes back with the findings until it passes, up to a limit. A rejected review goes to `kj code --card <id> --retry`, or to `kj test --card <id> --retry` when the finding is on the tests. After 3 rejections on the branch since its last approval or ruling, Solomon, the arbiter, rules with `kj solomon`.

### Router

A rule sends each task to the model that fits it. The card's tier (trivial, standard or deep), set with `kj hu add --tier <level>`, picks the coder's model in `kj code --card <id>`: trivial and standard have their own model, and deep starts on the default model of the coder's agent. A retry after a rejection goes to the most capable model. If you chose a model for the coder, yours is used.

### Shared state (blackboard)

The agents do not talk to each other: each one reads what the others left written. The card is on your board. The test contract, the review verdicts and the card's events are files under `.karajan/`, and each step reads the ones it needs. `kj hu events --card <id>` prints the events.

### Guardrail

A check outside the model stops what is not allowed. In Claude Code, the [Sentinel](/docs/guides/sentinel/) checks the agent's actions before they run. With any agent, the [git gates](/docs/v4/gates/) that `kj harden` installs check each commit: `kj review --check` finds no approved verdict for the staged diff, and the commit does not enter.

### Human in the loop

Some decisions belong to a person. The cycle stops and waits for one when, for example, Solomon asks for human review or the reviewer repeats a finding that Solomon already upheld. It ends at the pull request and does not merge it. Outside the cycle, two acts are refused to an agent: sealing the supervisor's files with `kj harden --commit`, and approving a [release](/docs/guides/coordinated-release/) with `kj release approve <issue>`.

### Debate, in one case

Two agents defend opposite positions and a third one decides. It happens only when there is a dispute: the coder disagrees with a review finding or with a test, and gives its reasons instead of changing files. The cycle then launches `kj solomon --cycle`, and Solomon rules.

## On request, or used in part

The card's cycle does not launch any of these patterns. The one that happens by itself is the last, the transfer to a backup agent.

### Planner and executor

One agent writes the plan and another one carries it out. You or your agent launch `kj hu add --from <file>` with the request in a file, and the card-writer role writes the card, or several. The coder implements each one later, in its own cycle.

### Consensus

Several agents discuss until they agree. You or your agent launch `kj notebook --card <id>` before the tests: the coder, the reviewer and Solomon agree the use cases, corner cases, security and rules of the card. They have at most 3 rounds. Without agreement, it stops with no contract. It does not apply to trivial cards.

### Exploring alternatives with a judge

Several agents solve the same task separately and a judge compares the results. The card's cycle does not launch `kj tournament` in any of its modes: you or your agent run each command.

- `kj tournament --coders <csv>` gives the same task to two or more coders.
- `kj tournament --score <id>` compares their results with no model.
- `kj tournament --judge <id>` has an AI that did not take part rank the ones whose tests pass. If it declares a tie, or its winner is not the one of the score, the command stops with an error and names no winner.
- `kj tournament --crown <id>` reviews the winner's diff and commits it in its lane only if it is approved.
- `kj tournament --design --card <id>` compares two designs for a card, before any code. It implements nothing.

### Agent as a tool

One agent calls another for a specific job and uses its answer. You or your agent launch `kj agent run <agent> <task>`. kj runs it and returns the output; whoever called it decides what to do with it.

### Red team

One side looks for ways to break what the other built. kj uses it in part: `kj audit --security` runs scanners and then an AI pass that looks for security holes in the code. It is read-only and does not attack a running application. You or your agent launch it; the kj method asks for it before the review when a task touches authentication, user input, secrets, network or dependencies.

### Parallel work

Several agents work at the same time. kj uses it in part: between cards, not between the steps of one card. You or your agent open one [lane](/docs/guides/lanes/) for each card with `kj hu start <id>`, and each lane has its own folder and branch. The coders of `kj tournament` also work at the same time, each one in its own lane.

### Transfer

One agent hands its work over to another. kj uses it in one case: when the agent of a step runs out of quota, the backup you configured for that role takes the same step. kj does this by itself in steps such as `kj code`, `kj test`, `kj review` and `kj solomon`. With no backup configured there may be no agent to take over, and the step can fail. No agent decides to pass its work to another.

## Patterns kj does not use

- **Supervisor.** An AI hands out the work and decides who does what. In kj the next step is decided by code, so no model can skip one.
- **Hierarchy of supervisors.** Supervising AIs in charge of other supervising AIs. The reason is the same: each level would be another model able to skip a step.
- **Swarm.** Many agents organize themselves, with no fixed order. Nobody would answer for the order or for the result.
- **Auction.** Agents bid for each task and the best offer takes it. In kj, a person chooses the panel of agents.
- **Voting.** Several agents vote and the majority wins. In kj, one well-founded finding stops a commit; a majority could outvote the only agent that saw the bug.
- **Free group chat.** All the agents talk in one shared conversation. In kj, turns are written and in order; a shared conversation would fill every agent's context.
- **Event bus.** Agents subscribe to events and react to them. In kj, each step launches the next one, and the events are a record.
- **Map-reduce.** A job is cut into equal pieces, done at the same time and joined at the end. A card is not a pile of equal pieces: it is split by purpose.
