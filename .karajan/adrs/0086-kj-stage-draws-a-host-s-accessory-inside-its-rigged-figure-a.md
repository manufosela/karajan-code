# kj stage draws a host's accessory inside its rigged figure and rebuilds the figure when its model changes

Status: accepted
Date: 2026-12-17

## Context

ADR 0081 sets a budget of 150 draw calls for the fixed factory scene; it stands at 147. Each host and subagent draws its model's accessory (attire.js) and its backpack as meshes apart from its skinned body. A rigged body can take in what hangs on its bones (absorb, KJC-TSK-1962), but that is one-way: what it took in cannot be taken out, and a host's accessory changes when its session changes model.

## Decision

The rigged agent figure gets an absorb like the family robot's. A host or subagent takes its accessory, backpack and clothes into its body when it is built. When its model or effort changes, the floor drops that figure and builds it again with the new accessory inside, through the same path as when it appears; its pose comes from the clock, so nothing jumps. Chosen by the maintainer on 2026-12-17 over carrying the four accessories in every body and switching them in the shader, and over leaving them apart.

## Consequences

A model change rebuilds one figure (rare: a session changes model a few times at most). The body carries only the accessory it wears. What the stage hangs later (laptop, cup, wait mark) stays apart, since it comes and goes.
