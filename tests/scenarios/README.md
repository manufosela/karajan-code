# Scenario suite

Real git, the real harness and this tree's `kj`, run with `npm run test:scenarios` (every `*.scenario.js` here).

## Adding a stack

A field block on some stack becomes one helper call plus one scenario file:

1. Create `<stack>.scenario.js` and call `makeStackProject({ files })` (`helpers/stack-project.js`) with
   the repo's files: its manifest, its Makefile, its sources. It is offline and its tools are fakes.
2. Assert step by step with `harden()`, `commit(msg)` (a real `git commit`, hooks included; both return
   `{ status, output }`) and `calls()`, the fake tool calls: name, argv, cwd and whether stdin was a TTY.
3. A stack with other tools names their fakes in `stack-project.js`; `fake-tool.js` says how each behaves.

`php-docker.scenario.js` is the example to copy. No network, no real Docker. A case where Sonar runs uses
`makeSonarProject()` (`helpers/sonar-project.js`): a fake server on 127.0.0.1 that breaks as the case says.
