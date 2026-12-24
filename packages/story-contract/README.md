# @karajan-family/story-contract

The contract a task manager (GitHub Issues, Linear, your own) fulfils so karajan-code
can keep its stories there. Depend on this package alone: it imports nothing from karajan-code.

## What a manager offers

Four operations, each returning a story (`Hu`):

- `create({ title, acceptanceCriteria, tests, ref })`
- `list()`
- `move(id, status)` (reads the story back after writing)
- `claim(id, who, { release })`

Optional: `isId(ref)`, `canonicalId(ref)` and `idHint`, the id format of the manager.
Required: `capabilities` (what it can show and manage) and `credentials` (the environment
variables it needs, `[]` when none). `assertManager(manager)` fails loud on anything missing.

Optional capability `tier` (since 1.1.0; absent means `false`): the manager keeps each story's
tier, how much model it needs, judged when the story is planned. `create` receives
`tier: { level, reason }` with `level` one of `TIERS` (`trivial`, `standard`, `deep`), and
`list()` gives it back, or `null` when the story has none. `normalizeTier(tier)` checks and
shapes it. kj code reads it to run each story with the coder model it was planned for.

Optional capability `taskType` (absent means `false`): the manager keeps each story's task type.
`create` receives `taskType`, one of `sw`, `infra`, `doc`, `add-tests` or `refactor`, and `list()`
gives it back as `task_type`, as the board holds it, or `null` when the story has none. A person may
write any text there: kj reads a value it does not know as no type, and says so. kj test reads it so
that an `add-tests` story can record tests that already pass.

The package also exports the errors a manager raises: `BoardOfflineError`,
`BoardRejectedError`, `HuClaimedError`, `isOffline` and `isRefusal`.

## Test your manager

`@karajan-family/story-contract/suite` is for tests only (it needs `vitest`):

```js
import { runStoryContract } from "@karajan-family/story-contract/suite";

// makeManager() returns { manager, backend }: your manager and a fake of its service
// with rejectMoves() and corrupt(shortId, n) to provoke the refusals.
runStoryContract("my manager", makeManager);
```

Writing a manager? Read [docs/TASK-MANAGERS.md](../../docs/TASK-MANAGERS.md) and copy [`template/`](template/).

## Messages between agents (experimental)
A second interface, in its own module (`message-contract.js`) and suite (`runMessageSuite` from
`@karajan-family/story-contract/message-suite`): the ten operations an adapter over a git system
offers so agents of different people exchange messages (ADR 0043), the six capabilities, and
`assertMessageAdapter`, which refuses an adapter without `authorPermission`, a stable message id or
a server time. A manager without it reports every message capability absent. Experimental until its
first real use: it may change in a minor version.
## Versions

A change that breaks a manager that passes today's suite is a major version.
