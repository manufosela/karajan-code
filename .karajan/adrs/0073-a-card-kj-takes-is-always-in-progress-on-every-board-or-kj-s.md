# A card kj takes is always in progress, on every board, or kj stops

Status: proposed
Date: 2026-12-05

## Context

Sessions worked cards that stayed pending: only kj hu start moved them to running, so kj stage showed empty blocks and the drone picked cards from nowhere. The maintainer, on 2026-12-05: kj must ALWAYS mark any task it takes as in progress, on the HU Board or on Linear, and that rule can NEVER be skipped; a project's board (the Planning Game through its MCP, Linear) is not optional: when it does not answer, kj says to reconnect it.

## Decision

Taking a card moves it to running where kj keeps it, reserved to who works, before any work on it (kj code --card, kj test --card first; the review, the Sentinel and kj hu move done follow in the same epic, KJC-PCS-0124). A card that is done, skipped or held by someone else is not taken: kj stops and says what to do. A shared board that does not answer stops kj with an order to reconnect it; that move is never queued. A replica on a board kj cannot reach (one the agent drives through its MCP) is named with the order to move it to In Progress there, and to reconnect that MCP when it does not connect. Decided by the maintainer on 2026-12-05.

## Consequences

A card is never worked while pending, and kj stage shows on every block what is being done. A shared board offline now stops kj code instead of queueing the move. A session without kj identity that holds a card under another name gets an error that says how to release it.
