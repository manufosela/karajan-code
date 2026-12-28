# Karajan — machine install (agent instructions)

Goal: leave this machine operational for Karajan, with everything the user
accepted and nothing they declined. How much you ask depends on where you came
from:

- **From [go.md](https://karajancode.com/go.md)**: its golden rule wins. Take the
  defaults and do not ask tool by tool.
- **From [start.md](https://karajancode.com/start.md), or straight here**: the
  user chooses once, in start.md step 1. Do that step now if they have not, then
  install what they accepted without asking again.

The HARD RULE from [start.md](https://karajancode.com/start.md) applies to every
step: elevated privileges (sudo / Administrator), no automatic route, or `kj` exit code 3
→ STOP, show the commands, WAIT.

## 1. Install kj (full product)

Pick the route for THIS machine's operating system:

**Linux / macOS:**

```sh
curl -fsSL https://karajancode.com/install.sh | sh
```

It uses the machine's Node if ≥ 22.12, or auto-provisions the official Node
LTS into `~/.karajan/node` (checksum-verified, nothing system-wide). Review
the script first, as you always should. Equivalent: `npm install -g
karajan-code`.

**Windows (PowerShell):**

```powershell
irm https://karajancode.com/install.ps1 | iex
```

Full product, same guarantees as the sh installer: uses the machine's Node
if ≥ 22.12, or auto-provisions the official Node LTS into `~\.karajan\node`
(checksum-verified, nothing system-wide). Equivalent with Node already
present: `npm install -g karajan-code`. CLI-only standalone binary (no RAG,
board or MCP): set `$env:KJ_STANDALONE = "1"` first — only if the user
explicitly wants no Node.

## 2. Diagnose, then complete the stack

Run `kj doctor` if you came from go.md (it also repairs what it can), or
`kj doctor --check-only` if not, and explain every issue to the user. Then
complete the stack:

- From go.md: `kj install-tools`.
- Otherwise: `kj install-tools --only <what they accepted>`, with names from
  `git`, `agent-cli`, `docker`, `semgrep`, `osv-scanner`, `lighthouse`, `rtk`,
  `squeezr`, `qmd`. `agent-cli` installs both Claude Code and Codex. Leave
  `sonar` out: in a folder with a `docker-compose.yml` it starts that whole
  stack. `kj init` starts SonarQube by itself, or use `kj sonar start`.

When `kj install-tools` exits with code 3 it prints a `PENDING USER ACTION`
block with the exact per-OS commands: show it, wait for the user, then re-run
the SAME command, `--only` included, until nothing is pending.

## 3. Verify

Run the same `kj doctor` command again. Done means: nothing they accepted is
pending, and you can tell the user exactly what (if anything) still limits
Karajan here — e.g. no third agent CLI for arbitration — and how to lift it.

Then go back to where you came from: [start.md](https://karajancode.com/start.md)
step 3, or [go.md](https://karajancode.com/go.md) step 2. If the user sent you
straight here, stop, and tell them what is left for the project setup (SonarQube
and Ollama, if they accepted them).
