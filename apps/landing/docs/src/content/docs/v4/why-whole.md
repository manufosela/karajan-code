---
title: Why Karajan installs whole
description: What Karajan installs on your machine, what each piece is for, and why it is one install for everybody.
---

Karajan has one install, and it offers the same tools to everybody: nobody picks pieces from a menu. This page lists what goes in, what each piece does, what asks for your password, and why the install is whole on purpose.

Some things still change what ends up on a machine:

- **The project.** Lighthouse is offered only for frontend or fullstack projects.
- **The platform.** The native `sonar-scanner` is asked for only on ARM64, and on macOS and Windows you install Docker yourself.
- **Your choices.** A tool you decline at its question, or a step you skip with an option such as `kj init --no-ollama`, stays out.
- **The CLI-only binary.** `--standalone` installs a single binary for machines where you want no Node, as the [install page](/docs/v4/install/) explains.

`kj doctor` checks each tool of the list below and, when one is missing, says how to install it.

## What is installed

`kj install-tools` goes through this list, in this order. Before each install it does by itself, it asks: for git, the agent CLIs, Semgrep, OSV-Scanner, Lighthouse, Docker and SonarQube it shows the exact command first, and for RTK, Squeezr and QMD it shows none. With `--yes` it answers yes to the questions of the tools that apply to your project and platform; it does not install what kj leaves to you, such as Docker on macOS and Windows. Without a terminal it takes the default answer.

| Piece | What it is for |
|---|---|
| git | Karajan works on git repositories, and its gates are git hooks. |
| The agent CLIs: Claude Code (`claude`) and Codex (`codex`) | The default panel: claude writes the code, codex reviews it. Antigravity (`agy`) is supported, and is not installed by default. |
| Semgrep (`semgrep`) | Finds insecure or wrong code patterns, without a model. |
| OSV-Scanner (`osv-scanner`) | Checks your dependencies against the database of known vulnerabilities. |
| Lighthouse (`lighthouse`) | Measures performance and accessibility of a web page. It is offered only when kj detects a frontend or fullstack project; `kj install-tools --only lighthouse` installs it anyway. |
| Docker (`docker`) | Runs SonarQube and Ollama in containers. |
| SonarQube (`sonar`) | Static analysis of the code: bugs, code smells and the quality gate. It runs in Docker. |
| RTK (`rtk`) | Shortens the output of shell commands before the agent reads it. |
| Squeezr (`squeezr`) | Compresses the context the agent sends to the model. |
| QMD (`qmd`) | Local search over docs, notes and past decisions. |

Other pieces come with the install, outside that list:

| Piece | What it is for |
|---|---|
| Node.js | kj runs on Node 22.12 or later. `install.sh` uses yours when it works. When the machine has none that works, it downloads the official Node LTS, checks its checksum and puts it in `~/.karajan/node`, without touching anything system-wide. |
| Ollama and its embedding model (`nomic-embed-text`) | It turns the code into vectors so the code RAG can search it by meaning. `kj init` starts it in a Docker container (`kj-ollama`) and pulls the model. `kj init --no-ollama` skips it. |
| The built-in ONNX embedder | When Ollama or Docker cannot run on the machine, and you have not chosen an embedder, `kj env install` indexes the RAG with an embedder that runs inside kj, on the CPU. The choice is saved in the project config. |
| PostgreSQL | The database of SonarQube. The Docker setup that ships with Karajan (`templates/docker-compose.sonar.yml`) runs it beside SonarQube. |
| The native `sonar-scanner` | Asked for only on ARM64. The scanner image is built for amd64 only, and on ARM64 Docker runs it emulated, where it can crash or run out of memory. With Homebrew kj offers `brew install sonar-scanner`; without it, kj gives you the download page. |

## What asks for your password

Some steps need `sudo`. kj runs them in your own terminal, so `sudo` asks you for the password directly and kj never sees it. When a step needs you, kj stops with exit code 3 and shows the exact commands.

- **git on Linux** with apt or dnf (`sudo apt-get install -y git`). With brew, scoop or choco there is no `sudo`.
- **Docker on Linux**, with the distro package or the official script from get.docker.com, downloaded to a file and run with `sudo`. For this step and for git with `sudo`, the default answer is no. On macOS and Windows kj does not install Docker: it points you to the Docker docs.
- **Semgrep on Linux** without pipx: kj installs pipx first with apt or dnf, which needs `sudo`.
- **SonarQube on Linux** needs `vm.max_map_count` at 262144 or more. If it is lower, the fix is `sudo sysctl -w vm.max_map_count=262144`.

The Node in `~/.karajan/node` needs no `sudo`.

## Why tokens matter

Karajan is made for subscriptions, such as the Claude and Codex plans. Each task runs several agents (the coder, the reviewer, the tester and others) on your own plan. Every token they spend counts against the limits of that plan.

So the install includes the tools that spend fewer tokens. RTK shortens the output of commands before the agent reads it. Squeezr compresses the context the agent sends to the model.

## Why search and quality tools

The code RAG indexes your project. The agent asks it instead of reading file after file, and the answer comes from your code, not from a guess. QMD does the same for your docs, notes and past decisions.

SonarQube, Semgrep and OSV-Scanner find problems without spending tokens: they are programs, not models. SonarQube runs before the AI review, so the reviewer does not spend its turn on what a scanner already found.

## Why the review and the KX

The review comes from a different AI than the one that wrote the code. One model does not approve its own work. With only one agent installed, kj goes on, says so, and marks the verdict as the same AI.

An approved review means the same on every machine of a team when all of them have the whole install, and that is why the install is whole. If each person picked their own pieces, an approval on one machine could come without a scanner that another machine runs, or with a different RAG.

There is also one Karajan to test, document and support, not a menu of optional pieces where each combination behaves in its own way.

This is what we call the KX, the Karajan experience. It is not a new feature: it is the name for what the whole install already does.

## Propose a better tool

If you think another tool does one of these jobs better, open a GitHub Discussion in [manufosela/karajan-code](https://github.com/manufosela/karajan-code/discussions). Say which piece it replaces and what it improves. If the change is accepted, it applies to everybody, because there is only one install.
