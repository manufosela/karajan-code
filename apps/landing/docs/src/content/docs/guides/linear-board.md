---
title: "Linear as the kj board"
description: Use a Linear team as the board kj governs with instead of the local HU Board, how to turn it on, how each person signs in and what to ask your agent.
---

kj keeps every piece of work as a card. By default the cards live in the HU Board on your machine; with the Linear backend they live in your Linear team, so the whole team sees the same cards and kj governs with them.

## What it is

With `backend: linear`, each kj card is an issue of one Linear team that carries one label, `kj:hu` by default. Nothing else changes for you or your agent:

- `kj hu add`, `kj hu move`, `kj hu list` and `kj hu take` work as with the local board, now on Linear issues.
- The card id is the Linear identifier, for example `ENG-123`, and the branch carries it as usual.
- The [Sentinel](/docs/guides/sentinel/) looks for the card in Linear before it lets the agent edit source.

## Turn it on in a repo

Run `kj hu backend linear --team ENG` in the repo, with your team's key instead of `ENG`, or `kj init`, which now asks which board to use (local, github or linear) when it turns the HU Board on. Both write `.karajan/board.yml`; without `--team` the file says `team: TEAM`, so put your team's key there before you commit it:

```yaml
backend: linear
linear:
  team: ENG            # the team key: ids look like ENG-123
  label: kj:hu         # optional, this is the default
  states: { pending: Todo, running: In Progress, done: Done, failed: Canceled, skipped: Backlog }
  users: { <kj identity>: <linear email> }   # optional
```

- `team` is the key of the Linear team; `states` names the Linear state for each kj status; `users` maps a kj identity to the email of that person in Linear, so kj can assign the issue.
- The file goes to the repo through a pull request, like any other change. It never holds a credential: kj refuses a key that looks like one.

## Once per team: the OAuth app

kj ships no client id of its own. The team admin registers one Linear OAuth app, once:

1. In Linear, open the workspace settings, then the API section, and create a new OAuth application.
2. Set the callback (redirect) URL to exactly `http://localhost:41917/callback`. kj listens there during `kj login linear`.
3. It is a public client: kj signs in with PKCE and never sends a client secret, so nobody on the team needs the secret.
4. Share the app's client id with the team **privately**, in a password manager or a private channel. Never put it in the repo, an issue, a pull request, a wiki or a public site.

## Each person: sign in once

1. Give kj the team's client id, in one of these ways:
   - export `LINEAR_CLIENT_ID=<client id>` in your shell;
   - or run `kj login linear --client-id <client id>`, which keeps it for later logins;
   - or answer the question `kj hu backend linear` and `kj init` ask at a terminal.
2. Run `kj login linear`. It opens Linear in your browser, you accept, and kj stores the token in `linear-credentials.json` of the Karajan home (mode 0600). The token renews itself.
3. To sign out, run `kj logout linear`.

The token never goes to a yml file, the repo or the web. For CI, or if you prefer a key, `LINEAR_API_KEY` still works, and it wins when both are set.

`kj login linear` opens your own browser, so you type it in your own terminal: your agent cannot do this step for you.

## What to ask your agent

| You say | Your agent runs |
|---|---|
| "Use Linear as the kj board for this repo, team ENG." | `kj hu backend linear --team ENG`, then opens the pull request with `.karajan/board.yml`. |
| "Create the card for this task." | `kj hu add` |
| "Take ENG-123." | `kj hu take ENG-123`, which moves it to running. |
| "Which cards are in progress?" | `kj hu list` |

## Good to know

- kj only touches issues that carry the configured label: it refuses to move or assign any other.
- Linear has a single assignee, so when two people take the same card at once, the last write wins and the other is told who holds it.
- An issue you have just created can take a moment to show up in `kj hu list`: Linear's search lags a little behind.
- A card moved by hand to a state that is not in `states` is read by the type of that state, so `kj hu list` does not lose it.

Back to [the board](/docs/pieces/board/) or the [command reference](/docs/v4/commands/).
