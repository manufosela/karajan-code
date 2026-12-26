# Karajan — start here (agent instructions)

You are an AI agent (Claude Code, Codex, Antigravity, Cursor…). Your user wants
to use Karajan Code (`kj`, karajancode.com) in the current project. Route
yourself through these steps and report progress in the user's language.

## 0. HARD RULE — stop and wait

If at ANY point a step needs elevated privileges (sudo on Linux/macOS,
Administrator on Windows), has no automatic route on this OS, or any
`kj` command exits with code 3 (`PENDING USER ACTION`): **STOP**. Show the
user the exact commands to run themselves, then **WAIT** until they say
"done". Never time out into "continuing with my own judgment", never continue
with a degraded setup. A setup left partial by an error or a pending step (e.g.
an empty RAG because Docker/Ollama is missing) is a FAILED setup. What the user
declined, in step 1 or later, knowing the consequence, is not a failure: respect
it, and repeat the consequence at the end.

Detect the operating system FIRST — every install route below depends on it.

## 1. Show what is coming, let the user choose

Skip this step only if kj is on this machine and the files that step 3 lists for
an active project are there. Look at the files only: `kj check` waits for step 3.
If the user already chose, reuse the answer and do not ask again. Otherwise
install nothing until they have answered.

Look first, with commands that change nothing: `command -v` for each tool, Node.js
and Docker (`where` on Windows), `docker ps` (SonarQube and Ollama run there),
`gh auth status`, `git remote -v`, `git config user.email`. Do not run `kj` for
this: any `kj` command may write its cache and call npm.

Then show ONE message with the three lists below, marking what is already on
this machine, and ask ONCE what to leave out.

**Always part of Karajan** (tell, do not offer):

- `kj`, installed globally. Without Node.js 22.12 or newer, it brings its own copy
  in `~/.karajan/node`. It registers its MCP server in `~/.claude.json` and
  `~/.codex/config.toml`, and migrates the projects kj already governs.
- git and a logged-in agent CLI. If there is none, kj installs Claude Code and
  Codex. With a second, different one, the review comes from another AI. With only
  one, kj can be set up to let it review its own work.
- In this project: `.karajan/`, git hooks, CI workflows and rules in `AGENTS.md`.
  What they wrote in `CLAUDE.md` or `GEMINI.md` moves there, and kj deletes those
  files. kj may commit the files it generates.
- The GitHub user and git email this clone works with. The user confirms them, and
  kj asks for both even without a remote.

**Needed before the first code commit.** They can wait, but until both work the
review blocks every commit that contains code. kj runs both in Docker, which
usually needs administrator rights to install:

| Item | What for | What it touches | To leave it out |
|---|---|---|---|
| SonarQube | Code quality check in every review | Docker container and volumes, port 9000. A server they already have also works (`sonarqube.host`) | `kj init --no-sonar` |
| Ollama | Code search (RAG) | Docker container and volume, port 11434, a model of about 270 MB. Another provider also works (`rag.embedder`) | `kj init --no-ollama` and `kj env install --no-rag` |

**Optional:**

| Item | What for | What it touches | Without it | To leave it out |
|---|---|---|---|---|
| RTK | Shorter command output | Global binary. `rtk init --global` edits `~/.claude/CLAUDE.md`, which every project loads | More tokens spent | `kj init --no-rtk` |
| Squeezr | Context compression | Global npm package | More tokens spent | `kj init --no-squeezr` |
| QMD | Search over the project's docs | Global npm package, an entry in `.mcp.json` | No docs search | `kj init --no-qmd` |
| Semgrep | Security scan of the code | Global tool | `kj audit` skips it | not in `--only` |
| OSV-Scanner | Known vulnerabilities in dependencies | Global tool | `kj audit` skips it | not in `--only` |
| Lighthouse | Web performance, frontend projects only | Global npm package | No `kj webperf` | not in `--only` |

**What the user may have to do by hand:** log in to their agent, install Docker
if they want it and it is missing, and, when kj asks for it, enrol their phone
(`kj identity enroll-phone`) and seal the setup from their own terminal
(`kj harden --commit`).

Keep the answer for the whole setup:

- Pass every matching flag each time you run `kj init` or `kj env install`. With
  another code search provider already working, add `--no-ollama` to `kj init`
  and leave out `--no-rag`, unless the user declined the code search.
- The flags cover the setup only. Tell the user that kj may still start SonarQube
  later, from its MCP tools, and index the code after a merge.
- For `kj install-tools`, list only what they accepted: `--only rtk,semgrep`.
  Accepted nothing from its list? Do not run it.
- When a command exits with code 3, the retry it prints has NO flags. Repeat your
  own command, with its flags.

## 2. Is kj installed on this machine?

Run `kj --version`.

- **Not installed** → follow <https://karajancode.com/install-machine.md>
  first, then come back to step 3.
- **Installed** → if they accepted a missing tool that `kj install-tools --only`
  covers, follow steps 2 and 3 of <https://karajancode.com/install-machine.md>.
  SonarQube and Ollama wait for the project setup. Then continue.

## 3. What kind of project is this directory?

Check in order:

- **Already active** — all of this is true: `.karajan/review-gate` and
  `.karajan/identity.local.yml` exist, the rules file (CLAUDE.md / AGENTS.md /
  GEMINI.md) contains a "Karajan method (v4)" block, and `kj check` does not say
  "Harness drift detected"
  → nothing to set up. Read the block, follow the method from now on, and ask
  the user what to work on next. You are done here. If `kj check` finds no code
  index and the user did not decline it, run `kj rag index --with-sources` first.
- **Only part of that is true** — the setup stopped halfway, or this is a new
  clone → do step 1 now if you skipped it, then finish with the case below that
  fits.
- **New / empty** — no meaningful codebase yet
  → follow <https://karajancode.com/project-new.md>
- **Existing codebase** to keep developing, now with Karajan
  → follow <https://karajancode.com/project-legacy.md>

## 4. When setup finishes

Run `kj doctor --check-only` (plain `kj doctor` also repairs files). Report to
the user: what got installed or activated, what they left out and what that
costs them, anything still limiting Karajan on this machine (and the exact way
to lift each limit), and the first thing they can ask you to build. If SonarQube
or the code search is missing, say it first: "Installed, but you cannot commit
code yet". From now on you operate under the "Karajan method (v4)" block in this
project's rules file: RAG before assuming, card first, tests first, cross-AI
review before every commit.
