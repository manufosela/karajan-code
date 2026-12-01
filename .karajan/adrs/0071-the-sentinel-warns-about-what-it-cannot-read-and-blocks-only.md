# The Sentinel warns about what it cannot read and blocks only what it sees for certain

Status: proposed
Date: 2026-12-01

## Context

HU-5234: a script run by its path bypasses the lane guard. HU-5235: the same guard blocks harmless commands it cannot read and pushes agents to scripts. Reading shell text neither protects nor lets work (ADR 0014, ADR 0015).

## Decision

In Bash the lane guard denies a literal path into a lane another live session holds, and the supervisor files. It does not follow a cd: any cd or pushd in a mutating command is one of the things it cannot verify. What it cannot verify passes with a warning and is recorded only while no other live session holds any other lane of the repo (there is nothing to protect). The record keeps the kind of warning and a short hash of the command, never its text, which may carry secrets. While one is held, or the lanes cannot be read, it is denied and the message names the held lanes. Held is the rule holdLane applies (ADR 0034), read without taking any lane. kj doctor and kj harden say when the host sandbox is off, because then nothing stops a write in another lane. Decided by the maintainer on 2026-12-01.

## Consequences

A session working alone in the repo has fewer false blocks. With several live sessions in different lanes the unreadable commands are denied as before, for up to 30 minutes after the last write or presence of the others. Without the sandbox an agent that wants to cross lanes still can (a script run by its path, HU-5234). The checkpoints it does not touch (commit and push hooks, CI, the seal, the verdicts) still hold.
