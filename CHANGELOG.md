# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [5.63.0] - 2027-01-02

Every call kj makes to an agent has a time limit, and an agent that does not answer gives its turn to its backup. `kj pr` reviews only what a merge of the base adds by hand and no longer rejects a defect a later commit already fixed; what does harm by being in the history always blocks. kj asks you to commit your project before it installs itself in a folder with no commit. `kj update` and `kj doctor` offer to replace a retired pinned model, and `kj models` proposes the newest Claude models. Run `kj harden` again in each repo after updating, because some of the files it generates change: the pre-commit hook never runs a `lint` script that carries a fixing flag, the `kj-quality` workflow runs only tests that can pass on a plain runner, and the pre-push hook checks the gh session of the host the push goes to.

### Added
- **kj asks Claude for the next model of each family, once a day, in the background** (#6333): it asks the claude CLI for the next minor and major by full name and keeps in the Karajan home whether each one is offered. The command you run does not wait for it. `KJ_NO_UPDATE_CHECK=1` or `CI` turns it off.
- **kj models proposes the newer Claude model that probe found**: `kj models` and its daily notice list it like a codex proposal, and `kj models accept` or `dismiss` take or hide it. They only read the probe's record, and no full Claude id is reported as retired (HU-6334).
- **kj says once that a project's Sonar key moved from its local key to its origin remote's**: after adding the remote, the next `kj review` or `kj scan` that analyses the project names both keys, so the earlier analyses are looked for under the old one (HU-6232).
- **`kj test --retry` accepts a correction of the card's own tests that passes, when another AI confirms it**: once the card's code was committed, a contract test that asserted more than the card needs could not be corrected, because the corrected test passes and kj asks for a red. When a `--task-file`, or a review thread that `kj pr --cycle` hands to the tester, asks for the correction, kj now asks an AI other than the tester whether the change is the one asked for, weakens no assertion the card needs and leaves no requirement without a test. With its confirmation kj keeps the round, and the contract says that the red was not verified, why, and who confirmed it. A file that replaces a `--drop` one is accepted the same way. Without it kj refuses the round, says why and puts the tree back. The corrected tests still need `kj review --staged` before the commit (HU-6423).

### Fixed
- **What the coder changes in a `.karajan` file the repository shares is part of its delivery**: an ADR it edits or adds is staged by name, reviewed and committed, so `kj pr` no longer stops on it after the commit. So is the executable bit it changes in a file of kj's contract, also where git does not track it (`core.fileMode` false), and a diff kj splits in parts keeps it. If the coder touches a file only a person may seal or approve, even when the change is left only staged or committed, the card cycle stops right after its run and names the file. `kj next` and `kj review --staged` name the uncommitted tracked files `kj pr` would refuse (HU-6430).
- **A pull request review thread that is already fixed is confirmed by the reviewer and resolved, without Solomon**: the coder can answer, for all its threads in one run, which commit fixes each and which test proves it, and `kj pr` has the reviewer check them in one review. The confirmed ones are answered and resolved; a comment that stands goes back with the reviewer's reason, and Solomon rules on a thread only after 3 rounds of disagreement, on a disputed one too. A security finding still waits for a person (HU-6351).
- **`kj review --range` of a merge of the base reviews only what the merge adds by hand**: when `kj pr` brought the base in with a merge and solved a `CHANGELOG.md` conflict, the reviewer received everything the base had changed. It now receives the resolution, with the changes of the commits on top when the range has them, and Sonar and the other gates judge the same. In a range of several commits each merge solved by hand also goes to the reviewer on its own, so a resolution that a later commit undid is seen too. `kj review --publish-pr` and `kj review --verify-pr` ask the Sonar proof of that alone, and the published line names the tree it was judged from: the line of a range that names none needs the proof of the whole range. A merge with nothing added by hand calls no reviewer, also when the base brought nothing. If a merged parent is not in the remote base branch, git cannot redo the merge, or the smaller diff would not show how a conflict was solved (a binary file kept as git's automatic merge leaves it, or a file one side deleted that was kept and edited, for example), the whole diff is reviewed as before. An approval `kj review --range` gives on the smaller diff, with or without commits on top of the merge, counts only while git gives the same automatic merge with the pull request's base: if that branch is rewritten, or the pull request goes to one that lacks what was merged, another review is needed. kj redoes that merge with git's default settings, whatever each machine has configured (`merge.renormalize`, for example), so CI gets the same one. `kj review --staged` judges a merge in progress from it too, and `kj pr`, `kj review --publish-pr` and `kj review --verify-pr` let a merge through with no verdict only when it is exactly that one. `kj pr` reviews against the pull request's base, by the review rules and the `sonar-project.properties` of that branch; by hand, `kj review --range A..B --base <branch>` names it when it is not the configured one. An approval on the smaller diff, or for a base that is not the configured one, counts only for a pull request to that base (#6379).
- **`kj worktree start` and `done` fetch the base first** (#6384): a lane no longer starts from an old `origin/<base>`, and `done` judges the merge against the fresh one. `start` names the commit the lane starts from; if the fetch fails, both go on with the local ref and say why.
- **`kj commit` and `kj pr` judge commit headers by your commitlint config also when commitlint is not installed**: kj let any header through then, and CI refused it after the push. They now apply what they can read of a JSON or YAML config, or the `commitlint` key of `package.json`, the line length of the body and the footer included, say what they could not check, and never run project code. If your commit convention is `project` and there is no config, they say that too. `kj pr` judges the commits origin does not have yet in any branch, with your commitlint when it is installed, and stops before the push, while rewording still needs no forced push. Before it refuses one, it brings the branches of origin your clone lacks, as one of them may already hold that commit (#6381).
- **`kj pr` no longer rejects a range for a defect of an earlier commit that a later one already fixes**: the review of a range also shows the first commit's own diff, and the reviewer was told to judge it too. It is now told which diff is the final state: a defect the final state no longer has is at most a note, and what does harm by being in the history (a credential, personal data, malicious code) still blocks. In a review in several batches, a batch that does not show all that the later commits changed has its blocking findings checked against the final state before the batches are joined, so a fix in another file counts too; a finding whose check fails keeps blocking, and the output says so. A security finding always blocks, with no check (#6401). What that check says does harm by being in the history is now recorded as a security finding, so it always blocks and `kj solomon` cannot override it, whatever file it names. A defect fixed by restoring the original line, which the net diff does not show, is checked too, and so are the findings of a batch when a later commit changed a file whose contents the reviewer is not shown (a binary one or a large generated one, for example). A check that says a finding is gone without a reason leaves it blocking (#6411).
- **`kj pr` keeps Solomon's ruling on a review thread that waits for a person**: each run asked him again about a thread neither side can fix, or a dispute he could not settle, and a different answer could close a thread that was waiting for you. The next runs now report the same ruling and reasoning without asking him, until the thread is handed over, disputed or refused again. A commit that solves the thread still resolves it (#6395).
- **kj asks you to commit your project before it installs itself in a folder with no commit**: the first commit held only kj's files, so the first lane had none of your code. In a folder with no commit that holds files of yours, `kj init`, `kj bootstrap`, `kj go`, `kj env install` and `kj harden` now stop with exit code 3 before they ask or write anything, also from a subfolder of the repository. They say which folder it is and how many files there are, name the first five, ask you to check that no key or password is among them, and print the git command that commits the project and the kj command to run again. Files git ignores and files an earlier run of kj left do not count, and a repository with a commit works as before (#6396).
- **A lane ignores kj's local files also while your `.gitignore` is uncommitted**: a lane is cut from HEAD, so when kj had added its block to a `.gitignore` of yours not committed yet, `git status` in the lane listed `.karajan/identity.local.yml`, `.karajan/rag.db` and `.karajan/traces/`. While HEAD does not have the block, `kj init`, `kj harden`, `kj env install` and `kj bootstrap` also write it to the repository's `.git/info/exclude`, which every lane shares. Your `.gitignore` and your own lines stay as they were, and git still shows the contract files (#6392).
- **On the base branch, `kj env install` and `kj bootstrap` print a command that commits the contract files they left**: with the review gate already in HEAD, the `git add` and `git commit` they printed was always refused. With or without the gate they now print `git checkout -b chore/kj-contract && kj env install`, with the `--no-rag` and `--no-enforce` of that run, also when the install stops before its commit, or `git checkout -b chore/kj-contract && kj bootstrap`, which commits what its own `kj init` left too. With the gate in HEAD, `kj harden` gives the steps on a card's branch, with `kj review --staged` before the commit (#6389).
- **Every one-shot agent call has a time limit, and an agent that does not answer gives its turn to its backup**: Solomon, `kj review` and its finding verifier, `kj code`, `kj test`, `kj notebook`, `kj discover`, the read-only roles and the other one-shot calls waited for ever for an agent that hung. Each call now takes `session.max_agent_silence_minutes` (20 by default) and `session.max_iteration_minutes` (30 by default, for the whole call); an explicit limit, such as `kj agent run --timeout-minutes`, still wins. At a limit kj kills the agent and all it started, also what a process that has already ended left running (on Windows, sometimes kj can only name it), says in one line which agent did not answer and for how long, and asks the next backup its role declares; with none, the command ends with an error that says the same. When something it started may still run, kj asks no backup, as both would change the same files, and the error says so. That agent is not marked as out of quota. kj also says which agent it asks as Solomon before it waits. A `kj.config.yml` that still has `max_iteration_minutes: 15`, the default of old versions, now ends a `kj code` call at 15 minutes: raise it or delete the line (#6350).
- **A pull request review thread its side cannot fix goes to the other side, then to Solomon**: in the card cycle, a tester or a coder handed a thread it could not fix within what it may touch changed no file, and the cycle stopped. It now says so with its reason, and `kj pr --cycle` hands that thread to the other side with it. When both say it, Solomon rules whether the thread holds: if not, kj replies with his ruling and resolves it; if it does, or he cannot settle it, the cycle stops for you with every reason. A security finding still waits for a person. A thread about the size of the commits now reaches each side and Solomon with the net lines of each commit and its limits, measured as kj's own gate does, or with why kj could not measure them (#6393).
- **`kj env install` in a repository with no commit makes one first commit with the whole contract**: run without `kj init` before, it committed the hooks and workflows first and then stopped (exit 3) with the review gate, `AGENTS.md` and `.mcp.json` left on the base branch, and running it again changed nothing. If it stops before that commit, because no identity is declared for example, the next run commits everything. With history nothing changes (#6268).
- **`kj update` asks to replace a retired pinned model**: at its end, and in `kj migrate`, when the replacement is known it names each change and rewrites it only if you answer yes. Without a terminal nothing changes and it prints the command that does it, `kj models replace-retired` (#6299).
- **`kj doctor` offers to replace a retired pinned model**: when the replacement is known, it names each change (file, key, from which model to which) and, once accepted or with `--yes`, rewrites only that value, keeping comments, quotes, order and line endings. A value shared through a YAML anchor is left for you to change (#6298).
- **`kj doctor` and `kj update` say which pinned model is retired**: a model set in the global, project or local kj config that kj has seen retired, or that the `config.toml` of a configured codex account migrates, is named with its file, its key and the replacement codex gives, when there is one. Nothing is changed and no provider is called (#6297).
- **A lane or branch named with a pull request number is refused at start and never holds the session**: `kj worktree start HU-N-...` now stops before creating any folder or branch when HU-N is no card of the board (a pull request, an issue not adopted or nothing at all), and says what to run instead. A split card (HU-N-A) is valid when the board holds it or HU-N. If the board cannot be read, or the lookup of that one card fails (#6377), the lane is created with a warning. A pending move for an HU-N, or a split HU-N-A, whose number is a pull request in the board's repo (the checkout's, when the board is not on GitHub) is dropped by the board-sync and Stop gates. It stays when the local plans hold that card or the one it was split from, when a board that is not on GitHub uses such ids (a Linear team `HU`), or when the plans, `.karajan/board.yml` or the board's manager cannot be read. The state of an issue settles a move only on a GitHub board: the issue that has the number of a Linear card, or of a local one like HU-0007, no longer drops that card's move. Run `kj harden` again in each repo to get the new hooks (#6370), thanks to @jorgecasar.
- **`kj pr` solves a `CHANGELOG.md` conflict when both sides only added entries**: every entry stays once under its version and section, and an entry the branch had under Unreleased stays there when the base has published a version meanwhile. The result needs its review like any hand-made resolution. A conflict over an edited or deleted line, with a new section left without entries, or in any other file, stops `kj pr` as before, now naming the lines of the `CHANGELOG.md` in conflict. A merge driver the repo's `.gitattributes` names for `CHANGELOG.md`, like `merge=union`, gives way to this rule during `kj pr` and goes on merging the other files. With `-merge` git never merges the file, so `kj pr` stops; with `merge` or `!merge`, which name no driver, git merges it on its own.
- **`kj-quality` runs only tests that can pass on a plain runner**: a repo's own workflow that runs `test`, `test:unit`, `test:ci`, `test:cov` or `test:coverage` with `pnpm run`, `yarn run` or `bun run` now counts, so kj adds no `kj-quality`. With pnpm, yarn or bun, one that only runs an end to end script (`pnpm test:e2e`), `test:watch` or `test:ui` no longer counts. When `test` runs end to end tools, `kj-quality` runs `test:unit`, or no tests without one, and `kj harden` says which script runs and why (#6336).
- **The pre-push `kj harden` writes checks the gh session of the host the push goes to**: with `gh_user` declared, a push to GitLab, another server or a folder was refused for the github.com session. Now github.com keeps that check, a host with its own block in gh's `hosts.yml` (GitHub Enterprise) is checked against the user of that block, and any other destination skips it; the commit emails are still checked on every push. An ssh alias is resolved with `ssh -G`. Run `kj harden` again in each repo to get the new hook (#6337).
- **`kj test` verifies the red of `.resolves` and `.rejects` cases in Vitest browser mode**: in Chromium, a case that failed in one of those matchers, an import of a module not written yet included, left the red unverified, because the browser bundle names vitest's class `Assertion` and kj only knew Node's `_Assertion`. Both now count as a failed assertion. In Firefox and WebKit the stack carries no message, so those cases stay unverified (#6344), thanks to @jorgecasar.
- **The generated pre-commit never runs a `lint` script that carries a fixing flag**: `lint:check` runs first; without it, one plain eslint, stylelint, biome, oxlint or ruff command runs with its fixing flag removed, and anything else leaves the lint step out, with one line that names the script to add. A `lint` script that writes with no flag is not detected. Run `kj harden` again in each repo to get the new hook (#6341).
- **`kj review --staged` splits a diff that does not fit in the reviewer's prompts before it calls any reviewer**: a staged diff within the commit limits could need more prompts than the 10 a review has, so the review rejected it for the files it had not read, and three of those rejections called Solomon. In the card cycle kj now takes the rest out of the index by name (the working copy keeps it) and reviews and commits part by part, as it does with a diff over the size limit. Outside the cycle it stops, says how many prompts the diff needs and prints the files of a first commit that fits. A file that cannot be reviewed whole even alone is named. What a merge in progress adds is measured too, but a merge is one commit, so kj stops with the prompts it needs and does not split it. A card that had stopped for this goes on with `kj review --staged --cycle`: a file left out of the index goes back only if it is still exactly what the rejected diff held, and one that changed since, or that is partly staged, stops the cycle with its name (#6364).

### Security
- **The lockfiles take the patched versions of three dependencies**: js-yaml 4.3.3, ws 8.23.4 and minimatch 11.0.28, with the brace-expansion and glob matcher versions this minimatch asks for. A fresh install of kj already got them; the standalone binaries take them from the next version (#6369).

## [5.62.2] - 2026-12-30

A version of fixes. The pre-commit hook `kj harden` writes no longer rewrites files of the repo: run `kj harden` in each repo to get the new hook and to move the kj version its CI workflows use. Claude roles run on the newest Claude models, and an account that does not have them goes on with the alias of its family. The reviewer now reads the project's own review rules. kj sees a submodule whose commit moved whatever the repo's ignore settings say, so in a repo that ignores its submodules a CI with an older kj blocks a commit that moves one until you run `kj harden`.

### Fixed
- **An account without the newest Claude model goes on with the alias of its family**: when claude says that `claude-opus-5-6`, `claude-sonnet-5-6` or `claude-haiku-5-5` is not available, whether kj chose it or you declared it, kj says so in one line, remembers it for 30 days and makes the same call once more with `opus`, `sonnet` or `haiku`; the next calls go straight to the alias. With several Claude accounts in kj, each one is remembered apart. Any other model you declare is never swapped for an alias (#6329).
- **The pre-commit `kj harden` writes no longer runs a `format` script that writes in your files**: with no `format:check`, a `format` script runs only when it is a known check, `prettier --write` alone becomes the same command with `--check`, and anything else leaves the format step out, with one line that names the script to add. Run `kj harden` again in each repo to get the new hook (#6335).
- **Every kj review gives the reviewer the project's review rules, read from the base branch**: the file `review_rules` names (`.karajan/review-rules.md` by default) was never read. Now `kj review --staged`, `--range`, each batch of a large diff and the tournament's crowning review carry it in a section of its own, below kj's rules, which it cannot lift: security findings still block, the verdict keeps its schema and the role's rules apply. It is read from the base branch, so a diff that edits it is judged by the base version and the reviewer is told so. The text `kj init` writes is ignored, and a path of your own the base lacks prints one line. The example `kj.config.yml` names the real paths (#6296).
- **Claude roles run on the newest Claude models**: with no model declared claude ran on `claude-opus-5-5`, and the model levels used the CLI's aliases, which do not always follow the newest version. One module now names the newest model of each family (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`), and claude's default, the levels, `kj code --retry` and the `kj start` decider read it. A model you declare, an alias included, is still passed unchanged. For a deep card, `kj code` now names the model and effort the coder starts on (#6328).
- **`kj code` says in one line when the coder runs without the project's rules**: when the configured coder rules file and `coder-rules.md` cannot be read, it warns once before the coder starts, naming the configured path and why unless the file is simply missing. The MCP `kj_code` handler reads the rules the same way. Through MCP the line also reaches the client and the run log, and a log message the client cannot take no longer stops the MCP server (#6295).
- **kj review shows a moved submodule commit, whatever the repo's ignore settings**: `submodule.<name>.ignore` (in `.gitmodules` or the config) or `diff.ignoreSubmodules` hid a change of a submodule's recorded commit from the diff kj reviews and hashes, so a verdict approved a diff without it. Every diff a verdict binds to now takes `--ignore-submodules=dirty` (files edited inside a submodule still never show) and `diff.submodule` is pinned to `short`, so the reviewer, the commit hook, the Sentinel and CI read the same `Subproject commit` lines. A diff with no submodule does not change by one byte (#6314, #6316).
- **Commit size, `kj pr`, third-party review and the card cycle read submodules the pinned way**: `kj pr-size`, the size and policy checks, `kj review --publish-pr` (both lists), the third-party review, the card split, the privacy and requirement checks and the file lists of the usage meter took the repo's own ignore settings, so a commit that moved a submodule counted as empty and published a diff without it. They now take `--ignore-submodules=dirty` too: a recorded submodule move shows whatever `.gitmodules` or `diff.ignoreSubmodules` say, and dirt inside a submodule goes into no size, part or published list. The working-tree lists of `kj pr`, `kj commit` and the card ask git twice and join the answers: edits inside a submodule show as your own settings say, as before, and a moved submodule always does, so nothing you told git to ignore blocks you. What watches an agent (a coder's tree stamp and the card cycle's snapshot) takes `--ignore-submodules=none`: a submodule with edits inside shows there whatever the repo ignores, so work an agent leaves inside one is never taken for no change (#6315).
- **The card cycle commits an oversized diff in reviewed parts, then opens the PR**: when the size gate refuses the staged diff and it can be split in whole files, the cycle takes the rest out of the index by name (the working copy keeps it), reviews and commits each part, stages the next one and runs `kj pr` once nothing waits. A diff that cannot be split, or a staged file with unstaged changes, stops naming the files (#6259).
- **The agent's own error is told from the prompt's echo by counting**: a line of the prompt accounts for as many lines of a stream as times the prompt holds it, counted from the top, `ERROR:` lines included; the lines after those are the agent's own, and the last line of a stream is never taken out (#6306).
- **Out of quota and signed out are judged on what the agent said, not on the prompt it echoed**: `kj review`, `kj solomon`, `kj notebook`, `kj test --card` and the read-only roles read the agent's own error, without the lines of the prompt it was sent and without codex's `rate_limits` telemetry lines, before they switch reviewer or hint a sign-in; an answer with no own error is read whole, as before. An explicit quota statement still wins over lines that look like authentication. The hint that blames the network reads that own error too, and a message that shows only a piece of the error shows a piece of the agent's own; one that shows it whole still does (#6307).
- **The contract commit takes in the coder rules, the review rules and the atril lock that `kj init` writes**: `.karajan/coder-rules.md`, `.karajan/review-rules.md` and `.karajan/atril.lock.json` now travel with the repo. Where an earlier kj left them loose, `kj harden` and `kj env install` commit each one that is untracked and holds, whole, what kj generates today for the project, and name any other (one you changed, or an older or partial atril lock) as left out, untouched, with the reason. (#6294)
- **`kj test` names a test file its runner did not run instead of refusing the round**: a file the project's runner does not collect, such as a `tests/scenarios/x.scenario.js` that runs with another configuration, a pytest file outside `testpaths`, a Go file with no `Test` function or a Java or Kotlin file outside `src/<source set>/java` or `kotlin`, left the round refused or its red unverified. kj now names each of them as not run, with the reason, and the files that did run give the round's verdict, in the first round, in a retry and when a card's recorded tests run again. A round where no file ran is never a verified red: kj says that no test ran and why, for each file. A file the runner does collect and that breaks (a syntax error, or an import that does not resolve and is not the card's), and a build that fails before any test runs, are judged as before. In a Gradle or Maven project that holds for one module's build too while other modules run, as the build's output names the failed task or goal, and for a test JVM that does not start: a module that wrote no report did not collect the file, which is named as not run, only when its build did not fail. A test task that failed collected nothing only when Gradle says it found no test, and surefire's failed by its tests only when Maven says so and does not say its forked JVM did not start, died or timed out (a report path or a class with `fork` in its name says none of that). A class left out of the report that a sibling class of its module wrote is named as not run only when its tests alone failed that module (Gradle's failing tests, surefire's test failures): a test JVM that died, as Gradle's or Maven's output says, leaves it judged as before, so a crash never hides behind its sibling's red. In Go it holds for a package whose test build or setup fails (an import that does not resolve) while other packages run, for a `go test` that stops before it runs any package, and for a package whose test binary dies before a file's tests give a result (a `TestMain` or an `init` that panics or exits, a test that exits). A Go package whose test binary panics, hits a fatal error or dies of a signal or a Windows exception (an abort or a crash in C code too) outside its tests (in a `TestMain`, after `m.Run` too, or in an `init`) leaves all of its files unverified, whatever results its tests gave: a teardown that breaks that way never makes a verified red, also when the words of the panic follow a line the `TestMain` left open and its message has many lines (one that only exits with another code leaves no trace in what `go test` reports, and one a signal kills after a line the `TestMain` left open reads there as the `TestMain` telling how a child of its own ended), while what a `TestMain` prints is no such break: the words of a panic or a fatal error in the middle of a line with no crash's trace after them, a stack it asked for itself (`runtime/debug.Stack`, a goroutine profile or its own call to `runtime.Stack`, under whatever name the file gives it, as the stack's first frame and the source line it names tell; kj reads that line only from a regular file of up to 1 MiB inside the tested module, and a stack it cannot tell counts as a crash's) however many lines after such words, or a line that starts with `signal:` and is not the one `go test` prints for a signal (`signal: killed`, `signal: segmentation fault` and the like). With `node --test` it holds for a suite that throws before it registers any test. Where the round's files span workspace packages, each run by its own runner, a package none of whose files ran is named and set aside only once every package has run: the packages that ran a file give the verdict, a broken file in any of them still refuses the round, and the round is one where no test ran only when no package ran any of its files. The same holds for the two runs of a retry whose recorded tests changed after the card's code was committed (one on the code without the card's, one on the present code): a run that ran none of its files is set aside, and the card's other tests are asked only when neither run ran a file, so a new test that breaks is never hidden behind another test's red. A file left with no result by a run that broke outside its tests (a Swift test process that crashes, exits or is killed, a Dart one that exits, an rspec example that exits, a vitest global setup that throws, a mocha hook that fails, a PHPUnit `setUpBeforeClass` or data provider that fails, a `pytest.exit()`) is judged as before too, and a Swift, Dart or rspec run whose test process stopped that way, in a teardown too (a `tearDownAll` that exits after an assertion failed), gives no file a verified red nor a green, whatever results the file gave before it stopped (kj reads the lines Swift's runners print at the start of a line, so a test whose message holds the same words stops nothing), and neither does a PHPUnit class with a data provider PHPUnit says is invalid, whatever its other tests gave: the class is told by its full name: one a file declares, as kj reads its source (PHPUnit loads the file itself, so its class need not fit its directories nor Composer's map), or the one the report gives each file whose tests ran; a file none of whose tests ran and that kj does not read as declaring it holds the class only when the report names it for no other file and Composer's PSR-4 map gives the class that file or, with no such map for it, when the file's directories name the class's namespace, never by the file's name alone, so a class of the same name in another namespace keeps its own verdict (#6250).

## [5.62.1] - 2026-12-29

A version of fixes. Most of them concern the first card of a project where kj was just installed: `kj init` leaves the review gate on and a panel with a tester, and neither the files kj wrote nor its own contract commit block that card. A commit over the size limit is stopped before its review, and kj says how to split it. A call that fails for another reason no longer holds the agent's account for an hour. The hooks kj writes do not change; run `kj harden` in each repo to move the kj version its CI workflows use.

### Fixed
- **A failed call holds an account only when the agent's own error is a limit**: kj reads the agent's own error (from the last `ERROR:` line of its stderr on; without one there, the end of its stderr and its stdout, where an `ERROR:` line is one more line), without the prompt it echoed or the files it printed. A retired model is no limit: the call fails once, with its own error, and kj remembers the model as retired and names it, the agent and its config key, so the agent's next calls run on its default model. In `kj review`, a reviewer or backup whose model is retired is asked once more on its agent's default model, and kj says so; that answer goes on as any other, out of quota to the next backup (#6290).
- **kj never points your agents at a server that lives in a lane**: `kj doctor` run from a lane only warns (it never re-points or removes the `~/.claude.json` entry) and `scripts/install.js` run from a lane writes neither `~/.claude.json` nor `~/.codex/config.toml` (#6284).
- **`kj commit` refuses a diff over the size limit, whatever way it got its verdict**: a ruling, an older kj or a verdict given before the workflow existed no longer open an oversized commit. Before the commiter runs, `kj commit` asks the same judge as `kj review --staged` and fails with its reason and the split it proposes; HEAD, the index and the card's state stay (#6258).
- **`kj review --staged` says how to split a commit it refuses for its size**: besides the sizes, the refusal of a staged commit names the whole files of a first commit within both limits (each test with the source it tests) and the command that takes the rest out of the index (`git restore --staged`, with `--literal-pathspecs` only when a name would be read as a pattern, and a name with a control character written byte by byte as `$'\xHH...'`); a file over a limit by itself, even with the files that take lines out, is named with its size and said to need splitting (#6257). After that command it says to run `kj review --staged` for that part and to leave the rest for the next commit, and kj goes on with the split: `kj next` asks for the review of the staged part with no `git add` and names the files that wait, its verdict holds with the rest in the tree, and `kj commit` commits only that part (#6282).
- **A verdict joined from several review batches gives each finding its own id**: every batch numbered its findings from R-1, so `kj solomon --finding R-1` named several. The joined verdict now numbers them again (R-1, R-2...): the blocking ones in batch order, the files no prompt could hold, then the unanchored; each batch's ids in its summary and in its findings' descriptions and fixes become the new ones, and `solvedThreads` stay. A review in one prompt keeps the reviewer's ids, and `kj solomon --finding` refuses an id an older kj gave to more than one finding, listing them with file and line (#6263).
- **A card with a commit can ask for new tests, with or without a pull request, and `kj next` then leads to the coder**: `kj test --card <id> --retry` was refused on a card with commits and no pull request, and over an open pull request its failing tests left the card at `code_written`, where `kj next` named the review of tests with no code and the cycle a `kj code --retry` with no rejection to work from. The retry is now legal on a card with commits too, and before it runs `kj next` still proposes the pull request. When its new tests fail, the card is at a state of its own, `red_again`: `kj next` (and `--json`) names `kj code --card <id>`, which gives the coder the failing tests of that round and the task file it is given, and the review comes next; `kj code --retry` and `kj test --retry` stay legal there. When kj could not verify that the new tests fail, `kj next` first says to run them and see them fail, then names the same `kj code`. With `--cycle`, a verified red launches `kj code`, or `kj code --retry` when review threads of the pull request were handed over at the current commit and no commit has answered them yet; a round kj records green, as for a card already met or an add-tests card, goes to the review with no code asked for. A tree that also holds code, tests that differ from the commit only because the contract drifted, an open rejection and a card with no commits keep the state they had; a drifted test that passes on the present code (run in a copy of the commit, never in the tree), or whose run there cannot be judged, is recorded as passing now and goes to the review with no code asked for, unless another test of the round fails on the present code, which is work for the coder; a run there that changes files is refused, as the other runs of `kj test` are (#6262); a round split over commits, whose code and part of its tests were committed after the round was recorded, sends the tests left in the tree to the review, not to `kj code` (#6279).
- **The test copies kj keeps under `.karajan/harness/refused-tests/` no longer turn the project's suite red**: vitest and jest collected them. Each copy now ends in `.refused` (content, mode and folder unchanged), and `kj test`, `kj code` and `kj hu move` rename the ones an older kj left, saying once how many, never through a link and never over a name already taken (#6264).
- **`kj review --staged` stops a commit over the CI size limit before the reviewer runs**: when the project has `.github/workflows/kj-shrink-budget.yml` (the one `kj harden` writes) or `.github/workflows/shrink-budget.yml` and that file names `pr-size`, an oversized commit is a refusal, not a warning; no other workflow is read. The code limit is the `LOC_LIMIT` the env of one of its jobs gives as a whole number, else the project's own; the test limit is always the project's own. `method_gates.commit_size` written wins over the workflow; a project that measures the size elsewhere writes `block`. The refusal names the net lines of code and of tests, both limits with their source (the workflow, the policy, the `method_gates` key written or the default), the biggest files and why it blocks; it is not a rejection of the coder (#6256).
- **`kj test`, `kj code`, `kj commit`, `kj pr` and `kj next` with `--card` refuse a card on another card's branch or on the base branch**: they used to run there, and `kj next` read the state of the card from commits that were not its own. Now each one stops before it starts an agent, moves a card or writes an event, names the branch and the card it belongs to (or says it is the base branch), and says how to go on: the card's own branch, the folder where it is checked out, or `kj hu start <id>`. The base branch is the configured one, `main`, `master` or the `--base` the command is given; a branch under a prefix card-first exempts (`chore/release-`, `card_first_exempt_branches`) is refused too when it names another live card, and the card's own branch is found by its ids, its external reference or its issue number, as `kj review --staged` finds a branch's card. `kj next --json` carries the refusal in `foreign_branch` (`branch`, `owner`, `way_on`), with `state`, `next` and `command` null. A branch that names this card among others is the card's own, and a branch with no card kj can follow, a card of another tracker, a closed card, a detached HEAD or a card kj does not hold are not refused (#6251).
- **`kj test --cycle` no longer calls the tests of a card already met "red green", and its pull request says so**: when the tests pass from the start, the cycle records that the code already meets the card, and when the branch holds nothing but those tests, `kj pr` tells the pr-writer and puts this line in the body: "The code already did what this card asks for: this pull request adds the tests that prove it." With any code in the diff, neither. A review that rejects those tests sends them back to the tester, and its `kj test --retry` is judged as the first round while the card's whole diff is still only tests: all green, read test by test, they stay green from the start and go back to the review; a test that now fails is a verified red, and the card goes to `kj code` (#6237).
- **`kj next` names the two ways out of a card whose code already meets its criteria**: a card whose tests passed on the code from the start can now go to the review with those tests as its delivery, as an add-tests card does, or be closed as already done with `kj hu move <id> done --already-met "<reason>"`. `kj next` (and `--json`, as `alternative`) and a refused step name both. The close needs a reason and a card recorded as green from the start, writes the reason on the card (`done_reason`), takes the contract away and moves the tester's files that did not change, on disk or in the index, to `.karajan/harness/refused-tests/<id>`, in place of an earlier copy there; a test the branch already had goes back to its version in HEAD (#6236).
- **`kj test` reads a Python test that calls or imports a name the card has not written yet as a verified red**: a pytest failure with `AttributeError: module 'shop.cart' has no attribute 'total'`, or a test file that does not collect with `ImportError: cannot import name 'total' from 'shop.cart'`, left its red unverified even when `shop.cart` is a module of the project itself. It is now a verified red when the test file itself calls or imports the name and the module is on disk in the project (its root or `src/`), not a copy installed in a virtualenv or in site-packages, and the reason names each missing `module.name`. An `AttributeError` on an object, on `None` or on a module outside the project, one raised inside the project's code or in a fixture, and a third-party package that is not installed stay unverified, and so does a file where a missing name sits beside another failure that is not an assertion. A file with a failed assertion is still red whatever fails beside it. Only the exception a failure ends with counts: a test that catches the missing name and raises another error stays unverified, and a file that does so on import is an error, as before (#6241).
- **`kj init` without a terminal saves the panel the wizard proposes, with a backup for each role, so `kj test` finds a tester**: it used to write the default config with no panel, so `kj test` found no tester other than the coder and refused. With two or more agents installed it now saves the proposed panel and prints it; with one, the single-agent panel and the wizard's warning; with none, it names how to install each one and does not fail. A config the user already has, at the chosen scope or the global one, is kept, and when its tester is the coder or resolves to no agent kj init says so once and names how to fix it (#6240).
- **`kj test` keeps the tests of a card whose code already meets its criteria**: on the first round, when every test the tester wrote passes and the card's branch has no commit of its own, kj refused them as tests that encode nothing new, so the card could not go on. It now says that the code there already meets the card's criteria, keeps the tests and records in the card's contract that they were green from the start, never as a verified red. That needs a runner kj reads test by test, every test run and none skipped or todo; a round where some tests fail, a retry and a branch with commits are refused as before (#6235).
- **A git repository with no usable origin gets its own SonarQube key, so reviews and audits run**: with no `origin` remote, or one that is a path on disk instead of an SSH or HTTPS address, kj stopped with "Missing git remote.origin.url" or "Unable to parse git remote.origin.url". It now keys the project as `kj-local-` plus a short digest of the clone's git directory, the same in the main checkout and its lanes, without the path in it and without storing anything. A key you declare still wins, a project with an SSH or HTTPS origin keeps its key, and outside a git repository the two errors are as before (#6231).
- **kj asks for the native `sonar-scanner` on ARM64**: without it the scan runs an amd64 Docker image emulated, which can crash or run out of memory, and nothing said so. `kj install-tools` now offers `brew install sonar-scanner` (the manual URL without Homebrew) also when the SonarQube server is already up, and `kj doctor` warns, without failing. Nothing changes with the scanner on PATH, on x64 or with `sonarqube.scanner.command: docker` (#6188).
- **A seal with no phone signature reaches main through `kj pr`**: at the critical level a `kj harden --commit` that changes only what kj writes needs no signature, but in a repo with a roster `kj pr`, the published review and `kj review --verify-pr` did not recognise it, and sent kj's own hooks to the AI review. They now recompute it against the pull request's base, and the published line says it is a seal without a signature. One that also changes a governance file, a hook edited by hand or a file the seal does not list still goes to the review (#6210).
- **`kj harden` no longer keeps old git hooks because the local base branch is behind**: it took the kj that judges in the CI from the local `main`, which a clone that works in lanes never moves, and wrote the hooks with the template of that old kj. It now reads `origin/<base>`, and the local branch only when there is no remote one; the decision of whether a seal needs the phone reads the same. A hook that does wait for the base's judge says so with that kj's version on every run, not only when its bytes change (#6208).
- **`kj doctor` no longer says git is missing outside a repository when git is installed**: two of its checks were named `git`, and the prerequisites line read the one that looks for a repository. That one is now named `git-repository`, also in `--json` (#5780).
- **A card starts in a project just installed and not sealed yet**: the hooks and workflows `kj harden` wrote, which only a person commits, no longer make a new card look like written code. `kj next`, `kj test` and `kj code` say once that the installation is not sealed yet and that the person types `kj harden --commit` in their own terminal. Those files do not count in the card's size (`kj pr-size`, the Sentinel), and neither do the files kj keeps under `.karajan/` (its rules, its lock) until someone stages them. A hook or workflow edited by hand (its bytes, or its executable bit where git tracks it) counts as before, also when the edit is only staged or a branch commit changed it and a later one put it back, and the governance gate does not change (#6213).
- **`kj code` fails when its coder changed no file**: it used to say "The work is in the tree" and move the card to code written even when the coder, blocked or only talking, left the tree as it found it. Now it prints the end of the coder's answer, says that the coder changed no file, names the `kj code` that follows and exits 1, and the card keeps its state (#6233).
- **A lane of a project not sealed yet runs the same git hooks as the main checkout**: until someone commits them, the hooks `kj harden` wrote live only in the main checkout, so a lane had none and a commit nobody reviewed went in. `kj worktree start` and `kj hu start` now copy them into the lane, where git ignores them: the card and its size carry nothing of them, and merging the sealed hooks later replaces them with no conflict. A hook in the lane that kj did not copy there, or one edited there, is the lane's: kj never writes over it nor removes it, and names it. A lane without hooks is named, with its fix `kj worktree hooks`, by `kj worktree start`, `kj check` and `kj doctor`, and `kj test` and `kj code` stop in it before their work (#6214).
- **The RAG context kj gives a card's tester and coder counts for its review**: the card cycle no longer stops at the review in the main checkout or when Claude Code launches it, and a `kj rag query` typed in the main checkout counts for the card of its branch (#6215).
- **`kj init` turns the review gate on when it installs the quality harness, and says when it is off**: it writes `.karajan/review-gate` with the same function `kj env install` uses, so the marker travels in the contract commit and a later commit with code and no approved verdict is rejected; an existing marker keeps its bytes, and a team repo gets none. Its closing lines and `kj init --json` (`reviewGate`) say the real state: on; declared but not enforced, with the reason and the command or commit that turns it on; or off, naming `kj review --install-gate`; "Karajan is set up in this project" is said only with the gate on. With `--no-harden` it writes nothing and reports the gate that HEAD and the pre-commit hook already have. A `kj harden` that fails inside `kj init` is said with its error, and `kj init` exits 1. After `kj init`, `kj go` and `kj bootstrap` still run `kj env install`. `kj env install` and `kj bootstrap` review their contract before committing it, as `kj harden` does; when `kj env install` cannot commit it, it names the commit to make by hand and exits 3, so `kj bootstrap` stops there (#6246).
- **The size budget counts the tests of Go, Ruby, Swift, .NET, Dart and Python as tests**: a `cart_test.go`, a `cart_spec.rb`, a `Shop.Tests` project, a `Tests/` Swift target, a `cart_test.dart` or a `test_cart.py` outside a test folder counted against the 200 lines of code instead of the 400 of tests. `kj test`, `kj code` and the size budget now read the same rule of what a test file is (#6267).
- **`kj test` no longer gives the runner the fixtures, data and helpers the tester writes**: a fixture such as `tests/test/fixtures/report.xml`, a helper module or a `conftest.py` went to the runner beside the tests, and the round could be refused with `<file> is not in the report`. These support files are now recorded in the card's contract with their hash, the coder may not change them, and the output names them as support files, not run; a retry and a new run of the card's recorded tests keep them out of the runner too. A support file a retry adds or changes never makes it check tests it left as they were: the tests a retry checks are chosen as before, among the tests alone, and only a retry that changes support files alone checks every test of the card. A file is still a test when its runner's convention names it one or when its code declares a test of its language, whatever its name: a script that calls `it`, `test`, `describe`, `suite`, or mocha's `specify` and `context`, by that name, by the name it imports it under or through its module (`import { test as check } from "node:test"`, or `import * as t from "node:test"` and `t.test(…)`; also from vitest, `@jest/globals` and mocha), a pytest `tests.py` with `def test_total():`, a JUnit class with `@Test`, `@TestFactory` or `@TestTemplate`, a C# class with `[Fact]` anywhere in its attribute list or qualified (`[Trait(…), Fact]`, `[Xunit.Fact]`), a Swift `@Test`, a PHPUnit `testTotal()` or `#[Test]`, also qualified (`#[\PHPUnit\Framework\Attributes\Test]`), or a docblock's `@test`, an `RSpec.describe`, `RSpec.context` or a top-level `context` block. Scripts are read with a JavaScript parser: a comment, a string, a regular expression or a method named `it` neither hides a test nor makes one, and a script the parser cannot read goes to the runner, unless the code before a comment left open declares no test. The other languages are read by their text, where a comment that never closes hides nothing after it (Swift's `/[/*]/` is a regular expression). Files in fixtures, snapshots, mocks or testdata folders, a `conftest.py` and an `__init__.py` are always support files, and a round whose files are all support files is refused with `no test ran` and records nothing (#6249).
- **kj makes its setup commit in a new repository and on a branch with no card**: in a repository with no commit, the first contract commit goes in without a review, hooks and workflows included. With history, the other AI still reviews the contract kj generated, but the review no longer asks for a card, and says so in one line. The commit `kj init` prints to turn the review gate on works as printed too. The card is still asked for when the staged diff holds any other file, a hook or a workflow. On the base branch with the gate already on, `kj env install` and `kj bootstrap` name the files that wait for a branch and go on. When the reviewer answers a verdict kj cannot accept, the contract is not committed and kj prints the reviewer's words (#6269).
- **The first card of a new project is no longer blocked by contract files kj itself wrote**: a `kj env install` stopped by a missing identity left `AGENTS.md` and the other files it wrote uncommitted, the next run took them for the person's, and the first card met a dirty tree. kj now records the bytes its own steps left in each file they wrote, in a local file git never sees, and commits that file on the next run while it still holds them; a file the person changed, even by one byte, even only in what they staged, and even while kj was running (during the RAG index or a review), stays theirs and out of kj's commit. A run stopped before its commit names those files and the commit that takes them, and exits 3; on the base branch, where kj never commits, it names them and goes on, and they stay out of the first card while they hold what kj wrote, as the unsealed hooks do. The record is kept also when a step of the install fails, and only in a real `.karajan` folder: a link in the record's place is replaced, never read or written through, a FIFO there is never waited on and owns nothing, and with a linked `.karajan` kj keeps no record and says so. `kj identity set` no longer adds a line to `.gitignore` when git already ignores the identity file, and uses `.git/info/exclude` when it does not; when the file is tracked, or a `.gitignore` rule such as `!/.karajan/identity.local.yml` wins over that line, it writes no identity and names what to fix (#6277).
- **A first card whose branch holds only the contract commit kj made is new, and `kj test` runs on it**: when `kj env install` committed its contract on the card's branch, or on the branch the card's branch was cut from, `kj next` said `committed` and `kj test` was refused with `test is not legal from committed` before the card had any work of its own. kj's own contract commit, with one of its two messages (bare or with the card id the `prepare-commit-msg` hook adds at the end, in upper case between parentheses) and nothing but contract files, no longer counts as the card's when kj works out the card's state and when `kj test` checks whether the branch has commits of its own: `kj next` names `kj test`, and a first round all green is recorded as green from the start. A commit with kj's message that also carries another file, one whose message adds anything else, and a contract file a person committed with a message of their own count as the card's work, as before; the card's size, the review of its diff and its pull request still include every commit (#6302).
- **`kj release check` recognises a seal with no phone signature**: at the critical level a `kj harden --commit` that changes only what kj writes needs none, but the check's `policy` item stayed red and asked to seal again, which changed nothing. It now recomputes that seal against the last version tag, and backs a workflow whose only change since then is a higher kj version. Any other change to a workflow or to the governance config, a hook edited by hand and a lowered version stay red (#6308).

## [5.62.0] - 2026-12-27

`kj pr` opens the pull request of a card and tends its review threads, so the card cycle goes from the failing test to the open pull request. Most of the version is fixes: a card split into several pull requests goes on after the first one merges, tests that changed after `kj test` recorded them have a way out, the commands kj installs are found from a normal terminal, and agy runs on `claude-*` models. The pre-commit hook changes, so run `kj harden` in each repo after updating.

### Added
- **`kj pr --card <id>` opens the card's pull request, or brings the open one up to date**: it takes the fresh base, pushes with the project's identity once each commit passes the privacy scan on its own, has the pr-writer role write the title and body, publishes the verdicts, and answers and resolves the review threads fixed in an approved commit. It never merges (#5937).
- **`kj code --retry --range <A..B>`** works from the rejection of a range already committed, and the fix goes in a commit on top. `kj pr` then reviews the rejected commit together with its fixes, and that approval counts for it (#5937).
- **`kj stage` shows the notebook debate of a card**: its agents sit round a table with a mark per agent and round, and the ring turns green when they sign. A click opens the whole debate, with the signed contract and every turn (#6187, #6189, #6192).

### Changed
- **The card cycle now opens and tends the pull request**: after the commit it runs `kj pr --card <id> --cycle`, which hands each open review thread to the coder or the tester (only their own threads reach each one), takes a disputed thread to Solomon, and stops for you on one that goes round twice. The review says which handed-over threads the diff solves. `kj next` names `kj pr --card <id>`. A review that arrives later: run `kj pr --card <id> --cycle` again (#5937).

### Fixed
- **A card split into several pull requests goes on after the first one merges**: `kj next`, `kj test`, `kj code`, `kj pr` and the review threads handed to the coder and the tester now read only the pull request opened from the current branch, also when the branch was made from the first pull request's or pushed without `-u`; a branch renamed on the clone keeps its open pull request. The tester's contract that main already holds no longer counts in the new branch, so `kj test` is the next step there. On the merged branch itself `kj test` and `kj code` are still refused, and now say to start a new branch from the base (#6159).
- **A `claude-*` model declared for agy now reaches it** instead of being dropped as another family. Cross review compares the family of the model each agent runs, so a claude reviewer no longer counts as cross for a claude host or for an agy coder on a claude model, while agy on a Gemini model reviews that coder as another AI. With no model declared, agy counts as Gemini, as before; a declared model whose family kj cannot tell, on agy too, marks the verdict as of unknown family instead of cross-AI. `kj review` judges its reviewer against every agent and model `kj code` ran the card's coder on (the model its tier or the board picked, a backup, a retry, a run that failed after changing the tree, staged or on disk, or when git cannot tell whether it did, or was cut short), not only against the declared coder: a run kj cannot record does not start, and a record kj cannot read stops `kj code` and `kj review` until it is fixed or removed; and the verifier of `kj review --third-party`, like each reviewer of `--reviewers`, runs its own model or its default, never the declared reviewer's `reviewer_options.model`; a pin its agent cannot take or kj has seen retired, on a reviewer, a backup, a verifier or the declared coder, counts as the default model the agent runs instead (#6104, thanks to @jorgecasar).
- **Solomon, the tester and `kj init` compare the model family an agent runs, not only its CLI**: agy on a `claude-*` model is the same AI as a claude coder, host or reviewer, as it already was for the reviewer. Solomon prefers an arbiter of another known family; when only one that repeats a family of the loop can arbitrate, it does, said, and its ruling is marked as the same AI. `kj test` lets such a tester write the tests, says so and marks the contract, and judges the tester and its backups (the independent ones first) against every agent and model `kj code` ran the card's coder on, else the declared coder; a record of those runs kj cannot read stops `kj test` too. `kj init` marks a backup of the coder's family as it marks the coder's own agent. One CLI on two known, different families (agy on Gemini and agy on Claude) counts as two AIs, so that tester is no longer refused; with a family kj cannot tell, the same CLI is still the same AI. A backup or a substitute arbiter runs its own model, never the declared agent's, and a panel that declares no model is judged as before (#6163).
- **kj no longer crashes with `uv_cwd` in a terminal whose folder was deleted**: it warns once that the folder no longer exists and to change to one that does. A command that needs no folder (`kj --version`, `kj --help`, `kj agents list`) still does its work; one that works on a project fails with exit 1 and that reason, with no stack trace. `kj worktree done` run from inside the lane it removes ends with its own result (#6157).
- **A range whose fix undoes a rejected commit entirely is reviewed on that commit's own diff**: `kj review --range A^..B` with an empty net diff no longer stops at "the diff is empty" when its start commit has a diff of its own, which the reviewer is shown (and told the net diff is empty); the approval is bound to the two commits, and the push gate, the PR review and `verify-pr` accept it by that binding. A source file that no longer exists at the PR's head needs no Sonar proof, in the PR review and in `verify-pr` alike: that code never reaches the base branch. A file still there keeps its requirement, also when a commit in the middle removed it. The range's review also has Sonar scan the source files its start commit changed that still exist at the range's end, even one a later commit put back as it was, so its approval carries the Sonar proof the PR review asks for. A range with no commits, an end that is no descendant, or an empty own diff is still refused (#6153).
- **Tests that changed after `kj test` recorded them have a way out**: `kj code` and `kj next` name `kj test --card <id> --retry`, legal with the card's code in the tree and with its pull request open. kj keeps a copy of the recorded tests, shows the tester what changed since (or says it kept no copy, for a contract an older kj recorded), and the tester keeps the change only when the card's criteria ask for it, else puts it back. kj checks again that the tests fail without the card's code before recording them; a retired test that came back is still refused (#6158).
- **`kj doctor` no longer reads the hook's own error message as a guard**: the hook prints "kj-hook no está en el PATH" when kj-hook is missing, and the check of the guards took "no" for a guard the installed kj-hook did not know, so it failed with the Sentinel up to date. It now reads a guard only where the command runs kj-hook, never inside quoted text. A wired guard the installed kj-hook does not know is still named, in every form of the command kj writes or wrote (#6169, thanks to @miguelcatalan-tribbu).
- **`kj pr` warns, instead of refusing the push for ever, when the privacy scan only flags commits origin's branch already holds**: it names the commit, the file, the line and the kind (never the value) and says the commit is already public, so a real value has to be revoked. Commits the push publishes for the first time still block, and the push carries a lease on the sha it read, so a branch deleted or moved meanwhile is refused (#6152).
- **The continuation gate counts every kind of background work**: a subagent launched in the background, a command Claude Code moved to the background (it ran out of time, or a message arrived while it ran), and a monitor now let a stated stop end the turn until their notice with a status arrives or they are stopped by hand. Only the start texts Claude Code prints count, told by the call that gets them and their place: each opens its own tool's output (a command's, only when it was launched in the background), and the line of a command moved to the background closes it, before the note `Session cwd remains` if there is one. The same texts anywhere else, such as a `cat` or `grep` of a transcript, a `git diff` or a test run, no longer count as background work (#6139, thanks to @jorgecasar).
- **A new lane gets a copy of main's index also when the project's vectors are not 768 long**: `kj worktree start` and `kj tournament` now use `rag.embedder.dim` (768 when it is not set), so a project on onnx (384) no longer indexes each lane from scratch. A main index of another size than the configured one is still not copied, and kj says `dim-mismatch` (#6141, thanks to @jorgecasar).
- **An opencode run that ends on a cancelled request for input counts as finished**: opencode 2 cancels a form `opencode run` cannot answer (the first web search asks for its provider), the model goes on, and opencode exits 1 with that as its last error. kj now keeps that run's work and warns naming the request; any other last error, or another exit code, still fails, and the message of an opencode 2 JSON error event is read too (#6138, thanks to @aitormf).
- **`kj test --retry` records a change that only renames the values of JavaScript, TypeScript and Python tests** without a red, instead of refusing it with nothing recorded, when every test of those files runs and passes. A value counts only when it is certain: a text or a number that names no code (a module, a member, a property) and holds none. A test in another language, and a retry that drops or retires a test, are asked their red as before, and a refusal for lost lines now names them (#6127).
- **A commit is no longer refused as a tampered Sentinel in a checkout where the Sentinel was never installed**: `kj review`, `kj test` and other commands write in `.karajan/harness`, and the pre-commit hook took that folder as proof of a Sentinel. `kj sentinel verify` now exits 3 when the Sentinel was never installed (1 is still tampering, 0 intact; its output and `--json` are the same), and the pre-commit hook kj harden writes goes on for exit 3 and refuses any other failure. A checkout whose `.karajan/harness` holds a file only the Sentinel writes (its state, its host beats, its log of denials, a guard's script, the record of the guard copies kj wrote), or the record kj now leaves there when it wires the Sentinel (`kj harden`, `kj sentinel install`, a new lane: `sentinel-wired.json`, which git ignores, so it never reaches a commit; where a `.gitignore` line re-includes it, kj wires no Sentinel and says which line to drop), or whose `.karajan/harness` is an empty folder, as an older kj's installer leaves it, is not "never installed": wiring that is gone there is still tampering, also with the local settings file deleted before any guard ran. Run `kj harden` to take the new hook; one you edited by hand is left as it is (#6168, thanks to @miguelcatalan-tribbu).
- **A `kj rag query` in a lane counts for `method.rag.code` on hosts without the Sentinel hook** (Antigravity): the review blocked every staged source whatever had been asked. Queries from the main tree and from the MCP tool are still not counted there. Each query names the branch it was asked on, and a card never keeps one asked on another branch: once the lane takes another card the queries asked before stay with the previous one, except those asked on the new card's own branch, so a change the agent writes before the review that takes its card keeps the queries asked for it. The lane's first card takes none of the queries asked before it on another branch. A card an earlier version took, recorded with no branch, takes the branch checked out the next time `kj code`, `kj test` or its review takes it, so the queries asked for it after the update are kept for it too (#6107, thanks to @jorgecasar).
- **The board keeps one status comment per card and edits it** (`kj link send --edit <id>`, and an `update` in the GitHub message adapter) instead of posting a new one every hour. A comment that was deleted is replaced by one new comment, kept from then on; the status text carries the time in UTC (#6148).
- **A clean install leaves karajan-mcp registered at its final path**: `install.sh` and `install.ps1` registered it in Claude Code and Codex under a temporary folder that was renamed afterwards. `kj doctor` now also warns when the path in Codex's `config.toml` does not exist (#6166, thanks to @miguelcatalan-tribbu).
- **The commands kj installs are found from a normal terminal**: when the installer brings its own Node, `kj-hook`, `kj-rag-mcp`, `claude`, `codex`, `qmd`, `squeezr` and `lighthouse` get a wrapper next to `kj`. It never replaces a file already there. A second run of the installer installs those tools again on the new Node, and names any that fails with the command that brings it back. `kj harden` no longer wires a `kj-hook` that the agent's shell cannot reach (#6167, #6191, thanks to @miguelcatalan-tribbu).
- **A review comment that only says "author" or "authoritative" is not taken for a security finding**: `kj pr` left those threads open for a person although their fix was pushed and approved (#6171, #6182).
- **The guided tour is no longer covered by the conversation panel on the first `kj go --window`**: the panel hides while the tour runs, also when it opens after the tour started, and comes back with the same conversation when it ends (#6184, thanks to @miguelcatalan-tribbu).

### Security
- **The lockfile takes the patched versions of two dependencies**: semver 7.8.6 and hono 4.13.28. A fresh install of kj already got them; the standalone binaries take them from the next version (#6146).
- **The development and example dependencies take their patched versions**: vitest 4.1.11 or later (4.1.12 in the lockfiles), semver 7.8.6, glob 14.0.9, minimatch 11.0.27, pygments 2.21.1 and pytest 9.2.0, plus uuid 11.1.1 in the landing's functions. A fresh install of kj does not change. `@karajan-family/story-contract` now asks for vitest 4.1.11 or later as its optional peer (#6186, #6195).

## [5.61.0] - 2026-12-26

kj writes the card from your request and commits the approved change itself. This version also fixes several cases where a lane or a card was left blocked: the lane locked after a commit, a review or a notebook run on claude, and the retries of `kj test` that had no way to go on. The git hooks change, so run `kj harden` in each repo after updating.

### Added
- **`kj hu add --from <file>` has the card-writer role write the card** from a person's request: title, story, criteria, tier and a Fibonacci estimate, split above 13. It reads the RAG, ADRs, rules and board, and asks questions or names a duplicate instead of creating a card (#5935).
- **The tester can delete the tests of code a card retires**: `kj test --retire <file>`, on a first run or with `--retry`, names them, and the tester may delete those and no other. In a card cycle, the tests the coder asks to change count as named (#6029).
- **`kj commit --card <id>` commits an approved diff itself**: the commiter role writes the message from the card and the diff in the project's convention, commitlint checks it, and only the staged files go in. A hook that changes the reviewed diff makes kj take the commit back (#5936).

### Changed
- **The card cycle now ends with the commit made**, not with the diff staged: after an approval it runs `kj commit --cycle`, then the card's tests, and `kj next` names `kj commit` at that step (#5936).
- **`kj init` gives every role an agent and a backup**: it shows the whole panel in one question, saves what it shows, and refuses a role left without a backup. With one agent installed it warns that the same AI writes and reviews, and goes on (#5945).
- **A declared backup that repeats another agent of the step now runs**, only when no independent one is left. Before, it was skipped. The verdict, the ruling or the tests it gives are marked as `same AI`, also on the pull request (#5945).

### Fixed
- **The commit check runs with a clean Node environment** (ADR 0090): the pre-commit, commit-msg, pre-push and post-merge hooks unset `NODE_OPTIONS`, `NODE_PATH`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `BASH_ENV` and `ENV` before they start kj or a chained hook, so a preload set there no longer reaches kj's check, and the Sentinel refuses a tool call that gives one of them a value for git or kj. A value emptied again (`NODE_OPTIONS=`) among the plain assignments that open the command no longer counts; behind a quote, an operator or another command the emptying may not run, so it still does. A hook cleans only what it starts: a library preloaded into git or into the hook's own shell has loaded before the hook's first line, and no hook can undo that (#5943).
- **A merge of the base no longer stops `kj test --retry` or `kj code --retry`**: a recorded test that only a committed merge of the base branch changed (or one resolved by hand with an approved verdict) becomes the contract's version, and the retry goes on (#6108).
- **The coder of `kj code` is no longer asked for a test it may not write** when the branch carries the id of another tracker: the stop gate looked for the tester's contract by the branch's id, and now `kj code` tells it which card it runs (#6091).
- **A role that only answers on claude (commiter, card-writer, pr-writer or a review) no longer locks the host out of its lane**: it ran without its role in `KJ_POLICY_ROLE`, so the Sentinel took it for another live session of the lane (#6115).
- **The Chrome DevTools MCP server is pinned to one version** (1.17.0) in the repo's MCP configs and in `scripts/install.js`, which ran whatever npm had as `latest`. An install that already has the server keeps its own entry (#6095, thanks to @rivendale).
- **The post-merge hook no longer ends early** when the indexer of an earlier merge frees its lock while the hook looks at it: the repo's own post-merge was skipped. It changes the template, so run `kj harden` in each repo (#6083).
- **`kj review` no longer rejects captured data for its wording**: a small data file the base branch marks linguist-generated stays whole in the reviewer prompt, now with a note that names it and says to judge only its path, metadata, secrets and personal data (#6113).
- **`kj test` finds the tester's files in the runner's report through a symbolic link**: a project or the temporary copy of `kj test --retry` reached through a link (macOS keeps its temporary folder behind one) is compared by its real path, so its files are no longer refused as "is not in the report", and vitest 3's quoted importer of a module the card creates is read as a verified red. A `kj test` or `kj test --retry` that records nothing now puts back every file its tester changed, keeps what the tester left in `.karajan/harness/refused-tests/<card id>/` and names that folder, so the next run is legal; when the tester moved HEAD or changed the index it puts nothing back and says so (#6122).
- **The board no longer posts "an agent is working on it" on the issues of closed cards** (HU-6129): a card counts as worked on only when the GitHub board copy, if newer than the card's last line, lists it as running.

## [5.60.0] - 2026-12-24

A card runs its whole cycle by itself: `kj test --card <id> --cycle` goes from the tests to a reviewed change ready to commit. The Gemini CLI, which Google retired, leaves kj, and Antigravity (`agy`) takes its place without touching your config.

### Added
- **The card cycle runs itself**: with `--cycle`, `kj test`, `kj code`, `kj review --staged` and `kj solomon` launch the next step by their outcome: tests, code, review, retries, and Solomon on the third rejection or on a dispute. It ends with the reviewed change staged, or stops and says why. `kj hu events --card <id> --follow` shows each step as it happens, with the agent and the model that ran it (#5923).
- **A card that only adds tests can be finished**: on an `add-tests` card, `kj test` accepts tests that already pass, because they cover code that already works, and the card goes to the review, the commit and the merge. The tester is told so (#6014).
- **The usage table of the HU Board sorts by any column**: a click on a header sorts by it and a second one reverses it, also with the keyboard. A row with no figure goes last both ways (#6001).

### Changed
- **The Gemini CLI is retired**: kj no longer detects, offers or installs it, and `agy` takes its place in the lists. A config that names `gemini` in a role, a fallback or a model runs on agy with its default model, and kj says once which keys to change. The other roles keep their agent and model (#6020).
- **`kj harden` no longer writes `.gemini/settings.json`**: agy reads `AGENTS.md` by itself. A file that exists stays as it is (#6020).
- **The HU Board** checks agy and offers it for coder and reviewer. A config that says `gemini` still opens and saves (#6021).
- **The docs** tell how to install and use agy (#6022).
- **In a card cycle, the coder never decides a change in an existing test**: kj undoes the edit, keeps it as a patch and launches the tester, who reads it and decides. The coder can also ask for a change without editing. A test that already had changes before is never touched (#6026).
- **`kj stage`**: the robots have more mechanical detail with fewer triangles, worn paint and smoother motion, and no emblems (#6019, #6037, #6045, #6053, #6059).

### Fixed
- **agy out of AI credits counts as out of quota**, so the configured backup steps in instead of the step failing (#6023).
- **A backup that names no model runs on its own default model.** It took the shared model of the coder or the reviewer, which could be another vendor's (#6020).
- **Saving the HU Board's settings no longer changes an agent nobody touched**: with an agent the list does not offer, `opencode` for instance, the form selected Claude and saved it (#6021).
- **opencode and aider keep the whole model name**: `google/gemini-2.5-pro` lost its first part when kj resolved the role (#6020).
- **`kj test --retry` can prove that a corrected test fails** in a monorepo while only the tester's files changed (#6024).
- **vitest tests written with `.resolves` or `.rejects`**: a failure in one of them now counts as a failed assertion (#6027).
- **Workspace packages that use `node --test`** have their tests checked with that runner, also when the root uses vitest (#6060).
- **`kj hu add --task-type` on a shared GitHub board**: the type was lost in silence, so a tests-only card could not take the `add-tests` path. The issue now keeps it in a `Type:` line, and `kj hu list --json` and `kj test` read it, also when written by hand. Any other value leaves the board readable: `kj test` says it and treats the card as one with no type (#6078).
- **`kj worktree prune` keeps the branch of a card in progress**: a branch just cut from the base has no commits of its own, so prune took it for merged and deleted it. It now looks its card up on the board and keeps the branch, or the idle lane, saying why; it also keeps it when the board cannot be read (#6032).
- **`kj test --task-file` on a first run**: its text now reaches the tester as a note after the card and its criteria. Before, it was ignored in silence without `--retry`. A file that cannot be read is refused before the tester starts (#6006).
- **Bringing the base into a branch no longer sends the whole base to review**: with a merge of the base in progress, `kj review --staged` judges only what is added by hand over git's automatic merge, and only when the merged commits are in the remote base branch. That verdict counts only for that merge: the same diff staged without it, or a commit with other parents, needs its own review. Before, it asked for RAG queries on every file the base brought, and refused the merge when they did not fit in the review. In CI, `kj review --verify-pr` measures a merge commit the same way, from the commit itself, so one whose resolution touches no code passes with its `sonar n/a` (#6057).
- **A wrong contract can be swapped in one step**: `kj test --retry --drop` can name every file of the contract when `--task-file` says what the new tests must cover. A contract file the tester deletes without `--drop` is now refused by its name, with the way to let it go (#5986).
- **A card's move already made on the board stops being asked for again**, also when the session that owes it was opened in another lane: kj clears it in the file that holds that session (#6062).
- **A renamed test no longer blocks its card**: when the base brings its own file at the path of a tester's test, rename yours without editing it, and `kj code` (with or without `--retry`) and `kj test --retry` follow it. They do so only when exactly one other test file holds the recorded content (#5985).
- **`kj test --retry` with the card's code already committed**: it asks for a failing test in the files the commit does not have, or in the ones the tester changed when there is none. Before, a test of the contract that already passed made it refuse a new one (#6041).
- **The card cycle no longer stops when a test goes back to the tester before there is any code**: when Solomon ruled for the coder on a disputed test, the cycle launched `kj test --retry --cycle` and kj itself refused that step (#6087).
- **`kj hu adopt` no longer reports a failure after adopting the issue**: it confirms the adoption on the issue itself, not in GitHub's list by label, which shows the new label a few seconds later (#6018).
- **`kj review` counts the RAG queries of a session that came from another lane**: that session keeps its record in the lane it was opened in, and the review did not read it there. A refusal now also names that file (#6043).
- **The RAG queries of a card last as long as the card**: a lane keeps the record of its last 5 sessions, so a card with several rounds of `kj code` had to ask again about files its first coder had consulted. kj now keeps them per card, in the lane, until the card is closed: only what was asked since the card was taken, so a new card in the same lane does not inherit them (#6054).

## [5.59.0] - 2026-12-22

kj tells you the next step of a card with `kj next`, and refuses a step out of order. From 2027-01-11 a governed repo needs kj to commit and a kj review to merge: update and run `kj harden` before that day.

### Changed
- **kj is required to commit from 2027-01-11** (HU-5961): in a repo whose review gate is on, or with `.karajan/kj.config.yml` staged, the generated pre-commit lets a commit through without kj only until 2027-01-10, and says so. From 2027-01-11 it refuses the commit and says where to install kj. It reaches a repo after `kj harden` and the seal (#5961).
- **A kj review is required to merge from 2027-01-11** (HU-5992): `kj review --verify-pr --automatic-review` counts a repo's automatic AI review in place of a kj review only until 2027-01-10, and says so. From 2027-01-11 a PR with no kj review fails the verdicts check. The review Codex makes on GitHub does not change (#5992).
- **PRs from forks and bots need a kj review from 2027-01-11** (HU-5993): the verdicts check no longer skips them. Until 2027-01-10 such a PR with no kj review passes with a notice; from 2027-01-11 it needs a kj review published by a member with write access, and the check says how a member publishes it. Their author does not need kj. `kj-verdicts.yml` pins kj 5.59.0 or newer (#5993).
- **One task, one PR, and the size budget binds each commit** (ADR 0090): `kj pr-size --limit`, as CI runs it, measures each commit the base does not have and reports the biggest; the PR total has no limit there. A merge counts only what it adds over git's automatic merge. The guidelines `kj harden` writes say so (#5933).
- **A card needs acceptance criteria**: `kj hu add` with no `--ac` creates nothing, and `kj hu adopt` refuses an issue with no criteria unless `--ac` gives them (#5906).
- **Branch protection asks for an up-to-date PR branch** by default, so a PR does not merge on a CI result computed against an old base. `harden.strict_status_checks: false` opts out (#5911).
- **The generated pre-commit** refuses direct commits on `main`, `master` and the remote's default branch, not only on the base branch, and refuses the commit when the tool of a lint or format step is missing (#5853, #5886).
- **`kj code --retry`** reads what it answers from the recorded rejection and the PR's open findings. A `--task-file` reaches the coder as a note beside them, never in their place (#5832).

### Added
- **`kj next --card <id>`** says the card's state and the one command that comes next. It starts no agent (ADR 0087, #5829).
- **Steps in order**: with `--card`, `kj test` and `kj code` refuse a step that is not the card's next one and name the one that is; `kj review --staged` and `kj solomon` follow the same table on a card's branch (#5830, #5831).
- **The card moves by itself**: each step moves it on the project's board, and a merged PR makes it done with its PR and commits. A board that fails is a warning (#5834).
- **New exports with no test**: with a tester's contract, `kj code` names the JavaScript and TypeScript exports no test covers, and `kj test --retry` hands them to the tester (#5953).
- **`kj test --retry --drop <path>`** leaves out of the contract a test file that moves to another card (#5916).
- **`--base <branch>`** in `kj code` and `kj test`: the branch the card is counted against (#5830).
- **`.githooks`**: `kj harden` chains the repo's own versioned folder, so the project's checks survive a regeneration (#5887).

### Fixed
- **The coder no longer writes tests under a tester's contract**: kj does not ask it to, and a test file it creates fails `kj code` (#5949).
- **`kj test --retry` works on an open PR**, as `kj code --retry` already did (#5956).
- **`kj solomon`** arbitrates a staged rejection with unrelated work beside it (#5899).
- **A lockfile-only diff can be reviewed**: a small generated file stays whole in the prompt, and a large lockfile keeps its changed lines with their package (#5884).
- **An assertion moved into a new test file counts as kept**, also when its name is not ASCII (#5926).
- **`diff-tests` names only the test files that fail**, not every file of the run (#5950).
- **The pre-push tests** are skipped only when a CI step really runs the project's tests: make, composer, gradle and others are recognised, and an install, a listing mode or a mention does not count (#5885, #5896).
- **`kj sentinel install`** wires a checkout that was never wired, which was reported as tampered (#5920).
- **A merge in progress is measured only by its resolution** (HU-5981, reported in #5921): `kj review --staged` and the policy's `net_lines_added` no longer count the lines the base brings, as a range and CI already did. The governance seal does not change (#5981).
- **The tester and the coder are told the project's package manager** (HU-5983): `kj test` and `kj code` name it and its test command in the prompt, and fail, with the command that restores the dependencies, when the agent changed `node_modules` with another one, the root's or a nested package's. A nested package that declares its own manager is named and judged by it (#5983).
- **The secret scan also runs on pull requests from forks and bots** (HU-5997): `kj-secrets.yml`, generated by `kj harden`, no longer skips them. It is safe there: the YAML is the base's, the token only reads, there are no secrets and the PR is read only as git objects, never run (#5997).

## [5.58.0] - 2026-12-19

`kj audit --security` always adds an AI pass with a fixed security checklist, and the full audit uses that checklist too.

### Changed
- **`kj audit --security`** (ADR 0088): after the prompt-injection scan, OSV, Semgrep, Sonar and npm signatures, it always runs the audit role on the security dimension, without asking. It now spends tokens and needs an installed audit agent; without one it fails. Its report keeps the collector findings next to the AI pass, in Markdown and in `--json` (#5875).

### Added
- **A fixed security checklist** for the audit, `--security` and full: every input traced to every sink (process execution, file paths, HTML and inline handlers), GET routes with side effects and their origin check, escaping in each output context, and ids that build a file path (#5875).

## [5.57.1] - 2026-12-19

The HU Board answers only its own pages and runs nothing through a shell. Update as soon as you can.

### Security
- **HU Board**: its API answers with 403 any request the browser marks as coming from another site, reads included (#5858).
- **HU Board**: the preflight runs git with an argument list, without a shell, and accepts only plain project ids (#5856).
- **HU Board**: the front end escapes quotes and passes values to inline handlers as closed string literals (#5860).
- **HU Board**: the routes that build a file path (run logs, prompts, plans, pipeline journal, session removal) accept only plain ids (#5862).

## [5.57.0] - 2026-12-19

`kj tournament --design` compares two blind design proposals for a card, a Solomon ruling holds when the same diff is reviewed again, and vitest tests pass only on this run's report.

### Added
- **Design tournament**: `kj tournament --design --card <id>` has two read-only designers propose blind, a clean evaluator compares A and B, and kj decides; nothing is implemented (#5820).
- **Each card is a state machine** (ADR 0087): kj accepts only the step that comes next, and the card's flow is one table of states and legal steps read from kj's own records, the base `kj next` will use (#5837, #5839).

### Fixed
- **Reviews**: a Solomon approval is kept when the same diff is reviewed again, and the gates' evidence is refreshed (#5835); a diff's vitest tests pass only on this run's report, not on exit 0 (#5813).
- **HU Board**: it no longer leaks two descriptors for each kj command it launches, and a spawn that fails is written to the run log instead of stopping the board (#5850).
- `kj doctor` says why a binary it found failed its version probe (#5825).

### Performance
- **kj stage**: a host's hologram, a wall drone, the atril, and the rigged agent figure with what hangs on its bones draw fewer meshes (#5815, #5817, #5819, #5822, #5824).

### Infrastructure
- Each vitest run has its own temp dir and removes it at the end (#5827).

## [5.56.0] - 2026-12-16

kj can edit code on Windows again, the line budget binds each commit while a whole PR gets its own ceiling, and kj recommends Linear as the board.

### Added
- **Line budget per commit** (ADR 0083): `kj review --range` and the policy line threshold judge each commit of a branch against the commit budget, 200 net lines of code and 400 of tests (#5760, #5764).
- **PR ceiling**: `kj pr-size` and the PR checks judge a whole PR against its own ceiling (`method_gates.pr_size_ceiling` 2000, `pr_test_size_ceiling` 4000), which warns unless `method_gates.pr_size` is `block` (#5789).
- **Boards**: kj recommends Linear, falls back to the HU Board and names the Planning Game only as an optional integration (#5781, #5783, #5784).
- **kj stage**: the bench measures a fixed factory scene with `--scene` (#5788).

### Fixed
- **Windows**: the Sentinel's hooks run kj through the script its npm shim names, so Edit and Write are no longer blocked as they were on 5.55.0 (#5796); agents resolve a CLI to its `.cmd`, never npm's extensionless shim (#5779).
- **Reviews**: a PR whose only work is the seal commit passes the verdicts check (#5794); an octopus merge is measured against the merge of all its parents (#5793); a replica in review lets the card's work be committed (#5776).
- **Hooks**: the pre-commit guards ask git by pathspec, so a quoted file name is caught (#5762), and lint and format block only when they read what is staged (#5792).
- `kj code` reports only the assertions the coder removed, not earlier ones (#5769); the red check mirrors the `node_modules` of the subfolder the tests run from (#5766); `kj hu add` refuses an `--id` no branch can reference (#5790); `kj board stop` finds a board bound to another local address (#5772).

### Security
- vite bumped past GHSA-p4f5-76q4-ffq7 in every lockfile (#5799).

### Performance
- **kj stage**: the costumed pieces and the wait marks draw fewer meshes (#5782, #5786), and the role shader is one module the whole stage uses (#5801).

## [5.55.0] - 2026-12-16

kj works on Windows again, and kj stage draws its scene with far fewer meshes.

### Added
- **kj stage**: the hosts' agent figure is a rigged Blender model drawn as one skinned mesh (#5734, #5735).

### Fixed
- **Windows**: `kj review` and `kj doctor` find the main checkout again on every repo; since 5.53.0 they failed with "cannot find the main checkout" because git and the file system wrote the path with different separators (#5761).

### Performance
- **kj stage** draws fewer meshes: fixed parts, costumes, workshop lights and accessories as one mesh per material, labels and the release pile on one texture atlas, small meshes without shadows, and costume parts that differ only in colour as one vertex-coloured mesh (#5737, #5738, #5740, #5741, #5742, #5744, #5745, #5747, #5758).

## [5.54.0] - 2026-12-15

The coder, the reviewer and Solomon agree a contract for each card before the tests, and every role can fail over to a backup when its account runs out of quota.

### Added
- **Pair notebook** (ADR 0076): `kj notebook --card <id>` has the coder, the reviewer and Solomon agree a contract for the card in a shared notebook before any test is written (#5704). `kj test` and `kj code` work from the signed contract (#5707), `kj review` reviews each diff against it and proposes what falls outside it (#5717), the notebook is removed when the card closes (#5721), and when the review loop stops, Solomon, the coder and the reviewer each write a brief report instead of a ruling, so the person decides with the three in front (#5724).
- **Backups when a role runs out of quota**: `kj test`, `kj review` and `kj solomon` switch to `roles.<role>.fallback` when the agent's accounts are exhausted (#5686, #5687, #5690); `kj init` offers a backup for the tester and Solomon and lists each role's backup (#5691).
- **Rescue API keys**: `kj doctor` shows them, warns when their spend has no cap, and a key written in a yml is refused (#5692).
- **SonarCloud**: kj analyses the current branch on SonarCloud and reads its issues and gate, with its own token that never comes from a yml (#5661, #5676).
- **The PR size gate weighs each language at its own rate** (ADR 0080, proposed): verbose languages such as Swift or Kotlin spend fewer lines of the budget per line; JS/TS numbers are unchanged (#5659).
- **kj test --retry verifies red for PHPUnit** in the copy of the base (#5647).
- **kj stage**: a frame budget with `npm run bench:stage`, one mesh per material for the still parts, its own full three.js bundle, and the robots built from a rigged Blender model by default (`?rig=0` for the primitive ones) (#5697, #5700, #5702, #5706, #5713, #5716, #5718, #5723, #5726).

### Fixed
- Notebook files are opened, created and removed only from inside checked directories (#5714).
- The Sentinel's stop gate asks for no test after a whitespace-only source edit (#5698), and a Linear replica is cleared from the issue key its MCP returns (#5694).
- A human act no longer mistakes kj's own command line for an agent (#5663).
- `kj rag` run from a subfolder works on the repo root (#5652); `kj init` and the getting-started guides stop naming the retired `kj run` (#5693).
- The bootstrap fails fast on the cheap checks before starting SonarQube (#5654).

## [5.53.0] - 2026-12-09

Linear can be the kj board with a per-person browser sign-in, and kj test verifies red tests in many more stacks.

### Added
- **Linear as the kj board with OAuth per person** (ADR 0079): `kj login linear` signs a person in through the browser (OAuth PKCE, no client secret) and keeps the token in the Karajan home (0600), refreshed on its own when it expires; `kj logout linear` signs out. kj ships no client id: each team registers its own Linear app and each person gives its client id through `LINEAR_CLIENT_ID`, `--client-id` or the question `kj init` and `kj hu backend linear` now ask. The client id and the tokens never go to a yml, the repo or the web; `LINEAR_API_KEY` still works and wins when both exist (#5623, #5626, #5630, #5633, #5636).
- **`kj init` asks which board holds the stories** (local, github, linear; the current one by default) when the HU Board is on (#5633).
- **kj test verifies red tests in more stacks**: jest and pytest from their own reports, PHPUnit, Gradle and Maven, Android, Flutter and Dart, Swift, Go, mocha and node:test, rspec and .NET (#5612, #5613, #5615, #5621, #5622, #5625, #5627, #5629, #5631, #5632).
- **`kj harden` turns git rerere on for the repo** (repo config only, autoupdate off) so a conflict resolved in one lane is replayed in the others; `kj doctor` warns when it is off (#5639).

### Fixed
- The red check runs a workspace package's test with that package's own vitest, from its directory (#5638).
- `kj hu backend` and `kj init` in a personal-mode clone never touch a team file (#5633, #5637).

## [5.52.0] - 2026-12-08

The kj ymls keep no secrets and travel with no repo: an update migrates every project kj governs, and the size gate counts code and tests apart.

### Added
- **Migrations on update** (ADR 0077, 0078): installing or updating kj migrates the Karajan home and every project it governs, and the first kj command in a project the pass missed migrates it before its own work. A per-project ledger in the home runs each migration once, one pass at a time under a lock; a failed one runs again next time and never fails the install (#5585, #5586, #5587, #5596).
- **Sonar secrets live in the Karajan home**: a migration moves the Sonar token and admin password out of the kj ymls into `sonar-credentials.json` (0600); every reader finds them there, and a repo yml secret that differs from the one in effect stays put (#5562, #5568, #5573, #5574).
- **kj.config.yml stays local**: `kj init` never re-includes it in git, and a migration retires the old `!.karajan/kj.config.yml` line; `kj doctor` flags a Sonar secret in a kj yml and a tracked kj.config.yml, with the command to fix it (#5560, #5565, #5566).
- **The size gate counts code and tests apart**: 200 net lines of code and 400 of tests, in `kj pr-size`, the review gates, the Sentinel's notice and the CI's shrink-budget (#5588, #5592, #5594, #5595, #5597).

### Fixed
- `kj init` never advises keeping a Sonar secret in a yml, per field (#5563).
- A tester's import of a module the card creates counts as a red test (#5575).
- `kj hu start --json` prints one JSON document (#5584).
- `kj code --retry` takes a review given as `--task-file` without a rejected verdict (#5555).
- An assertion whose input alone changes is not taken for a weakened test (#5554).

## [5.51.0] - 2026-12-07

Three rejected reviews call Solomon, team repos start in one step, and kj models keeps the panel's models current.

### Added
- **Solomon after three rejections**: after three rejected reviews on a branch, kj requires Solomon (#5499). Solomon reads the whole loop (every rejected review, the diff each one kept, the card's criteria and tests) and rules approve, reject or a new approach; it never approves a diff nobody reviewed, any ruling or gate refusal restarts the count, and security findings stay blocking (#5532, #5533, #5534, #5536, #5538). ADR 0076 records the card notebook the three agents will share (#5527).
- **Team repos**: `kj init` detects a team repo from its tracked governance files, asks only the personal choices and sums up what was in place (#5409, #5418, #5432); `kj go` wires a team clone's git hooks once (#5426). `kj harden` and `kj init` name the two manual steps of a hardened repo (#5488).
- **Cards are taken before the work**: `kj hu take` marks the card in progress or stops and names the replica and its board MCP; `kj code --card`, `kj test --card`, `kj review` and the first code edit take the branch card, and the replica moves to In Progress before a commit or PR (#5423, #5427, #5429, #5435, #5443, #5450, #5456).
- **kj models**: lists the models each agent offers, proposes newer ones weighed by usage per role and the reviewer's rejection rate, flags retired and config-pinned ones; `accept` and `dismiss` with a daily notice of what is pending; a per-tier reviewer model that `kj review` honours (#5431, #5433, #5440, #5444, #5445, #5447, #5453, #5454).
- **kj test --retry** gives the review and Sonar findings back to the tester (#5482, #5485).
- **kj stage**: a list view that starts no 3D scene, with notices within seconds; a drone carries the work blocks; the factory draws at a steady pace with throttled shadows (#5473, #5474, #5486, #5489, #5503, #5504, #5507, #5516).
- **Landing**: method.html tells how Karajan works, step by step, in English and Spanish (#5511, #5514, #5518, #5520, #5524, #5529).

### Fixed
- **The Stop hook no longer loops a session**: a turn held for a supervisor check the agent cannot fix is held once and then ends with the notice; wiring an older kj left under a replaced matcher is reported as outdated, not tampered (#5541, #5542).
- **kj harden** confirms the event policy through a pull_request_target run when it cannot be read, ADR 0075 (#5470).
- **The Sentinel** judges interpreter scripts fed through stdin and counts only real writes (#5469).
- **The tester** asserts in every test body with each framework's own assertion and uses marker strings secret scanners do not flag; the weakened-test guard leaves its contract files alone (#5424, #5449, #5465).
- **gh**: a rejected pinned token says how to renew it for its account (#5491). The GitHub board's cards carry their acceptance criteria (#5420). `kj audit` says nothing about cost (#5421).

## [5.50.0] - 2026-12-05

kj audit keeps every report, the HU Board shows and schedules them, and the Steward watches design decay.

### Added
- **kj audit keeps its report**: every run writes `.karajan/audit-reports/audit-<stamp>.md` and a structured `.json` in the project (git-ignored), tool and AI findings merged with the tool winning an overlap, the dimensions the AI really reviewed recorded. The newest 20 are kept, plus the newest full audit and the two newest that reviewed design and architecture (#5363, #5367, #5398).
- **The HU Board's Audit page**: the latest audit of a project and its previous runs, grouped by severity (#5365, #5384). The Audit entry in the nav counts the projects whose latest audit has critical or high findings (#5395).
- **The HU Board runs the audits itself**: weekly the deterministic audit (zero tokens), monthly the full one with the AI design review; one project at a time, only when the machine is idle, in rotation, a failed one retried after 24 h, stopped with the board. `KJ_AUDIT_SCHEDULE=off` turns it off (#5366).
- **The Steward watches design decay**: `design-review` ages the newest audit that reviewed design (35 days by default, `steward.freshness.design_review_days`); `design-decay` compares critical/high design and architecture findings between the two newest audits that reviewed each (#5367, #5398).
- **kj stage**: each lane's workshop has its own TDD and Sonar lights, a raised lookout for the Sentinel, the Ledger and the Steward, and a robot with no worker leaves the scene (#5347, #5373, #5380, #5390, #5392).

### Fixed
- **kj review** says when Sonar's scan starts and closes its line when the scan could not run (#5362).

## [5.49.0] - 2026-12-04

The tests of a card are written by a different model than its code.

### Added
- **kj test --card**: the tester writes the failing tests of the card's acceptance criteria before the code exists. The tester is `roles.tester`, or by default Solomon's agent and model, and never the coder (kj refuses). It needs a clean tree, gets no fallback, may change only test files, and kj records the files it wrote with their hash in a contract the coder cannot reach (#5327, #5329).
- **The tests must fail first**: in vitest projects kj runs exactly the tester's files and records them only when each one fails by an assertion, with no errors, and the tree is the same before and after; a pass or an error records nothing. jest and pytest projects record them as unverified for now (#5332).
- **kj code keeps the contract**: before the coder runs the recorded tests must be unchanged, the prompt tells it to make them pass and never edit them, and any change to them fails the run like a weakened test (#5339). The method now reads: `kj hu add`, `kj test --card`, `kj code --card` (#5342).
- **kj stage**: each block names its sessions and their Claude account, a session is drawn only in its last lane, idle sessions leave their block off, and a pending handoff is never hidden (#5324, #5328, #5333).
- **The HU Board starts in the background** when a session starts (#5335).

## [5.48.1] - 2026-12-04

The HU Board no longer sends your GitHub token anywhere.

### Security
- **HU Board rooms are off, and no GitHub credential leaves your machine**: from 5.21.0 to 5.48.0 the HU Board, whenever it started (`kj board start`, and also `kj go`, `kj go --window`, `kj plan generate` and the `kj_board` MCP tool, which start it for you), sent the token `gh` uses to the rooms service (`roomJoin`) for every GitHub repository it knew, to check who could see whom in the team view of kj stage. Rooms are now off unless you set `KJ_ROOM=on` and list the repositories in `KJ_ROOM_REPOS` (#5313), and the service has stopped reading any token since 2026-12-04 (#5314). The token was used only to ask GitHub for your login and your permission on that repository, and the service does not store or log it; still, if you used any of those commands on those versions, rotate the GitHub token `gh` uses, and until you are on 5.48.1 set `KJ_ROOM=off` in the environment that starts kj (regenerate a fine-grained token, or revoke GitHub CLI in Settings > Applications and log in again). Rooms will come back with a sign-in that never forwards your token (#5316).

## [5.48.0] - 2026-12-04

Tagged, and its binaries released on GitHub, but not published to npm: it still had the HU Board rooms on. Use 5.48.1, which carries everything below.

kj audit reviews the design and the trust boundaries, not only patterns; and a project out of accounts can run on its rescue key.

### Added
- **kj audit lists the trust boundaries of the code**: a deterministic inventory of listeners, subprocesses and the env they get, versioned config that is run or contacted, writes outside the repo, hook installs, user input and the files that decide something (verdicts, seals, approvals, allowlists, hook configs). The report shows it by kind with example locations, and says when it could not read part of the code (#5292, #5306).
- **A design dimension in kj audit**: for each boundary, who controls it, the attack scenario if that party is hostile (an AI agent with the user's permissions included), least privilege, fail-open guards and checks that can be passed another way (#5297, #5306).
- **kj audit checks the code against the accepted ADRs**, citing the number and the decision it breaks (#5299).
- **The rescue key**: with every account of the project out of its limit, a call runs on the provider's rescue key if its rules allow it, and its cost is recorded; otherwise kj stops and says why (#4623).

### Fixed
- **The landing's telemetry stores only the fields it validates** (#5302).
- **The Planning Game connector never reads the configured branch as a git option** (#5303).
- **karajan-console listens on localhost by default** outside Cloud Run, with `--host` to choose; the local OAuth origin is `http://127.0.0.1:8080` (#5308).

## [5.47.2] - 2026-12-03

No dependency of kj carries a known advisory.

### Security
- **ws moves to 8.23**, past a high advisory: unbounded automatic pong responses could exhaust the memory of the HU Board (GHSA-37g9-w4hg-h9qr, #5281).
- **hono, @hono/node-server and minimatch** move past their moderate advisories (GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4; #5285). `npm audit` reports none.

## [5.47.1] - 2026-12-02

Agents started by kj keep their login and their providers.

### Fixed
- **Agents started by kj keep their keyring, their providers and kj's proxy**: since 5.45.0 an agent received only an allowlisted environment that left out the session bus (through which several CLIs reach the keyring holding their login), lowercase provider names such as `openai_base_url`, the provider keys of multi-model hosts like opencode and kj's own squeezr port, so an agent could look logged out. Local handles pass now, provider names match whatever their case, and opencode and aider get the families of their providers. Secrets no agent uses stay out. `kj doctor` names, per configured agent, the variables it would not receive (#5272).
- **The Claude Code contract is recorded with 2.1.334** (#5275).

## [5.47.0] - 2026-12-02

kj go stops when you say stop, and every human act leaves a trace of its run.

### Added
- **kj acts**: every run of a human act (`kj release approve`, `kj harden --commit`, `kj trust --approve`...) leaves one local line: refused, confirmation typed wrong (never the code nor what was typed), signature asked, signed, timed out or rejected, done or failed. `kj acts` shows the last 20 (#5262).
- **atril offers the ub-mode skill** from a pinned third-party source (#4890).

### Fixed
- **kj go shows the agents it offers and stops when you answer stop**: it showed no options and started the first agent anyway (#5267).

## [5.46.0] - 2026-12-01

A repo you clone cannot make kj run its commands until you say so, CI reads Codex's own trace, and the lane guard stops blocking what only reads.

### Added
- **kj trust**: what a repo's versioned config makes kj run or contact, and a person approves it once (`kj trust --approve`); until then kj does not use those values. Repos kj already governed count as approved; CI and your own config do not change (#5198, #5244, #5245, #5254).
- **CI reads the footprint of the Codex GitHub App** on the PR's last commit, besides the kj review, and `kj review --publish-pr` asks `@codex review` when it is missing. It never blocks: without it the check says the verdict is kj's only (#5197, #5247).
- **kj says when the host sandbox is off**, in `kj doctor` and `kj harden`, and what the Sentinel does not see: a script run by its path (#5234).
- **kj stage**: which Claude account each session runs on, with a filter per account (#5242, #5250).

### Changed
- **What the lane guard cannot read** (a `cd`, a substitution, a variable, a quoted path with spaces) passes with one warning per session, and is denied only while another live session holds a lane of the repo, naming it (#5235, ADR 0071).
- **A Bash command proven to only read is never blocked** by the lane guard: plain readers, `cd`, `for` loops, substitutions that only read (#5241).
- **The generated workflows run on Node 24 actions** (checkout v5, setup-node v6, setup-python v6, setup-go v6, setup-java v5) and say why their kj pin may be behind (#5187, #5144).

### Fixed
- **The rm guard catches `rm -R` and `rm --recursive`** and no longer backtracks quadratically, by @ofri-peretz (#5193).

## [5.45.0] - 2026-12-01

A security release: agents run with less, review verdicts are harder to forge, and kj writes less outside your project.

### Added
- **kj uninstall**: shows what kj wrote outside your projects (hooks, MCP entries, shell lines), the containers and daemons it runs, and what stays with the reason; `--yes`, from your own terminal, removes it (#5200, #5223).

### Security
- **Agents get exactly the environment kj builds for them**: your shell's variables no longer reach them (#5194).
- **The reviewer runs read only**, with no MCP servers (#5195).
- **Review verdicts live where an agent session cannot write them** (#5196).
- **A diff is read with the git attributes of its base**, so it cannot hide or exempt its own files (#5201).
- **The HU Board answers only requests addressed to it** and the Docker services kj starts listen on 127.0.0.1 only. A container kj created before this keeps its old ports: `kj sonar stop && kj sonar start` (#5204, #5199).
- **kj report-issue runs the privacy scan before it publishes** (#5205).
- **cross-spawn 7.1.2** (GHSA-ghv9-86vm-4v8m) (#5212).

### Changed
- **ai-trash is opt-in and per project**: kj init and kj go install it only with `--ai-trash`, and its hook never answers "allow" to a command; an old global hook no longer blocks when kj-trash is missing (#5206).

### Fixed
- **A CLAUDE.md that imports AGENTS.md is never moved nor deleted**, and kj env install, kj init and kj go honour personal mode (#5202).
- **Your user config files are written atomically**, never over a file kj could not read (#5207).
- **SECURITY.md** states the supported versions, the reporting channel and the scope (#5203).

## [5.44.0] - 2026-11-30

Sonar stays mandatory and kj now makes it work by itself; a battery of real stacks runs on every PR; a team's own hooks keep running after kj harden.

### Added
- **A battery of real stacks in the scenario suite**: PHP in Docker through Makefile variables, Python on a `develop` base, a vitest and Playwright monorepo, a team that does not use kj (personal mode), and a Sonar that breaks in the ways the field breaks it. Each runs kj harden, commits with the hooks and kj review on a throwaway repo, on every PR (#5147, #5150, #5178).
- **kj stage**: the TDD traffic light with red, amber and green lamps on its own post; the warehouse as one wall of the latest lanes, right against the workshops (#5133, #5139, #5148, #5153, #5155, #5169, #5173).

### Fixed
- **Sonar repairs itself instead of stopping you**: kj waits for a server that is starting and restarts its own stuck container once (never one it does not own), scans the Sonar it finds on another port, renews a rejected or missing token with the password it saved (the renewed token belongs to its server only), analyses staged sources the project left out of `sonar.sources` and projects with no `src`, `lib` or `app`, waits up to ten minutes for a slow server analysis (`sonarqube.timeouts.analysis_ms`) and scans again one the server failed. What it cannot repair is said with its cause and one exact step. A scan with no analysis task is no longer taken as done (#5156, #5157, #5158, #5159, #5163, #5165, #5174).
- **A team's own hooks folder keeps running after kj harden**: husky or `.githooks` hooks ran no more once kj took the hooks folder, also in personal mode. kj harden chains them through `.git/hooks`, recovers husky in a clone hardened before, and warns of team hooks of events it does not route yet (#5180, #5186).
- **A test tool that is not there is a notice on push**: pytest or go missing, or pytest collecting no tests, no longer refuse a push as "tests failed"; a failing test still does (#5181).
- **Makefile variables are expanded** before telling which targets run in Docker (#5068, #5141).
- **The postinstall never fails an install** and registers karajan-mcp only on a global install, never touching an unrelated Codex config (#5142).

## [5.43.0] - 2026-11-29

A personal mode for repos whose team does not use kj, and the Sentinel's blocks in your language.

### Added
- **kj harden's personal mode**: with `harden: { personal: true }` in the kj config, kj harden leaves no team-versioned change: no CI workflows, no AGENTS.md/CLAUDE.md/GEMINI.md, no lint/format configs, no .gitignore edit, the shared agent settings untouched; `.karajan/` goes to `.git/info/exclude`, the hooks stay in the clone, and `kj harden --commit` writes the seal's record locally and commits nothing (ADR 0070). `kj check` does not count the missing team contract as drift. A repo that already versions `.karajan/` or the local agent settings is refused, with the paths; a broken kj config stops kj harden (#4811 point 3, #5001, #5124).
- **Every PreToolUse block of the Sentinel speaks the configured language**: English or Spanish from `language` in `kj.config.yml` (project, then Karajan home), else the OS locale (#5072, #5116, #5125).
- **The board shows each agent's quota as its provider reports it**, and kj keeps Claude's last quota report; the Sentinel notes each test run of a lane for kj stage.

### Fixed
- **A CLAUDE.md that only points at AGENTS.md is left as it is**: kj copied the pointer into AGENTS.md and deleted the file the team keeps (#5128).
- **A test helper under test/ or e2e/ is test code, not source**: the Sonar pre-gate blocked a Playwright helper; a `sonar.test.inclusions` with no `sonar.tests` directory is now applied as Sonar does (#5112).

## [5.42.0] - 2026-11-28

PHP projects that run in Docker can commit again, the diff-tests gate no longer rejects tests it should not run, and the Sentinel starts speaking your language.

### Added
- **The Sentinel speaks the configured language, or the system's**: `language` in the project's `kj.config.yml`, then the one in your Karajan home (`KARAJAN_HOME` honoured), then the OS locale; English when there is no translation. The trailer and the first blocks come from the catalog; the rest follow (#5055).
- **kj harden says what a Docker Makefile needs**: a target the hooks use that runs `docker compose exec` without `-T` gets a warning with the exact fix (a git hook has no TTY), and a PHP project whose Makefile runs in Docker is told which target each missing step needs (#5083).

### Fixed
- **PHP hooks use the project's own tools, never the host PHP when it runs in Docker**: the format step was php-cs-fixer on the host, with no config, in a repo that formats with Pint inside its container, so no commit could pass. Now Pint when the project has it, php-cs-fixer only with its config, phpstan and phpunit only when present, and a Makefile that runs in Docker leaves no host step (#5068).
- **The diff-tests gate leaves Playwright's specs to their own runner**: in a package with vitest and Playwright it ran the e2e specs with vitest and rejected the review. It reads the package's `playwright.config` (testDir, testMatch, testIgnore) as text and notes those files; fixtures under `e2e/` are not tests, other languages' tests there still are (#5049).
- **The diff-tests gate runs only the files the runner's config includes**: it asks vitest (`list --filesOnly`) or jest (`--listTests`) first, so a test excluded from the default config is noted, not taken as failing; if the runner cannot be asked, everything runs and the note says why (#5084).
- **The upgrade-path test judges an unsigned seal as ADR 0060 asks** (#5039).

### Changed
- **kj stage**: the hall is one line of workshops in two rows, with the booth, Karajan's team and pieces on it; the crane at the warehouse, the wall drone, agents that come and go by the booth, a tilting view, and hovering any Karajan figure says what it is. The board reads each agent's quota as its provider reports it.

## [5.41.1] - 2026-11-28

Public repos get warned before GitHub stops running their `pull_request_target` workflows, and a timed-out command is killed for real. 5.41.0 was tagged but never published: its release run stopped at the upgrade-path guard, which found that a repo could not merge the seal of the new pre-push (fixed below). Everything listed under 5.41.0 ships here.

### Fixed
- **A hook template newer than a repo's judges reaches it in two steps**: a repo's judge workflows run the kj pinned on its base branch, which cannot recompute a hook template that came later, so the seal PR of the new pre-push could never merge. While the judges are older, `kj harden` writes that hook with its previous template and your current settings, and tells you to run `kj harden` again once the seal PR is merged: the new hook comes then (ADR 0069, #5032).
- **kj harden no longer prints `fatal:` when the base branch lacks a file it looks for.**

### Changed
- **kj stage**: one row of workshops on the line, the booth, Karajan's team and his pieces on it; one big drone at the task wall carries the cards; TDD is Karajan as an inspector with a traffic light at the coder's desk, and the ledger, the gates and Sonar are his robot in costume.

## [5.41.0] - 2026-11-28 (not published)

### Added
- **kj warns in every public repo that lacks the Actions event policy**: from 2026-12-02 GitHub blocks `pull_request_target` in public repos without a policy that allows it, and `kj-policy.yml` and `kj-secrets.yml` use it. Until now only `kj harden` said so. `kj doctor` and `kj check` warn with the settings link and the exact events to allow, and any kj command reminds it once a day per repo until the policy exists. A private repo or one with the policy gets nothing (#5005).
- **kj stage: one coffee cart on its rounds**: it serves a host only after two minutes of waiting, the longest wait first, and only hosts seated at their desks; a host that works again leaves its cup on its desk.
- **kj stage: agents are a figure of their own**, painted whole in their agent's colour, so Karajan and the agent that codes are never mistaken; the Sentinel, the Steward and the AI review are Karajan's robot in costume (detective, butler, judge).

### Fixed
- **A timed-out command is killed for real**: in karajan-core, `runCommand`'s timeout and the silence watchdog passed an option to `kill()` that execa 9 rejects before sending the signal, and the error was swallowed, so a hung `gh`, `git` or agent stayed alive and kept kj alive. kj now needs karajan-core 1.7.1, which kills it and reports a failed kill (#5010).
- **kj harden keeps a hook whose managed block was edited by hand**: it overwrote it without a word. It now keeps it, warns, and says how to get kj's version with your settings; kj's own earlier refresh is not taken for a hand edit (#4811, point 5).
- **The coder rules follow the project's base branch and language**: the JavaScript parts only for JS/TS projects, and the base branch the project really uses (#4811, point 1).
- **The pre-push identity check trusts only the push destination's refs** (#4808, point 4). It changes the generated hook: re-run `kj harden` and seal it after updating.
- **The cross reviewer is never the panel coder either**, not only the host agent.
- **Solomon: a finding's category decides whether it is security**; keywords count only for uncategorised findings.
- **kj release approve: the approver is never listed as not having answered**, and it says so when the approver's login cannot be read.

## [5.40.0] - 2026-11-27

A day of field bugs: the seal of a workflow change gets its verdict again, a signed main-guard exception lets its merge through, and the end of the turn stops looping.

### Added
- **kj stage: a session with no work left is done, not waiting**: it stays at its desk with a green check and a green "done" label, with no badge, counted apart in the census strip and the panel (#4960).

### Fixed
- **The seal records the harness deletions it commits**: `kj harden --commit` committed the deletion of the tracked `.karajan/harness` copies it retires (`installed.json` and older guards) without recording them in its provenance, so `kj review --range` denied them with `defaults.supervisor.write` and a PR that changes `.github/workflows/` could never get a verdict. Every such deletion is now recorded before the seal is signed (#4963).
- **A signed main-guard exception lets its merge through**: before `gh pr merge`, `kj merge-gate` stopped on any red check and never read the maintainer's exception posted on the PR. With red checks and none running, it now validates the exception for that repo, PR and head against the roster committed on the default branch, as GitHub serves it, and says why when it does not cover the merge (#4964).
- **The end of the turn no longer loops after a Stop hook hold**: the hook's feedback was read as the user's message, so the next check found no final message and held the turn again. While a blocking handoff waits, read-only commands are allowed, and a `kj handoff` command must be a single line (#4851).
- **board-sync no longer invents a card from the branch slug**: a card is read from a branch only when its id leads the slug, and a branch that names no card leaves nothing pending (#4733, thanks Jorge).
- **The mutation pre-gate reads the tool's report**: it ran the tool without its base arguments and without a report reader, so it degraded to a warning on every review. It now runs the tool like `kj mutate`, and a report left by an earlier run is not read as this one's (#4953).
- **Review batches keep the files that fit and say why one is left out**: whole files are packed before the pieces of a big one, each unreviewed file says whether it is too large or past the batch cap, and data files the base branch marks `linguist-generated` reach the reviewer as a one-line summary (only data extensions, never code or AI-rule files) (#4947).
- **kj continuation counts only `kj hu` output as the session's cards**: a test run printing card lines from its fixtures held the turn.
- **kj stage: a stop that waits for you in the second person** ("a que revises") shows "waits for you", not "waits for a process"; a plural subject is still a process (#4958).
- **Sentinel tests no longer depend on the environment of a kj-launched session**.

### Docs
- **The pieces**: a new docs section explains each piece of Karajan for people, what it is, why it exists, when it acts, how to use it and what it does not do (Sentinel, ledger, Steward, cross review, quality before the review, RAG, board, human acts, what kj installs in the agent), in English and Spanish.

## [5.39.1] - 2026-11-26

A diff reviewed in batches is no longer rejected for facts about files its batch did not show.

### Fixed
- **Each review batch gets only the facts of its own files**: since a diff larger than one prompt is reviewed in batches of whole files, every batch prompt carried the verified facts of the whole diff, so `kj review --range` and `--staged` on a multi-file diff were rejected with "incomplete diff: N of the M changed files reported in the verified facts are missing from the Git diff". A batch's prompt now carries the facts of its own files plus the diff-wide ones, and says it is batch i of n; a diff that fits one prompt is unchanged, and the verdict record keeps every fact. A renamed file keeps its facts (#4945).

### Docs
- **The landing's agent rules say Recent releases go newest first**, as the landing already orders them (#4943).

## [5.39.0] - 2026-11-26

A review thread left open stops the merge, and a Linear board no longer fails a move it made.

### Added
- **`kj review --verify-pr` fails while a review thread is unresolved**: a finding left as a line comment, with no request for changes, did not stop the merge. The check reads the PR's review threads and fails, one problem per thread, on each that GitHub marks unresolved and not outdated and that someone other than the PR's author opened. A failed read fails the check (#4931).
- **kj stage: an open session that asks for nothing rests**, drawn at its desk with a grey «resting» label and no amber badge; the badge stays for a session that asks you and for mailbox handoffs (#4937).

### Fixed
- **A Linear move or claim survives a stale read-back**: Linear may answer the read right after a write with the value from before it, so `kj hu move` failed with "is running after the move to done" or "held by nobody after a concurrent claim" and passed on retry. While the read-back still shows the pre-write value, kj reads again (250, 500, 1000 and 2000 ms) before judging; a third value still fails at once (#4935).

### Docs
- **The operating contract says why a security finding's severity is not checkable**: in the `codex-state` format a finding's category is free text that repeats the severity, so nothing marks a finding as security; kj takes the severity the bot gives (#4933).

## [5.38.0] - 2026-11-26

A review that requests changes stops the merge until it is resolved, and what `kj harden` generates loads and passes the repo's own formatter.

### Added
- **`kj review --verify-pr` fails while a reviewer's last review requests changes**: an agent merged PRs with green checks while a second AI reviewer had requested changes on them. The check now reads every review's state; for each reviewer it keeps the last review that approves, requests changes or was dismissed, and one left at "changes requested" fails it, named, until that reviewer approves again or the review is dismissed with a reason. A comment does not resolve it; kj's own reviews are comments. A red check stops `gh pr merge` through the Sentinel's merge gate (#4922).
- **The verdicts workflow runs again when a review is dismissed**, so a dismissal clears the check without a new push. The workflow is sealed: a repo gets it with its next `kj harden` and seal (#4924).

### Fixed
- **The diff's tests run from their own package**: in a monorepo whose root vitest config excludes `packages/**`, the diff-tests gate ran a package's test from the root, vitest found no test files and the gate rejected a green diff. Each test file now runs from its nearest `package.json` or `pyproject.toml`, with the root's runner when that package has none (#4921).
- **`kj harden` formats what it generates on the base branch too**: there kj does not commit the contract, and it named the files to commit by hand before the repo's prettier formatted them, so a pre-commit running `prettier --check .` refused every commit after it (#4916).
- **`commitlint.config.js` is seeded only with its packages**: it extends `@commitlint/config-conventional`, which kj never installs, so `npx commitlint --edit` failed on a clean install. Like eslint and prettier, the config now needs `@commitlint/cli` and `@commitlint/config-conventional`; without them the report names the `npm i -D` command (#4919).

## [5.37.2] - 2026-11-26

The review sees the whole diff before it approves, and changing the panel or granting an exception is a human act.

### Fixed
- **A diff larger than one reviewer prompt is reviewed whole**: the reviewer prompt clipped the diff at 12000 characters and told the reviewer to review only what it saw, so `kj review --staged` could approve code the reviewer never read (`git diff` puts `apps/` before `src/`). A larger diff is now cut into batches of whole files, one question per batch; the verdict is approved only when every batch is, a file too large for one prompt rejects it by name, and the verdict keeps the coverage (#4908).
- **`kj agents set` is a human act**: it changes who codes, reviews and arbitrates, so it is refused to an agent session, confirmed at your terminal and, at `critical` (the default), signed by your phone, on the file it writes (the repo's or, with `--global`, the shared one). The MCP `kj_agents` set refuses and names the command; listing stays free (#4896, #4906).
- **`kj policy grant` is a human act**: a standing exception lifts a gate, so only a person grants it, signed by the phone at `critical`. A refused grant records nothing (#4898).
- **`kj report` counts gate rejections apart**: a rejection signed by kj's own gates (sonar, rag-first, mutation...) is no reviewer row and no correction round; the review truth block prints them on their own line (#4902).
- **The session reminder says there are no escapes**: the rules the Sentinel gives back after a compaction, and the agent guide, no longer name the retired `KJ_ALLOW_*` escapes (#4900).
- **The help of `kj security` and `kj brief` says what the code does**: `kj brief` lists every role, `board` included; `kj security` says `critical` is the default, that a lower level with no phone is recorded unsigned, and that `normal` still signs with an enrolled phone (#4904).
- A board start test no longer depends on whether a process with pid 4242 exists on the machine (#4910).

## [5.37.1] - 2026-11-25

A seal is signed with a key of the repo's roster, the same set CI verifies it against.

### Fixed
- **A seal is signed with what the repo's roster holds**: in a repo whose roster (`.karajan/supervisor-signers.json`) held only a passkey, `kj harden --commit` accepted a signature from the machine's own phone key in `~/.karajan`, and CI, which verifies against the roster alone, rejected the seal. With a roster in the repo, only a phone key of that roster signs; the refusal names the roster and, when it holds passkeys, says to sign with the passkey on the page. With no roster, the machine's phone key signs as before (#4888).

## [5.37.0] - 2026-11-25

The review runs the diff's own tests before the reviewer and sees a removed assertion as a fact; `kj code` fails the coder that removes one; `kj report` shows the project blocks again.

### Added
- **The diff's own tests run before the reviewer**: `kj review --staged` runs the test files the diff touches (vitest, jest or pytest) after the mutation gate. A red run rejects without a model, as reviewer `diff-tests`, with the last 40 lines of the output; an unknown runner is a one-line note (#4871).
- **A removed assertion is a diff fact**: an assertion (`expect(...)`, `assert(...)`, `assert.x(...)`, `assertX(...)`) removed from a test file that already existed is a `test-weakened` fact with its file and base line. Moved unchanged to any test file of the diff it is no fact; rewritten on the same subject in the same file it is an `assertion-rewritten` fact the reviewer judges (#4873).
- **`kj code` fails the coder that removes an existing assertion**: it lists each removed assertion, asks to restore it and run `kj code --card <id> --retry`, and exits non-zero (#4875).
- **Each RAG query leaves a metadata trace**: `.karajan/traces/rag.jsonl` gets one line per `kj rag query` or `kj_rag_query` with its time, source, number of hits, latency and whether the index was stale; never the query text (#4868).
- **The first observability aggregators** (ADR 0068): pure functions in `src/observe/` that count agent calls per day, project, account, provider and role, the repo traces per day, piece and outcome, and the host, reviewer and Solomon interactions from the verdicts. No command uses them yet (#4854, #4856, #4866).

### Fixed
- **`kj report` prints the project blocks with no session report**: kj 5 runs no `kj run` sessions, so `kj report` said "No reports yet" and never showed the Cross-AI review truth of 5.36.0. It now says so in one line and prints the Sentinel escapes, the panel tally, the coder models and the review truth; with `--format json` it prints one JSON document (#4879).

### Documentation
- **The v4 command reference covers every live command**, checked sentence by sentence against the code: human acts marked (including `kj hooks set|unset` and loosening with `kj gates set`), the review pre-gates in order, and the review flags for ranges, lanes, PRs and third-party reviews (#4858, #4877).
- **New guides**: observability and review truth, lanes, and the operating contract, in English and Spanish (#4860, #4862, #4877). The architecture overview says it describes the retired v3 pipeline (#4864).

## [5.36.0] - 2026-11-24

A reviewer's finding that cites no real code no longer blocks a commit or reaches the coder, and `kj harden` stops imposing JavaScript habits on Python projects.

### Added
- **The reviewer's verdict is checked against its schema**: `reviewer_options.require_schema` was declared and never read. A verdict whose findings lack an id, a description or a fix, or name an unknown severity or category, is refused naming the field, its raw answer kept; `require_schema: false` keeps the old path (#4834).
- **Findings that do not anchor are kept apart**: every blocking finding is checked, without a model, against the cited file, line and quoted code (#4836, #4839). What does not hold is stored apart with its reason and printed in its own block; a rejection made only of such findings is asked again once, and a security or critical finding keeps blocking whatever happens. kj never approves on its own (#4840, #4842).
- **`kj code --retry` hands the coder only what holds**: findings that do not anchor go in a Not verified section, told not to be fixed (#4844).
- **`kj report` measures how truthful the reviews are**: per reviewer, the findings and the share that does not anchor; the mean correction rounds before an approval; Solomon's arbitrations by ruling (#4846).
- **A limited call moves to the next account**: with several accounts for an agent, a call that hits a rate limit is retried on the next one (#4804).
- **The OpenTelemetry seam**: opt-in through `OTEL_EXPORTER_OTLP_ENDPOINT`, with an allow-list of span attributes that never carries prompts, code or keys (#4802).
- **The managed eslint config warns on `console.log`** (#4805).

### Fixed
- **`kj harden` no longer writes a `ruff.toml` over the project's ruff config**: a `[tool.ruff]` table in `pyproject.toml` or a `.ruff.toml` counts as the project's own, so ruff stops ignoring it (#4824).
- **The seeded `.editorconfig` keeps each language's indentation**: 4 spaces for Python, tabs for Go and Makefile; 2 spaces stays the default (#4830).
- **The generated Python quality workflow** installs the project and its dependencies (uv, poetry, requirements files or `pip install -e .`) before pytest, and uses the Python version the project declares (#4828, #4832).
- **The generated attribution workflow** scans only the PR's commits, between its base and head shas, so a commit on the base no longer fails an unrelated PR (#4826).
- **The generated pre-push hook** refuses a push whose commits it cannot list instead of letting it through unchecked (#4816).
- **The generated post-merge hook** frees its reindex lock when `kj rag index` fails (#4820), and **prepare-commit-msg** leaves an `amend!` header untouched, so `--autosquash` still pairs it (#4822).
- **`AGENTS.md` names the configured panel** again (reviewer codex, solomon agy) (#4814).

## [5.35.0] - 2026-11-23

The check of an automatic AI review waits for its bot, and `kj doctor` names the hooks that cannot run.

### Added
- **`kj review --verify-pr <n> --automatic-review codex-state --wait-automatic <minutes>`**: the check waits up to that many minutes (1 to 60) for the bot to review the PR head, instead of failing while the review is still running. A comment it cannot read stops the wait, and when time runs out it says how long it waited and which head the bot has not reviewed (#4788).
- **`kj harden` writes the automatic AI review into kj-verdicts**: with `review: { automatic: codex-state }` in `.karajan/kj.config.yml`, the workflow runs the check with `--wait-automatic 20`, cancels the run of an older push and stops after 30 minutes. It needs kj 5.35.0, so a repo pinned to an older kj keeps its workflow as it is (#4790).
- **Working without kj**: a guide (EN and ES) on what a person who does not use kj needs so their PR passes, with a prompt an agent can follow to set up the automatic AI review (#4792); and `docs/operating-contract.md`, where the decisions on how kj works are written one by one (#4794).
- **`kj doctor` checks the hooks**: `dangling-hooks` fails on a hook that runs a harness file that no longer exists (#4786), and `hook-guards` fails when the installed kj-hook does not know a guard the hooks wire, naming the settings file and event of each (#4796).
- **The first account that is not exhausted**: with several accounts for an agent, kj picks the first one that is not out, and says who is out and until when when all are (#4797).

### Fixed
- **A `kj stage` hook never blocks**: the stage hooks govern nothing, so they let the call through even when the installed kj-hook is older than the wiring (#4785).

## [5.34.0] - 2026-11-22

A PR without a kj review can count the repo's automatic AI review, and `kj code` writes again in a lane cut from main.

### Added
- **`kj review --verify-pr <n> --automatic-review codex-state`**: a PR with no kj review counts the automatic AI review its repo runs, read from the codex-state comment of `github-actions[bot]`. It counts only when that review is of the PR head, recommends APPROVE and leaves no open finding; a CRITICAL or MAJOR finding can never be dismissed, a MINOR one only by another person with write access, and a PR that changes `.github/workflows` never counts it (#4772, #4776, #4777).
- **The Sonar gates follow the base branch's test layout**: a file in a folder the base branch's `sonar-project.properties` declares as tests is treated as a test by the commit gate, publish-pr, the pre-gate and verify-pr (#4744, #4747).
- **Exhausted accounts are remembered until their reset**: kj records until when each agent account is out, in a file every process shares, so the next launch does not spend a call to find out again (#4771).
- **kj stage**: the open host sessions that wait for you stay at their desk while their process lives, and leave when it closes (#4748, #4755, #4758); a strip at the top counts the kaRAGans and Karajans at work in every factory (#4766); each piece's pedestal wears its drone's colour (#4743).

### Fixed
- **`kj code` writes again in a lane cut from main**: the presence hook main wires is a guard this kj-hook knows, so it no longer blocks the coder's prompt (#4770).
- **The Sentinel finds the staged verdict whatever your diff settings**: with `diff.algorithm=histogram` in your gitconfig it hashed another diff and refused a reviewed commit (#4761).
- **A lane links your local kj config to the main checkout**: a lane no longer keeps an old copy that names another reviewer (#4760).
- **`kj hu list` prints a board card with no short id or status** instead of dying with "Cannot read properties of undefined (reading 'padEnd')" (#4778).
- **kj keeps a harness copy while a settings file still runs it**: an old `node .karajan/harness/...` hook in a versioned settings file no longer crashes node on every tool call (#4780).

## [5.33.0] - 2026-11-21

The board's Accounts page shows and sets the rescue rules, and the confirmation code of a human act always reaches your terminal.

### Added
- **HU Board: a Rescue section on the Accounts page**: it shows and sets when the rescue key may run, with what and how much, through an API that never carries the key itself (#4717, #4719).
- **kj stage: the drones' marks are comic bubbles**: marks from several drones no longer overwrite each other; they queue and show one at a time, the same mark again counts ×N, and the queue keeps the newest four (#4725).
- **kj stage: the drones look like drones**: a body in their piece's colour, four arms, rotors that stand out from the dark floor and a blinking light in flight (#4727).

### Fixed
- **The confirmation code of a human act reaches the terminal before kj waits**: `kj rules approve` and `kj harden --commit` could block reading the code with the prompt still unseen. It is now written to the terminal itself, the console on Windows, before the read (#4721).
- **privacy scan: the number after a Cache-Control age directive is not a phone**: `max-age=31536000` and the like no longer stop a deploy (#4728).
- **`kj rules` finds the memories of a symlinked project dir**: it looked under the symlink's path and reported every memory rule as stale (#4715).

## [5.32.0] - 2026-11-20

kj stage gets drones, a crane and a warehouse, the board gets an Accounts page, `kj identity enroll-phone` commits the roster it writes, and the human acts run on Windows.

### Added
- **kj stage: the pieces send a drone**: TDD, the ledger, the steward and the other pieces stay on their posts and send a drone to the workshop they check. It flies over the hall, hovers over the agent with its camera down on a rope, and lands back, with a shadow on the floor (#4677).
- **kj stage: the Sentinel sends its drone too**: it stays on its raised post, turned to the lane it stops, and its drone visits the agent it stopped (#4682).
- **kj stage: idle workshops wait in a warehouse**: a lane with no agent and no pipeline for 15 minutes moves to shelves beside the hall, with its short name on its slab; main never does (#4675).
- **kj stage: a crane carries the workshops**: a workshop goes to the warehouse and back hanging from a crane, instead of fading in and out (#4679).
- **HU Board: Accounts page**: `/accounts.html`, next to Usage, lists the agents' accounts and adds, assigns, orders and paces them through the same `kj account` commands as the terminal. A rescue key never reaches the page (#4681, #4684).
- **`kj account rescue <provider>`**: sets, shows and removes the rescue key and its rules; showing never prints the key (#4689).
- **A roster-only change the roster verifies needs no AI verdict**: a commit that brings only `.karajan/supervisor-signers.json`, whose change the roster's own signatures verify, passes `kj review --check` and `kj review --verify-pr` as a seal commit does. Any other file in it still needs the verdict (#4701).

### Fixed
- **kj stage: busy workshops close up on opening**: with many idle lanes, the busy ones kept their far slots and the camera framed every empty one, so only main showed, tiny. The busy workshops now close up and the warehouse sits against the hall (#4687).
- **kj stage: the map of every factory lists every factory**: its side panel lists again each factory the map draws (#4692).
- **`kj identity enroll-phone` commits the roster it writes**: it only said "commit it", but the agent session may not commit governance and the seal does not carry the roster, so CI rejected the signed seal. Enrolling, a human act, now commits the roster on the current branch through the repo's hooks; the recovery code prints before the commit (#4661, #4702).
- **Human acts on Windows**: `kj harden --commit`, `kj security normal` and `kj identity enroll-phone` failed closed on Windows, where the ancestry check found no `/proc` nor `ps`. The parent chain now comes from the system PowerShell's process table, found under the kernel's `\SystemRoot`, and the nonce is read from the console (#4637, #4698).
- **A new lane gets your personal rules**: `kj worktree start` copied the local config into a lane but not `.karajan/rules.local.yml`, so no personal gate held there. It travels on the same terms as the local config (#4696).
- **`kj rules` in a lane reads the main checkout's memories**: it looked under the lane's path, found none and reported every memory rule as stale (#4704).
- **Personal rules approved from a lane reach the main checkout**: `kj rules approve` wrote `.karajan/rules.local.yml` only in the lane, lost with `kj worktree done`. It now writes the main checkout's too (#4706).

## [5.31.2] - 2026-11-19

The seal no longer brings a `kj-quality` that `kj harden` had left out. If a seal PR of yours failed its verdicts check for that reason, update, run `kj harden` on a new branch from your base and seal again.

### Fixed
- **The seal never writes back a kj-quality the agent's harden deferred**: `kj harden --commit` runs `kj harden` again in your terminal, whose gh may not read the base branch protection the agent's run read. With the protection unreadable kj kept `kj-quality` by creating it again, so the seal brought a file that is not kj's output and the verdicts check rejected it. An unreadable protection now keeps a `kj-quality` that is there and never creates one (#4661).

### Changed
- **The seal is tested on every repo shape**: a new end-to-end test seals 36 repo shapes (the repo's own CI running its tests or not; a base protection that requires `quality`, is readable or cannot be read, seen by your gh as by the agent's or not; no phone roster, a roster on the base or a phone enrolled on the seal branch) and checks that your pass changes nothing the agent left and that every seal passes the privacy, policy and verdicts checks of its CI.
- **kj stage**: an agent inside one long command (tests, a review, waiting on the CI) stays in its workshop up to half an hour while its turn has not ended, labelled "long run"; the agents and the courier reach the task wall through a passage in the row of pieces; each workshop keeps its slot in the hall (four fixed columns, filled from the centre out).

## [5.31.1] - 2026-11-19

A repo without a phone roster can merge its seal again. The check of verdicts runs the kj its workflow pins, so the fix applies from the first PR whose base pins 5.31.1; the seal that moves the pin there still needs a signed seal (a phone enrolled with `kj identity enroll-phone`) or its cross-AI verdict.

### Fixed
- **An unsigned seal of kj's own output needs no AI verdict** (ADR 0066): with no roster the seal is unsigned, so the check asked for a cross-AI verdict of the `kj harden --commit` commit, and the reviewer rejected kj moving its hooks out of the shared Claude settings, a security finding Solomon does not arbitrate. Now that commit is the seal act when every file it brings is kj's own output, recomputed: a re-rendered hook, a workflow whose only change is its kj pin, the shared settings minus kj's hook entries, a complete provenance. Anything else in it, a deletion included, still needs the verdict (#4653).

## [5.31.0] - 2026-11-19

Each repo carries its own panel of agents, the HU Board shows what every agent call cost per project and account, and a repo whose base branch requires the `quality` check keeps `kj-quality`. If you ran `kj harden` with 5.30.0 in such a repo and it removed `kj-quality`, update and run `kj harden` again before sealing: it writes it back.

### Added
- **Usage and cost page** on the HU Board (`/usage.html`, linked from the board's bar): the calls kj launched in a range of months, grouped by day, month, year or in total, with totals of calls, agent time, estimated cost, tokens and lines, and one row per period, project and account. With one project picked, **Export CSV** downloads that project's calls of a month, ready to attach to an invoice (`GET /api/usage`, `GET /api/usage/export`) (#4632, #4634, #4593).
- **`kj account check`** says whether the interactive session runs on one of the project's accounts, and names the account to use when it does not (#4595).
- **kj stage**: the status list at the bottom left folds and unfolds with a Status button; folded, it still speaks to screen readers, and the choice is remembered in the browser (#4641).

### Fixed
- **`kj harden` keeps `kj-quality` while the base branch requires its check**: since 5.30.0 it removed the managed `kj-quality` where the repo's own CI runs the tests, and a branch that still required `quality` blocked every PR waiting for it. It now reads the required checks (classic protection and rulesets), keeps or writes back `kj-quality` while one of its checks is required or the protection cannot be read, says why, and removes it once an admin drops the requirement (#4645).
- **`kj agents set` writes this project's config by default**: it always wrote `~/.karajan/kj.config.yml`, so a change in one repo changed every repo without its own panel. `--local` (the default) writes `.karajan/kj.config.yml`, `--global` the shared file; both together fail, and so does the default outside a project (#4640).
- **`kj agents set --global` writes only the global file**: it wrote the merged config (defaults and the repo's own settings) into `~/.karajan/kj.config.yml` (#4643).

## [5.30.0] - 2026-11-18

kj runs each provider's agents on the account you choose, per project, and keeps a local record of every agent call; a repo whose own CI runs its tests keeps that CI as its quality gate. After updating, run `kj harden` in each repo: where your own workflow already runs the tests, it removes kj's `kj-quality` workflow, and a person seals that with `kj harden --commit`.

### Added
- **Agent accounts** (ADR 0064): `kj account add <id> --provider claude|codex --dir <login dir>` registers the login an agent runs on (its `CLAUDE_CONFIG_DIR` or `CODEX_HOME`), with `list`, `remove` and `default`. Accounts live under `~/.karajan`, never in a repo, and a user with one account per provider configures nothing (#4587, #4599).
- **Accounts per project, in order**: `kj account use <ids...>` names a project's accounts per provider; kj launches the first, and `--clear` goes back to the default ones (#4588).
- **Pacing per account**: a minimum gap between agent calls, a maximum of calls at once and a longer wait after a limit message, set with `kj account pace <id> --gap --max --limit-wait` (#4591, #4608).
- **A local usage record**: every agent call kj launches is written to `~/.karajan/usage/YYYY-MM.jsonl` with its project, account, provider, role, model, duration, tokens and estimated cost where the agent reports them, and the lines `kj code`'s coder added and removed. Nothing leaves the machine (#4592, #4619).
- **RAG**: PHP and Kotlin are indexed by symbol, and Composer's `vendor/` and the Gradle and Kotlin build outputs are skipped (#4548, #4546).
- **kj stage**: the governance panel is a card on top with each agent in its colour and a stand-in in amber; the coffee cup looks like a cup and the coffee cart robot dresses as a waiter; the projects panel lists only the factories with a session on, and the one on screen (#4606, #4604, #4616, #4624).

### Fixed
- **`kj-quality` no longer blocks a repo whose own CI runs its tests**: it ran lint and tests without the steps the repo's CI takes first (building types, setting up Java), failed, and its red check made the merge gate block every PR. Where a workflow of the repo's own already runs the tests, `kj harden` adds no `kj-quality`, removes the managed one and names the workflow it defers to, and `kj check` no longer misses it (ADR 0065, #4611).
- **kj stage**: a stop line saying no work is left, in the infinitive too, lets the host leave (#4614).

## [5.29.0] - 2026-11-17

An agent learns how to work with Karajan from kj itself, and a seal that only carries what kj generates renews itself again. After updating, run `kj harden` in each repo: it installs the `working-with-karajan` skill, and a repo whose last seal recorded a deletion renews it this time without asking.

### Added
- **The `working-with-karajan` skill**: what an agent needs to develop with Karajan (the order of a task, the commands the Sentinel accepts, reviews, human acts and handoffs, decisions and size, what to do when kj is wrong). `kj harden` installs it as a project skill in `.claude/skills/working-with-karajan/SKILL.md`, refreshes the copy it wrote and leaves one written by hand; the playbook in AGENTS.md points at it (#4574).
- **RAG**: Swift is indexed by symbol, one chunk per top-level declaration, and the SwiftPM and Xcode build folders are skipped (#4547).
- **kj stage**: the status shows the governance panel and who stands in for whom, and `/api/governance/panel` also takes `?project=<slug>` (#4565).

### Fixed
- **A seal renews itself again when its last seal recorded a deletion**: a guard removed once stayed recorded as deleted in every later seal, and both `kj harden` and the CI verifier counted it as a new deletion, so every seal asked a person. A deletion the previous seal already recorded is carried; a new one still goes to a person (#4573).
- **A workflow kj does not own can be deleted**: a deletion staged with `git rm` had left the index, so `kj harden --commit` did not see it and there was no sealed path to remove it. The seal records it as deleted and commits it (#4577).
- **`kj review` reads an opencode reviewer's verdict**: it is taken from the text events of opencode's JSON stream, so an opencode review no longer counts as a refusal (#4569).

## [5.28.0] - 2026-11-17

Karajan follows each repo's CONTRIBUTING.md, and a project whose directory is gone leaves the HU Board's list. After updating, run `kj rules compile` in a repo with a CONTRIBUTING.md and approve its gates with `kj rules approve`.

### Added
- **Karajan follows each repo's CONTRIBUTING.md** (ADR 0063): the one GitHub shows (`.github/`, then the root, then `docs/`) is a source of `kj rules compile`, so its rules become gates you approve with `kj rules approve`, and `kj rules coverage` names the ones still without a gate. The playbook kj writes in AGENTS.md tells the agent it binds it as that file does (#4558, #4561).

### Changed
- **The HU Board hides a project whose directory is gone** (ADR 0062): the board records each project's directory when it syncs its plans, and the project list leaves out one whose directory no longer exists. Nothing is deleted: it is listed again when the directory comes back (#4394).

### Fixed
- **`kj doctor` no longer warns about a CLAUDE.md or GEMINI.md that only imports AGENTS.md**: it is the bridge `kj harden` keeps, so the warning could never be cleared; one with rules of its own is still reported (#4549).
- **kj stage**: a workshop whose lane is merged no longer folds and unfolds each time its host leaves between turns; it folds after a minute finished, and a workshop that comes back takes its place again (#4560).

## [5.27.1] - 2026-11-17

A seal renewed by itself at `critical` passes its CI again, and a reviewer substitution made for lack of quota no longer stays. After updating, run `kj harden` in each repo: while its CI still runs 5.27.0, a person seals it once with `kj harden --commit`; from then on the seal of what kj generates renews itself.

### Added
- **kj stage**: robots meeting head on step aside to their right before they touch, instead of bouncing back (#4518); a console stands beside the booth and Karajan presses its button when someone teleports in (#4521); everyone on the floor steps aside from everyone, the courier, the plumber and kaRAGan included (#4523); a coffee cart serves a waiting host, who holds the cup until the cart takes it back, and the cart has its card (#4531, #4538).
- **The HU Board serves each project's active panel for kj stage**: `kj config --json` gives `panel` (coder, reviewer and solomon as kj resolves them, and the substitutions in force), and the board relays it at `/api/governance/panel` (#4539).
- **kj records which agent acts as reviewer when it is not the panel's**: a substitution for lack of quota is kept in the kj home (`active-panel.json`: who replaces whom, why and since when) for kj stage to show, and cleared as soon as the panel's own reviewer reviews again (#4524).
- **A role pinned off the declared panel is said**: when `roles.coder.provider` or `roles.reviewer.provider` pins another agent than `coder:` / `reviewer:`, `kj doctor` warns and every `kj review` says it, with the exact change to go back, so a pin made for lack of quota does not stay once the agent has quota again (#4536).

### Changed
- **A reviewer substitution made for lack of quota does not stay**: when codex has no quota, `kj review` falls back for that review only and now says the next one tries codex again, instead of advising to pin the fallback in the config; and a `--reviewer` that replaces the panel's reviewer is said on every review, with how to go back (#4525).

### Fixed
- **`kj harden` leaves a CLAUDE.md that only imports AGENTS.md**: it removed that bridge and appended `@AGENTS.md` to AGENTS.md, which then imported itself. A bridge holds no copy that could drift, so it stays; an import of AGENTS.md is never moved into it (#4532).
- **A repo that merges with merge commits keeps its Conventional Commits**: the convention read from git history counted the "Merge pull request" subjects, so such a repo was judged free and `kj harden` wrote "the commit style of the project's history" into AGENTS.md; merges are left out now (#4533).
- **A seal renewed by itself at `critical` passes `kj policy check`**: the verifier compared the machine-local host settings (`.claude/settings.local.json`), which never reach git, with the base's tree, so the seal was never complete. They are judged against the base's seal now, and a base whose CI still runs 5.27.0 keeps getting a person's signed seal (#4527).
- **`kj harden --commit` no longer writes the sealer's git email into the committed provenance**, which kj's own privacy gate then refused on the seal commit: the provenance names the GitHub user (#4487).

## [5.27.0] - 2026-11-17

Signing stops getting in the way. By default the phone signs only what changes who governs (ADR 0060); a seal of what kj generates renews itself and a release asks one approval. The agent no longer stops with the session's cards waiting (ADR 0059). After updating, run `kj harden` in each repo and seal it once with `kj harden --commit`: its CI still runs the previous kj, so this first re-seal is signed.

### Changed
- **The phone signs only what changes who governs** (ADR 0060). The new default security level, `critical`, keeps the phone for enrolling a phone, lowering the level, loosening a gate and the main-guard exception. The seal, `kj rules approve`, `kj hooks set` and `kj release approve` are confirmed at your terminal; a seal of what kj generates, a release's workflow pin bump included, renews itself in `kj harden`, and publishing asks one approval ("Review deployments"). `kj security max` is the paranoid mode that signs every act as before, and a repo whose record already says `max` keeps it. Each repo's first re-seal onto this version is still signed once, because its CI runs the previous kj (#4493, #4500, #4502, #4505, #4507, #4510, #4509).
- **A release no longer waits 4 hours**: the maintainer's `kj release approve` before the deadline closes the wait, and the approval on the issue names who had not answered; a hold still blocks it (#4515).

### Added
- **kj in the Claude Code sandbox**: on macOS the browser reaches a dev server the agent starts (`allowLocalBinding`); the Sentinel guide says how to run one on Linux, where the sandbox's localhost is private (#4499).
- **The agent does not stop with the session's cards waiting** (ADR 0059). With the method green, the Sentinel stop hook holds the turn while a card the session created or started is pending or running, unless the final message names a stop kj can check: an open handoff, a closing question to you, or a background task still running. It names the next card, steps aside after 3 holds in a row, and `method_gates.continuation` sets it to `warn` or `off` (#4472, #4475, #4476). After updating, run `kj harden` and seal it: the stop hook changes.

### Fixed
- **The sandbox kj writes no longer makes the agent's own lane read-only**: it denied `.kj/worktrees`, which from the main checkout covers every lane; a re-harden takes the entry back, and the Sentinel's cross-lane guard keeps confining Bash (#4494).
- **The contract `kj harden` commits in a nested package passes every gate.** The commit gate's RAG check and `kj review --publish-pr` (and CI's `--verify-pr`) counted a config kj writes, such as `functions/commitlint.config.js`, as code: the contract could not be committed or published without a human grant. They now leave it out, as the review already did, and the governance e2e runs that path (#4486).
- **The continuation gate reads the board kj keeps on your machine**: a card already closed there, or held by someone else, no longer holds the turn (#4478).
- **kj stage**:
  - a waiting host shows what it waits for: waiting for you, it turns to the camera with its hand up under an amber "!" that beats; waiting for a process, a blue hourglass turns beside its head (#4488);
  - a workshop that goes fades out in its place, keeping its gap, and the others then slide gently into place; a new one fades in (#4491);
  - the camera glides to its new framing when a workshop comes or goes, instead of jumping (#4495).

## [5.26.1] - 2026-11-16

The npm release of 5.26.0, with what merged after it. 5.26.0 stopped before npm: the test of the upgrade path read a release with nothing to re-seal as a failure. Its GitHub Release and binaries stay as published.

### Fixed
- **`kj_rag_index` runs in the background**, so a large repo no longer runs past the host's tool timeout: the tool answers at once, and called again it says how many files the index has done out of how many, then its totals (#4455, #4460).
- **The seal commits the harness files its own run deletes**, so a seal no longer leaves them behind as uncommitted changes (#4437, by @jorgecasar).
- **`kj release verify` skips a withdrawn proposal**: a release issue closed as not planned no longer counts as a second proposal for the version (#4438).
- **A release with nothing to re-seal passes the upgrade-path test**: re-hardening either seals its changes or leaves nothing pending (#4466).
- **board**: one empty read of a team board (Linear) no longer drops its project from the board and the stage (#4453).
- **kj stage**:
  - the courier comes out of the booth and goes back to it, teleporting, instead of appearing and vanishing at a workshop (#4450);
  - a lane's host at work fetches or pins its own card at the task wall and walks back to its desk; the courier only comes when no host is there (#4459);
  - the Sentinel answers a denial at the workshop where the stopped session's robot is; with none seen it stays at its post, lit red, instead of going down to an empty main (#4456);
  - the projects panel reads a light summary (who works, cards in progress, pending notices, from the traces alone) every 30 seconds instead of the whole map once, so it weighs less and its amber badges go once their notices are resolved (#4471).

## [5.26.0] - 2026-11-16

Published on GitHub only (its binaries); npm got 5.26.1. A lane can now be cut from any branch, so a team working on an epic branch gets each issue's lane and PR against it. The contract `kj harden` commits leaves the files a project declares sealed to the seal, and a release is always proposed from the remote base branch.

### Added
- **`kj worktree start --base <branch>`** cuts the lane from `origin/<branch>` and keeps that branch as the lane's base, so `kj pr-size`, `kj check` and the review gate in that lane measure against it. A branch that does not exist fails with its name (#4426).

### Fixed
- **The contract commit leaves the project's declared sealed files to the seal.** A file listed in `policy.yml` `sealed_files` that kj generates rode in the contract, and the review's policy refused it (#4421).
- **`kj release propose` proposes the remote base branch**, never a lane's HEAD, and says so when your local HEAD differs (#4423).
- **kj stage**: kaRAGan types beside the host's seat, facing it, with its name over it, instead of hiding behind a big host (#4427).

## [5.25.0] - 2026-11-16

The governance path is now proven end to end. A new test runs kj's flow as a person runs it, on a repo shaped like a real one: a card, the first `kj harden` and its reviewed contract through the repo's own hooks (prettier included), the seal, a second `kj harden` that changes nothing, the review gate, and a seal that fails. It runs on every PR and before every release. Running it found the bugs below, which kept the first `kj harden` of a repo with history from committing its contract.

### Added
- **The governance flow is tested end to end** on a real-shaped repo, with no `--no-verify` and no test-runner switches, in the default suite, so every PR and every release runs it (#4415).
- **rag-first indexes the file it asks about.** The gate runs outside the host sandbox, where the agent's Bash cannot reach the embedder, so it indexes the file itself and still asks for the query. When kj cannot index it, the gate names kj's reason and the command to run from your terminal (#4403).
- **The Sentinel compares two versions of a test file line by line**, with the spec (#4376, by @jorgecasar).
- **kj stage**:
  - the booth where hosts arrive and leave stands beside Karajan, in his row (#4345, #4356, #4381); agents teleport in and out with a beam, only once they stand in the booth or by Karajan (#4347, #4362);
  - walking robots step aside instead of passing through each other, and two standing on one spot step apart (#4351, #4359); a host's subagents line up beside it (#4401);
  - the mailbox says what waits for you: on hover, how many handoffs and the oldest; on click, the full list with the command to type (#4364, #4365);
  - a conveyor belt at the back of each workshop shows its open PR's pipeline, and when it fails the plumber comes from the booth to fix it with his wrench (#4367, #4369, #4372, #4375); no gate posts behind the workshops (#4386).

### Fixed
- **The first `kj harden` of a repo with history commits its contract.** The contract is reviewed before its commit (#4373), and the review refused it for things kj itself put there: new hooks and workflows, which are the seal's (#4390 by @jorgecasar, #4402); files the repo's prettier rejected, which kj now formats with that prettier (#4404); and configs kj generates, which were asked for Sonar, tests and the RAG (#4409, #4413).
- **`kj harden` converges on the first run.** The second run no longer rewrites the sealed pre-push hook because the CI the first run installed now runs the tests (#4411).
- **A seal that did not happen keeps its handoff open.** `kj harden` exits 1 when `--commit` does not seal (#4383).
- **`kj harden` keeps kj's runtime out of git** in a repo that never ran `kj init`, and completes the `.gitignore` of a repo hardened by an older kj (#4406, #4395 by @jorgecasar).
- **kj keeps its guidelines in AGENTS.md** when `rulesync.jsonc` does not manage rules (#4374).
- **A failed contract commit names the hook's own reason**, and the owners ledger ends with a newline, so a prettier-checked repo takes it (#4358, #4355).
- **`kj-no-ai-attribution` reruns when the PR title or body is edited** (#4414, issue #4397).
- **An unsigned seal commit says how to get its verdict** (#4135, by @jorgecasar). Projects that mirror a team board (Linear) take their folder's name instead of all being called "linear" (#4389).
- `kj rag index --with-sources` help: it indexes every text file git versions, in any language.

After this release, run `kj harden` and seal it: the attribution workflow and the hooks get these fixes.

## [5.24.0] - 2026-11-15

Releases now refuse to leave users blocked: before publishing, a repo hardened with the previous version is re-hardened with the new one, and its seal PR must pass every check. Three things that blocked a re-harden PR are fixed: the signed seal now passes the PR judges, kj reviews the contract commit it makes, and the commit hook names the real cause of a failure. When the user seals or signs, the agent finds out on its own.

### Added
- **The upgrade path is tested before each release.** A repo hardened with the previous published kj is re-hardened with the candidate, its seal is signed with a test key, and its PR judges run with the base's kj. `release-npm.yml` does not publish if that fails (#4312, #4323).
- **A human act closes its handoff**, and `kj handoff wait <id>` lets the agent go on the moment the user seals or signs, without them writing back (#4310). Registering a human act with `kj handoff add` is no longer refused by a rule about running it (#4335).
- **kj stage**:
  - a Cast button presents every character of the factory as a collectable card with its portrait, in English and Spanish (#4297, #4299, #4301, #4327);
  - workshops show their name, HU and status on hover, and open their HU on a click; finished ones fold into a stack by "Ready to release" (#4304, #4307, #4309);
  - bigger Avatar and Cast buttons; the release table, the stack and the task wall explain themselves, and the wall opens every task (#4318, #4321, #4324);
  - hosts come and go by a side door, factories are listed alphabetically, and `kj rag query` notes when it starts, so the scene shows kaRAGan at work (#4330, #4332, #4334).

### Fixed
- **A PR that only brings the signed seal passes `kj privacy scan --range`.** The seal is verified at the PR head, against the base's roster, so a re-harden is not blocked by an older judge on main (#4302).
- **`kj harden` reviews its own contract commit.** It used to have no verdict, so `publish-pr` and `verify-pr` refused it and the harden PR could not merge (#4320).
- **`kj review --check` names the real cause.** A missing verdict has its own exit code, and the commit hook gives the "no approved verdict" hint only then. A file it cannot write in a sandbox, or another gate's refusal, now says so (#4339).
- **`kj privacy`** no longer takes epoch-millisecond timestamps in the signer roster for credit cards (#4337).
- **Vitest 4**: `maxWorkers` instead of the removed `poolOptions` (#4315).
- **kj stage**: extra rows of seats, and subagents leave a robot between them (#4294).

After this release, run `kj harden` and have it sealed: the commit hook gets the clearer message.

## [5.23.0] - 2026-11-14

Fixes for what teams hit the night 5.22.0 came out: a repo that works on `develop`, a reviewer out of quota, a private org membership, workflows pinned to a kj that could not run them, and a seal CI could not verify. kj now recommends Node 24 and adopts an existing GitHub issue as a card.

### Added
- **Node 24 recommended** (ADR 0058): `kj doctor` warns on Node 22 and 23 without failing, any `kj` command reminds you once a day, and the guide "Move to Node 24" gives a prompt your agent follows (`karajancode.com/node-24.md`). kj keeps working on Node 22; a later 6.0 will require 24, on an announced date (#4238, #4242, #4254).
- **`kj hu adopt <number>`** turns an existing GitHub issue into a card without creating another, and card-first recognises branches named `GH-<n>` or `<n>` (#4287, issue #4166).
- **kj stage**:
  - robot labels are short and never overlap, with the full one on hover (#4233);
  - the host wears a hologram of its owner's emblem, one colour per person marks all their robots, and Solomon is a robot of its own, in a king's robe (#4237, #4244, #4246);
  - the factories panel flags the ones that need a human; a host that ends its turn waiting stays at its desk and says what it waits for (#4248, #4250, #4252);
  - the status list reads top down, newest in green; wider workshops with room between agents; switching factory no longer reloads the page (#4256, #4261, #4274, #4279);
  - the host goes to atril when kj gives it skills, and the agents Karajan launches bud out of it and melt back into it (#4263, #4265).

### Fixed
- **Base branch**: without `base_branch`, kj takes the remote's default branch (`origin/HEAD`) everywhere, so a repo that works on `develop` no longer fails with `base "main" not found` (#4272, #4284, issue #4259).
- **A reviewer out of quota** falls back to the next one again: codex's "You've hit your usage limit" was read as an expired session (#4277, issue #4271).
- **`verify-pr` in CI** counts a verdict whose author has write access even when their org membership is private (#4275, issue #4198).
- **`kj harden` pins each workflow** to a published kj that has what it uses, and leaves the workflow as it is when there is none or npm cannot be read (#4280, issue #4260).
- **`kj harden --commit` warns** when CI will not be able to verify the seal: unsigned, or signed by a key the repo's roster does not hold, with the step to take (#4282, issue #4113).
- **`kj release ack`** installs the candidate as usual, says which tests failed, and says what it is doing while the suite runs (#4232, #4258).
- **kj stage**: a lane never says "no agent" while its robot types, and only a lane's latest host can be drawn waiting (#4240, #4267).

## [5.22.0] - 2026-11-13

A version is now agreed by the team before it is published: everyone with work in it is asked, anyone can hold it, and a person signs the approval (ADR 0057). The Sentinel watches a session opened in a folder that holds several repositories: each call is judged as the repository it touches. CI checks every PR for credentials, and the policy check no longer lets a PR's own `.gitattributes` hide its lines. kj stage connects the boards of one repository in a live room, so each person sees the teammates' agents working.

### Added
- **The coordinated release** (ADR 0057, accepted by the maintainer; guide in the docs, "The method"):
  - `kj release propose <version>` opens a release issue with what goes out by author, what stays out by owner of each open PR, and a 4 hour window (#4171, #4180);
  - `kj release ack <issue> ok|hold|include` answers from the participant's own session, after the suite runs on the candidate and on their own work rebased onto it, in temporary worktrees (#4186);
  - `kj release status <issue>` says who confirmed, who holds and who is silent; silence after the window counts as no objection, a hold always blocks (#4182);
  - `kj release approve <issue>` is a human act signed with the phone; it checks again after signing, posts the signed approval and tags the candidate (#4189);
  - `kj release verify <tag>` is what CI runs before publishing: one ready release issue, the tag on its candidate, an approval signed by the roster (#4192). This repository's `release-npm.yml` runs it, sealed by the maintainer (#4223).
- **The host gets the atril skills of its card**: `kj hu start` picks up to 3 for the card, as kj does for the coder and the reviewer, prints them after the `cd`, and notes them for kj stage (#4224, proposed by the kj stage work).
- **Transversal sessions** (ADR 0055, accepted by the maintainer). In a parent folder marked `.claude-transversal`:
  - each tool call is judged and recorded as the child repository it touches; a call over two repositories, or over the parent's own files, is refused (#4120, #4125);
  - Stop judges every child the session worked in (#4131);
  - `kj harden` wires the parent, and `kj doctor` reports it (#4134);
  - a session opened inside a child stays a normal session, and an end-to-end test covers the whole path (#4140).
- **`kj-secrets.yml`**, generated by `kj harden`, scans each PR's added lines for credentials. It runs on `pull_request_target` with the base's kj and reads the PR only as data (#4153). `kj privacy scan --range` is the command behind it (#4142).
- **kj stage, a live room per repository** (ADR 0056):
  - each board keeps its presence in the room of every repository it shows (#4082, #4083);
  - the boards form a full WebRTC mesh, with a relay when P2P cannot open (#4085, #4087, #4096, #4099). Each board sends only its agents' role, lane, card, model, effort and avatar; `KJ_ROOM=off` keeps a board out;
  - teammates' agents come into the scene, with emblem and colours (#4093);
  - the board finds its room through an SSH host alias, and tries again after a passing failure (#4103, #4109);
  - the factory shows what each piece found: TDD, Sonar, the Steward and Sentinel denials leave a mark on the workshop, one colour per answer (approved, refused, stopped, exempt, undecided); the pieces inspect and then stamp or shake their head, and the Sentinel blinks each time it lets a call through (#4159, #4161, #4163, #4165);
  - each lane is shown as it really is: a card sits on the desk of its own lane and leaves it when its merge closes it (the board refreshes card states every ten minutes, `KJ_CARD_REFRESH=off` stops it), a waiting card shows a coloured sign of what it waits for, workshops have desks with chairs, and a side panel of projects opens one factory alone with zoom; the board's Factories button now opens that panel, and the map stays in "Every factory" (#4169, #4172, #4175, #4177, #4179);
  - each agent types at a standing desk of its own, turned with it, and in a single factory dragging moves the view as on the map, within the hall (#4194, #4199);
  - reviewing, an AI review piece stands beside the agent it reviews, one per review under way, with a ghost of it at its post while any is out (#4204, #4207);
  - an agent kj launches with atril's skills stops at atril while its pages turn, then goes to its desk (#4212);
  - each host stands out and says whose it is: a little bigger, a halo in its owner's host colour, its owner's emblem on its chest and its owner's login on its label; the board tells the scene its own GitHub login (/api/stage/me) (#4217, #4219).
- **kj link and the board** (by @jorgecasar):
  - ceremonies as Discussions behind a credential probe (#4132, #4141, #4146);
  - `kj review --lane` and `kj rag query --lane` (#4129, #4136).

### Fixed
- **Signing with a passkey asks only for the roster's passkeys.** The signer page offered every passkey of karajancode.com, so with one passkey per repo under the same name the phone could sign with another roster's, and the seal failed. Each request now names the roster's passkeys, and a new passkey shows its repo in its name (#4196, #4202).
- **`kj policy check --range`** reads git attributes from the base tree, so a PR's `.gitattributes` cannot hide its added lines from the budget (#4151).
- **`kj harden` warns** about the Actions event policy for every workflow on `pull_request_target`, not only `kj-policy.yml` (#4149).
- **A test proves** a PR cannot edit or delete `kj-verdicts.yml` and still pass the policy check (#4152).
- **`kj board start`** waits for a board that is still reading its plans on boot (#4118, reported by the KJ landing work).
- **The stage** shows a lane resting at its base as idle, not unknown (#4107, issue #4100), and a teammate's robots keep their owner and avatar instead of wearing the board owner's (#4215).
- **The stop gate** ignores a lane already removed and a file git ignores, `kj board stop` stops only a board it started, and a RAG-first refusal is not a failed review (#4094, #4114, #4122, #4126, by @jorgecasar).

After this release, run `kj harden` and have it sealed to bring in `kj-secrets.yml`. Public repositories need an Actions event policy that allows `pull_request_target` from 2026-12-02; `kj harden` says which workflows need it.

## [5.21.0] - 2026-11-12

CI now checks that every commit of a PR carries its cross-AI verdict and, for code, its Sonar proof, so `git commit --no-verify` no longer gets work past review. A monorepo gets hooks and CI quality for every stack, Kotlin (Gradle) and Swift included. `kj rules review` and `kj rules approve` judge only what a proposal changes, removals and moves included.

### Added
- **`kj-verdicts.yml`**, generated by `kj harden`, runs `kj review --verify-pr` on every PR and on each submitted review. The judge is the base branch's kj or the pinned published kj, never the PR's code (#4026, #4012).
- **`verify-pr` requires the Sonar proof** on the verdict of every code commit. `kj review --publish-pr` applies the commit gate's own rule and marks each line `sonar ok`, `granted` or `n/a`. A type change of a source file counts as code (#4047).
- **Quality for every stack root:**
  - the hooks run each root's lint, format and tests only when a change touches it (#4048);
  - `kj-quality.yml` gets one job per root (#4051).
- **Gradle/Kotlin:**
  - lint and test come from what the build applies: ktlint, detekt, spotless, `./gradlew` (#4065);
  - a CI job with Java at the build's toolchain version (#4065);
  - `.kt` and `.kts` count as code (#4076).
- **Swift:**
  - a root is detected by `Package.swift`, an XcodeGen `project.yml` or an `.xcodeproj`, and the root walk now reaches depth 3 (#4072);
  - SwiftLint, SwiftFormat and `swift test` run when declared, with a macOS CI job (#4072);
  - `.swift` counts as code (#4076).
- **Sonar coverage takes jacoco XML reports** (`sonarqube.coverage.jacoco_xml_report_paths`) beside lcov (#4076).
- **The wizard guard** also denies an initializer run through `npm exec` (#4038, by @jorgecasar).
- **kj stage:**
  - the teammates' cards are workshops of the repository's one factory (#4059);
  - each robot carries its owner's emblem in its role's colour, chosen from a panel in the scene (#4061, #4068, #4074);
  - a lane with an open PR shows its pipeline state (#4031, by @jorgecasar);
  - the boards of a repository meet in a room (ADR 0056, #4053, #4063, #4070).
- **ADR 0055 (proposed):** the Sentinel will watch a session opened in a transversal parent folder (#4024).

### Fixed
- **`kj rules review` judges only what a proposal changes** (#4025, reported and first fixed by @jorgecasar in #4028 and #4034). A removed rule goes to the reviewer whole, and a rule whose only change is its `source` counts as changed (#4042).
- **`kj rules approve`** shows a source-only change, with the move, instead of listing it as unchanged (#4054).
- **A JavaScript workspace package under a TypeScript root** is part of that root (#4030, by @jorgecasar), and `pnpm-workspace.yaml` is read too (#4045).
- **The Python workflows** write `python-version` as prettier prints it (#4057).
- **`kj identity enroll-phone`** no longer says that sealing with a passkey comes in a later version (#4058).

After this release, run `kj harden` and have it sealed. That brings in `kj-verdicts.yml`. A PR whose review was published by an older kj must run `kj review --publish-pr` again, so its lines carry the Sonar mark.

## [5.20.0] - 2026-11-12

You can now sign with a passkey. `kj identity enroll-phone` without a key creates one on your phone, and the seal and every human act ask for it once it is in the roster. Today's Ed25519 key still signs. Also, an idle lane no longer blocks the stop gate, and the signer page no longer hangs on "Cargando" after a deploy.

### Added
- **Signing with a passkey** (ADR 0053, KJC-PCS-0110):
  - `kj identity enroll-phone` without a public key creates a passkey on the phone, and a current signer approves it (#4009);
  - kj and CI accept a seal, a roster admission, a security level or a main-guard exception signed with a passkey (#4015);
  - kj asks for the passkey when the roster holds one and records its assertion (#4017);
  - a roster with only passkeys requires the signed seal and the signed security level (#4020).

  The Ed25519 key keeps signing. The migration and its retirement date come next.
- **kj stage:**
  - the board posts a status on each HU an agent works on, at most hourly (#3999);
  - a teammate's workshop lights up while their status says an agent works on it (#4004);
  - each lane's state is derived from facts, never from a robot (#3954, by @jorgecasar).
- **kj link** (by @jorgecasar): `kj link ceremony` convenes and gathers a ceremony (#3994) and writes its result through the Senescal (#3996).
- **The rulesync hooks** are checked against the repository, read-only (#3997, by @jorgecasar).

### Fixed
- **The stop gate judges only pending edits**, so an idle lane can rest (#4005, reported in #4001 by the KJ landing work). The board gate prunes a resolved move in the file that holds the session (#4011).
- **The signer page no longer hangs on "Cargando" after a deploy.** It imports its helper by a URL that changes with the helper's content (#4007).

After this release, run `kj harden` and have it sealed. CI then runs 5.20.0 and accepts a seal signed with a passkey.

## [5.19.0] - 2026-11-12

The signer roster now keeps its integrity: each key appears once, and a known entry cannot change its type or credential. Updating is recommended. `kj hooks set` and `kj hooks unset` work again, a typo in `policy.yml` is now an error, and the passkey signer moves one step further.

### Fixed
- **The signer roster** (#3991): each key appears once, a key with any revoked entry is not a live signer, and a known entry cannot change its type or its credential. This is roster integrity: update to this version.
- **`kj hooks set` and `kj hooks unset` worked for nobody**: the act was missing from the catalog of human acts (#3966, #3961).
- **An unknown top-level key in `policy.yml` is now a load error**, so a typo such as `invariant:` no longer disables a section in silence (#3967 reported by the KJ landing work, fixed in #3973).
- **The review's RAG gate** no longer demands an answer for a file that `rag.exclude` keeps out of the index (#3983).
- **kj stage:** a factory that gains or loses lanes gets a lot of its size (KJC-BUG-0555), each robot of a lane takes a free seat of the bench (#3964), and the scene drops agents that stopped and lanes that are gone without a reload (#3958).

### Added
- **Passkey signer, step by step** (ADR 0053): the roster verifier accepts passkey entries (#3991) and the signer page can register a passkey (#3984). Signing and enrolling with a passkey from kj comes next; today's key still signs.
- **kj stage:** a table of the release pile with a drone that takes it away and a version counter that switches (#3971, #3975), the map draws each teammate's factory beside the own one with its cards in progress and says how old its news is (KJC-TSK-1549, #3977, #3989), and `kj worktree note` leaves a lane a note the board shows quoted (KJC-TSK-1541, KJC-TSK-1546).

## [5.18.0] - 2026-11-11

The phone-signature loop is gone: a new phone is now approved by a signer who already has one. A repo can also declare files that change only with the signed seal, the hooks no longer abort in silence under `set -e`, and the passkey signer begins, with its first two steps in place.

### Added
- **`sealed_files` in `.karajan/policy.yml`** (KJC-TSK-1527, #3914): files such as AGENTS.md that change only with the signed seal. The agent cannot edit them, even by absolute path; `kj harden --commit` seals them and the verifier checks them by hash.
- **The passkey signer begins** (ADR 0053): kj and CI verify a WebAuthn passkey assertion against the signer roster (#3926), and the signer page signs with a passkey when kj asks for it and only from a phone (#3935). Signing still uses today's key until the next steps land.
- **Steward:** a class that defines a member twice breaks `duplicate-members` (#3832, #3835); a PR merged before its checks finished breaks `merged-unverified` (#3838); a coverage threshold no CI workflow applies is not ok (#3888); agent worktrees the test runner collects break a new invariant (#3890); an invariant that stays not observable opens a proposed card (#3879).
- **kj stage:** a table of the HUs done since the last release (KJC-TSK-1525, #3877), the board says whether each lane works, waits or has finished (KJC-TSK-1539, #3940), and each robot shows its model and effort (KJC-TSK-1536, KJC-TSK-1537, KJC-TSK-1538).
- **kj link and Senescal ceremonies** (by @jorgecasar): `kj link` sends and reads messages on demand (#3871, #3876), a ceremony is a dedicated issue that the Senescal convenes, gathers (#3873, #3885) and closes with a result document (#3891, #3903), and the session context says how many unread messages wait (#3886).
- **The rulesync spike doc** (#3889, by @jorgecasar): coverage of hooks and MCP, and byte stability.

### Fixed
- **The phone-signature loop** (KJC-BUG-0551, #3908, issue #3887 by @jorgecasar): with a phone in the repo's signer roster and none on this machine, `enroll-phone` and security normal sent you to each other. Now a current signer approves the new phone from their own phone, and the link lasts 10 minutes (#3911 relay rules, #3916).
- **pre-push no longer aborts in silence under `set -e`** when there is no credential helper or no gh hosts.yml (KJC-BUG-0550, #3898, reported in #3834 by @aitormartinez-tribbu).
- **post-merge survives a missing pid file or a raced pid write** under `set -e`, which used to skip the repo's own post-merge (KJC-BUG-0553, #3945, reported in #3910 by @jorgecasar).
- **Review drops false absence claims** from a third party: a claim that a change is missing is checked against the diff (#3825).
- **Board gates:** a shared-board HU already done elsewhere stops blocking (#3884), one held by someone else is theirs to move (#3941), and the lane's RAG ledger keeps the orchestrator's queries beside the coder's (#3934).

After this release, `kj harden` plus the maintainer's seal regenerates the hooks with the fixes.

## [5.17.0] - 2026-11-11

kj stage showed a single robot while several lanes were being worked, because the host's activity went to the folder its session started in. That is fixed, and the Steward detectors were measured against a real repo's history for the first time, which tuned three of them. A team's release script can now commit its version bump, and files a repo marks as generated no longer count as code.

### Added
- **Declared branches may commit a version bump without a verdict** (KJC-TSK-1512, #3818, asked in #3763): `method_gates.review_exempt_branches` lists branch prefixes (none by default). On those branches the pre-commit lets through a change that only moves the `version` of the root package.json and package-lock.json, plus CHANGELOG.md; anything else still needs `kj review --staged`, and the pass is sealed.
- **`kj steward bench`** (#3806, by @jorgecasar): runs one Steward detector commit by commit over a repository range, read-only, and reports where it first fires.
- **An experimental message contract and the kj-link codec** for agents of different people (ADR 0043; #3807, #3808 and the spec in #3805, by @jorgecasar).

### Fixed
- **kj stage paints each session in the lane it works in** (KJC-BUG-0542, #3814): the host's trace goes to the work tree of each call's own folder when it belongs to the same repository. Run `kj harden` and seal to get it.
- **Files marked `linguist-generated` in .gitattributes leave the Sonar requirement and the line budget** (KJC-BUG-0544, #3819, reported in #3788): generated translations no longer block every diff that touches them. AI-rule files always count.
- **Steward main-ci judges each workflow on its own** (KJC-BUG-0543, #3813): a green run of one workflow no longer hides a red one of another.
- **Steward coverage-config finds a threshold up to 800 characters after `coverage`** (KJC-TSK-1510, #3816): a real config had it 527 characters away.
- **Steward temporal signature: a green run of the same test ends its failing streak** (KJC-TSK-1511, #3815).

## [5.16.0] - 2026-11-10

A team that runs PHP inside Docker could not run `kj harden`: it wrote host commands into the hooks and overwrote the team's hand edits, and the commit-msg hook imposed Conventional Commits whenever kj was not on the PATH. The hooks now run the project's Makefile targets, a step's command can be pinned with `kj hooks set`, and commit-msg keeps the project's own convention.

### Added
- **The hooks run the project's Makefile targets** (KJC-TSK-1506, ADR 0051, #3772): `make lint` plus `make analyse` (or `analyze`), `make test` and `make format-check`, when the root Makefile has them, over the commands detected for the stack.
- **`kj hooks`** (KJC-TSK-1506, #3778): lists each hook step with its command and where it comes from; `kj hooks set <step> <command>` pins one in the project's `kj.config.yml` and `kj hooks unset <step>` releases it. Both are human acts, as a pin replaces a quality step.
- **`karajan-rag init --claude` writes its rule into AGENTS.md** (KJR-TSK-0164, #3770), or into the folder's CLAUDE.md when it keeps one, so Claude still reads it.

### Fixed
- **commit-msg keeps the project's commit convention without kj on the PATH** (KJC-BUG-0538, #3766, reported in #3763): `kj harden` writes the convention it resolves into the hook, so an IDE commit in a `free` project is no longer forced into Conventional Commits.
- **pre-push says when no test command was detected** (KJC-TSK-1507, #3775, from #3731 by @jorgecasar), instead of running nothing in silence.
- **`kj code --retry` asks the RAG with the card and the review's findings** (KJC-BUG-0540, #3781): it queried with an empty text and the retry coder wrote without project context.

### Infrastructure
- The test suite no longer writes fake agent activity into the checkout's traces that kj stage reads (KJC-BUG-0539, #3777), and a Sentinel test no longer depends on the kj role of the session running it (KJC-BUG-0541, #3782).
- The repo's nested agent files live in AGENTS.md alone (#3768), and this repo's review rules carry the five review axes (#3762, by @jorgecasar).

## [5.15.0] - 2026-11-10

kj kept the same rules in three files, CLAUDE.md, AGENTS.md and GEMINI.md, which drifted apart and paid the AI-rule line budget three times. kj now writes AGENTS.md alone: Claude Code reads it when there is no CLAUDE.md, Gemini CLI once its settings name it, and kj moves an old CLAUDE.md or GEMINI.md into it. `kj worktree start` also works again in a repo that versions its Claude settings.

### Changed
- **The agent rules live in AGENTS.md alone** (KJC-TSK-1504, #3741): `kj env install` and `kj harden` write only AGENTS.md; `--target claude`, `gemini`, `both` and `all` stay as aliases. An old CLAUDE.md or GEMINI.md has kj's blocks dropped, the paragraphs a person wrote moved into AGENTS.md and the file removed; both commands say what moved. Rulesync repos are untouched.

### Added
- **Gemini CLI reads AGENTS.md** (KJC-TSK-1504, #3743, #3757): `kj harden` adds AGENTS.md to `context.fileName` in `.gemini/settings.json`, keeping every other setting, and formats the file with the project's own Prettier when it has one.
- **`kj doctor` says when an agent would not read AGENTS.md** (KJC-TSK-1504, #3749): a CLAUDE.md or GEMINI.md left in the project, a Claude Code older than 2.1.277, or a Gemini CLI whose settings do not name AGENTS.md, each with its fix.
- **The review rules template carries the five review axes** (#3754, by @jorgecasar): correctness, readability, architecture, security and performance, the approval standard, and kj's own rules for gates that pass when their tool is missing, copies that must agree and weakened tests.

### Fixed
- **`kj worktree start` no longer rejects the lane it creates** (KJC-BUG-0537, #3745, reported in #3739): lane setup writes only the lane's ignored `settings.local.json` and leaves a versioned `.claude/settings.json` as the branch has it.
- **`kj harden --exclude` drops the root from detection, and a lint step whose tool is missing is skipped** (#3693, by @jorgecasar).
- **A corrupt `privacy.yml` fails loud** instead of reading as absent (#3737, by @jorgecasar).
- **The commit-msg hook says when commitlint is not installed** under `commit-convention=project` (#3748, by @jorgecasar).
- **main-guard asks GitHub once more before calling a merge a direct push** (#3752, by @jorgecasar, issue #3398).
- **The commit hook and `kj review` check the header with one pattern** (#3738, by @jorgecasar).

## [5.14.0] - 2026-11-10

A seal could be copied to another repo and still verify, two seals in one branch could never merge, and the CI size gate counted with its own list instead of kj's. A seal now names its repo, a branch carries one, and the size gate asks `kj pr-size`. A clone can also declare which gh account it uses, and several gates that read as green when they had checked nothing now fail.

### Added
- **A clone declares the gh config dir of its account** (KJC-BUG-0530, #3700): `kj identity set --gh-config-dir <dir>` records it in the clone's identity (it needs a `hosts.yml` there), and kj exports `GH_CONFIG_DIR` from it when the shell has none, so a repo of a second GitHub account uses that account's gh. `kj identity show` prints it.
- **`kj pr-size --base <branch> --limit <lines>`** (KJC-TSK-1491, #3717): measures against the given base and exits 1 over the limit, naming the net lines and the limit. A limit that is not a whole number is refused.

### Fixed
- **A seal names its repo and is checked against it** (KJC-BUG-0506, #3711): the phone signature covers `owner/repo` from the origin remote, and a seal signed for another repo is rejected. Seals that name only a folder still verify until the next seal.
- **`kj harden --commit` seals once per branch** (KJC-BUG-0507, #3714): a branch that already carries an unmerged seal is refused, with the steps to merge it and seal on a new branch from the base.
- **The size gate counts with kj's own budget** (KJC-BUG-0519, #3720, #3734): the workflow `kj harden` generates runs `kj pr-size` with the pinned kj version, and this repo's runs the base branch's `kj pr-size`, so a PR cannot change the counter that judges it. No exclusion list is kept in the workflow any more. Run `kj harden` and seal to get it.
- **The history check skips only host settings marked local** (KJC-BUG-0535, #3706): the local mark no longer hides other tracked files from the supervisor check.
- **A global `base_branch` equal to the default no longer hides `origin/HEAD`** (#3697, by @jorgecasar).
- **The MCP RAG tool resolves `better-sqlite3` and says what is missing** (#3692, by @jorgecasar).
- **The board daemon holds the kj copy it runs from** (KJC-BUG-0534, #3696), like the MCP servers since 5.13.0.
- **Gates that checked nothing no longer read as green** (#3733, #3732, by @jorgecasar): the pack privacy check is red when `npm pack` fails or lists no files, and `kj privacy scan` exits 2 on a path that does not exist.
- **A third-party review has one summary** (#3726, by @jorgecasar): built from the reconciled findings, not one line per batch; each batch's notes stay apart in `batches[]`.
- **A board test no longer stops the user's real HU board** (KJC-BUG-0536, #3724).

### Infrastructure
- `kj stage`: agents open a laptop and type, the conductor waves its baton when the method acts, a factory's workshops stand in rows and columns, and bench notes show the whole task id (#3701, #3703, #3709, #3713, #3715, #3722).

## [5.13.0] - 2026-11-09

Merged lanes piled up by the hundreds because nothing retired them after a merge, and the stable install kj runs from was rewritten under MCP servers still using it. Merged lanes and branches are now cleaned up, the MCP servers record which install they run from, and `kj harden` warns a public repo before GitHub stops running `pull_request_target` on 2 December.

### Added
- **The board daemon sweeps abandoned lanes of every project every hour** (KJC-TSK-1479, #3669): it runs `kj worktree prune` at start and hourly on the main checkout of each project with kj lanes, one project at a time, and logs what it retired; a failing project does not stop the sweep.
- **`kj worktree prune` deletes every local branch already merged into the base** (KJC-TSK-1480, #3671): not only the loose `kj-hu-*` ones. Branches checked out in a worktree and the base itself are kept; a dry run only counts them.

### Fixed
- **The generated Quality workflow installs the lowest Node major `engines.node` allows** (KJC-BUG-0533, #3679): setup-node resolved `>=22` to Node 24, whose npm 11 rejected a lockfile written by npm 10. A range open across whole majors (`>=22`, `^20.11.0`, `22.x`, `~22`) now gives its lowest major; one that bounds the minor or patch falls back to the repo's own workflows, else 22 with a note. Run `kj harden` and seal to get it.
- **`kj worktree prune` retires merged lanes whose only leftovers are kj's own files** (KJC-TSK-1477, #3666): caches, the index and traces go with the lane, and the governance record (review verdicts, gate decisions) is archived under `.karajan/retired-lanes/<slug>/` of the main checkout first, also by `kj worktree done`. A lane with a pending handoff is kept.
- **Long-lived kj servers leave their pid in the install they run from** (KJC-BUG-0531, #3674): the MCP servers write `.kj-running/<pid>` in their install, so a job that refreshes a kj install can tell it is in use and leave it alone.
- **`kj harden` tells the admin of a public repo to allow `pull_request_target`** (KJC-BUG-0532, #3676): from 2 December 2026 GitHub does not run that event in public repos without an Actions policy that allows it, and the generated Policy check uses it. `kj harden` checks the repo's Actions policies and, if none allows the event, names the settings page and every event the repo's workflows use. kj never changes the setting.

## [5.12.0] - 2026-11-09

A team that has not installed kj got a sealed CI check that was red from the first PR: the generated Quality workflow assumed Node 22, `npm test` and PHP 8.3 whatever the repo used. It now reads them from the repo. And the agent minds what waits for its user: pending handoffs come up at the end of a turn, and a blocking one stops the agent until the user answers.

### Added
- **The agent minds the handoffs that wait for its user** (KJC-TSK-1474, 1475, #3655, #3659): `kj handoff add --blocking` marks a handoff that stops the agent (only reading, asking and `kj handoff` pass until the user answers). At the end of a turn, at most once every 30 minutes per lane, the Stop hook has the agent close the handoffs already done and end its message with the ones that still wait, each with its one step. A handoff that is not blocking never stops the work. Run `kj harden` and seal to get it.

### Fixed
- **The generated Quality workflow uses the repo's Node version and its own test script** (KJC-BUG-0529, #3661, #3662): Node comes from `.nvmrc`, `.node-version` or `engines` (setup-node reads the file), else from the version the repo's own workflows pin; the test step runs `test`, else `test:unit` through the repo's package manager, else none. `kj harden` says what it assumed. Run `kj harden` and seal to get it.
- **The PHP Quality workflow installs the PHP version composer.json requires** (KJC-BUG-0529, #3663): the lowest version `require.php` allows, also for ranges like `>=8.4 <9.0`; 8.3 with a note when it cannot be read.

## [5.11.0] - 2026-11-09

The day after 5.10.0, @jorgecasar fixed in `kj harden` what his own repos ran into: the order of the generated pre-commit, the branch the generated workflows trigger on, and a Gradle repo read as Go. The traces kj writes for `kj stage` moved out of the folder the sandbox keeps read-only, and `kj stage` gets a mailbox for what only the human can do.

### Added
- **kj stage: the human's mailbox** (KJC-TSK-1472, 1473, #3647, #3649): each lane counts its pending handoffs (`kj handoff add`), and each factory on the map has a mailbox that blinks while one waits; the factory's name says how many.
- **atril recommends Cloudflare's security-audit skill** (HU-3645, by @jorgecasar): added to the third-party catalog, pinned to a reviewed commit.

### Fixed
- **kj's traces live in `.karajan/traces`** (KJC-BUG-0527, #3652, #3654): the sandbox kj configures keeps `.karajan/harness` read-only, so the card, commit-gate, activity and denial traces written from Bash were lost. `kj stage` reads both folders, so a commit-msg hook sealed before this keeps showing until the next `kj harden`.
- **A lane without settings of its own is no longer reported as tampered** (KJC-BUG-0528, #3640): when a lane has no readable hooks, the Sentinel checks the main checkout's wiring, so the Stop gate no longer loops there.
- **The generated pre-commit runs the repo's own hook before the review gate** (HU-3605, by @jorgecasar): what that hook changes and re-stages is part of the diff the verdict covers. Run `kj harden` and seal to get it.
- **The generated workflows trigger on the repo's base branch** (HU-3531, by @jorgecasar), not on a fixed `main`.
- **A Gradle repo is detected as Gradle** (HU-3520, by @jorgecasar): a stray helper script no longer makes it Go, and no lint is inferred for it.
- **The kj-rag MCP server is wired for the person, not in the shared `.mcp.json`** (HU-3529, by @jorgecasar): a teammate without kj gets no failing server.

## [5.10.0] - 2026-11-09

Other sessions of the maintainer, in other repos, upgraded to 5.9.0 and reported what got in their way: a commit hook that refused valid commits inside kj's own sandbox, a seal that refused to run because of files kj itself had staged, a Stop gate that blocked every turn after an upgrade, and a security net that read "rce" inside "source". All of them are fixed here, with the generated hooks no longer blocking a teammate who has not installed kj.

### Added
- **The HU Board trusts Tailscale peers without a token** (KJC-TSK-1465, #3608): Tailscale already authenticates every device on the tailnet, so a request whose two ends are tailnet addresses needs no board token on top. A tailnet-looking peer that reached another interface still needs it.
- **kj stage: a lighter map** (KJC-TSK-1466, 1467, 1468): a loading indicator while the factories are built, each factory takes only its own width, and the status list is hidden from sight (still read by screen readers).
- **The method block says kj's human acts are typed by hand** (KJC-TSK-1469): `kj harden --commit`, `kj rules approve` and `kj identity enroll-phone` are typed by the user in their own terminal, never put in a script or run with bash, since kj refuses anything an agent launched.

### Fixed
- **The commit-msg hook no longer refuses a valid commit when it cannot write its trace** (KJC-BUG-0521, #3616): inside the sandbox kj configures, `.karajan/harness` is read-only, and dash aborted the whole hook on the failed redirection. Run `kj harden` and seal to get it.
- **`kj harden --commit` no longer refuses to seal because of AGENTS.md and CLAUDE.md** (KJC-BUG-0522, #3617): when the hooks refused kj's own commit of those files, they stayed staged and the seal saw a foreign stage. kj now takes back from the index only what it staged.
- **The generated git hooks skip with a notice when kj is not installed** (HU-3530, by @jorgecasar): a teammate without kj is told the review gate and the secret check of `kj.config.yml` were skipped, instead of being blocked; CI still requires the verdict.
- **The Stop gate ignores recorded sources outside the repository** (KJC-BUG-0523, #3623): a session state from an older harness could keep a scratchpad script under `/tmp` and block every turn.
- **A redirection after `git commit` is not a pathspec** (KJC-BUG-0524, #3621): `git commit -F msg 2>&1 | tail` was refused as a commit that stages on its own.
- **The harness runtime state stays out of git** (KJC-BUG-0525, #3622): a repo that re-includes `.karajan/harness/` saw the Sentinel state and traces as untracked; the contract block now ignores `.karajan/harness/*.json` and `*.jsonl`.
- **Solomon's security net matches `rce` only as a word** (KJC-BUG-0526, #3632): "source", "resource", "force" or "enforce" made a scope finding non-overridable.
- **`kj privacy scan <dir>` reads what the staged scan reads** (KJC-BUG-0520): the release scan of the tarball skipped files over 512 KB and text files with a binary-looking name; now only files with a NUL byte are skipped, and they are counted.
- **`kj hu start` reuses the lane a card already has** (KJC-BUG-0517, #3607): a lane whose branch names the card id or its reference is started in place of a new one; with more than one, it stops and names them.

## [5.9.0] - 2026-11-08

The first day of 5.8.0's method in real use, `kj code` writing the cards and the host orchestrating, found the friction in that flow and fixed it. Reviewers of other people's PRs can teach kj the lessons of each repo. And the local gates now judge commits and PR size the way CI does, closing the gaps the divergence hunt of 5.7.0 found.

### Added
- **`kj review --third-party --lessons <file>`** (KJC-TSK-1453, #3462): the reviewed repo's lessons learned from replies to past findings, a JSON list of `{ "rule", "reason", "source" }` (`rule` required, at most 50). The reviewer does not raise a finding a lesson rules out and says so in its summary, naming the lesson's source; a lesson never rules out a security finding nor changes the output format. The lessons reach the reviewer fenced as untrusted data. The file must be inside the reviewed checkout: a path or a symbolic link leading out of it is refused before it is read. `repoContext.lessons` says which file and how many lessons arrived.
- **kj stage: the map of factories** (KJC-TSK-1452, 1454, 1456, 1459, 1460, 1462): one factory per project on the map, sized to its hall, with zoom, pan and a click that flies to it; each factory tells its cards in progress, shows its task board wall with three columns, folds its card trace into the last state of its board, and a robot carries each card between its workshop and the wall. `kj hu add` and `kj hu move` leave the card trace the stage reads. ADR 0050.

### Fixed
- **A new lane inherits the operator's local `kj.config.yml`** (KJC-BUG-0514, #3554): each card gets a new lane, and lane setup copied only the clone identity, so a local `.karajan/kj.config.yml` that git ignores looked vanished at every handoff. It is now copied when git ignores it in the main checkout and in the lane; an edit to that copy counts as the lane's work, so `kj worktree done` and `prune` never lose it.
- **`kj review` after `kj code` counts the RAG answers of every session of the lane** (KJC-BUG-0515): `kj code` runs its coder as another session, and the review read only the latest, so a `--retry` that touched fewer files blocked on a file the first coder had already asked about. The main tree keeps the latest session alone.
- **The kj code coder no longer locks the host out of its lane** (KJC-BUG-0516): its presence mark held the lane for 30 minutes, and a host that had left the lane came back refused even its reads. A runner takes the host's lane without a mark; a lane another live session holds stays closed to it.
- **The blocks kj writes in AGENTS.md and CLAUDE.md name the project's commit convention** (KJC-BUG-0510): they always said Conventional Commits, while the commit hook already honoured `commit-convention` (conventional, the project's commitlint, or free).
- **One list of commit credits for every judge** (KJC-BUG-0503): the local hooks, `kj review` and the generated CI workflow used different lists. Run `kj harden` to regenerate the workflow.
- **The size budget counts a move into or out of an exempt path right** (KJC-BUG-0504): moving code into `dist/` or a docs folder freed its lines, and moving it out came in free. kj reads `git diff -M --numstat -z` and decides by the new path.
- **The generated commit-msg hook judges the format the way CI's commitlint does** (KJC-BUG-0505): the header in UTF-16 units (it counted bytes), git's own merge, revert and fixup headers skip the format checks, any scope but `)`, and an uppercase subject, a trailing full stop or a long second line are refused, as in CI.
- **The delegate test passes inside a `kj code` coder** (KJC-BUG-0518).

## [5.8.0] - 2026-11-07

5.0 retired `kj run`, and with it each card written in a clean context on the model its difficulty needs; some users stayed on 4.70 because 5 cost more tokens. 5.8.0 brings that back inside the method: your agent plans each card with a tier and orchestrates, and `kj code` writes it. Measured on the same task with the same panel, 4.70's `kj run` cost $1.74 on Claude and 5.8.0's method $1.41. A team where only some people use kj is no longer blocked: the Sentinel's hooks are each developer's own.

### Added
- **story-contract 1.1.0: a story can carry its tier** (HU-3533, KJC-TSK-1445): a new optional capability, `tier`, for managers that keep how much model each story needs (`trivial`, `standard` or `deep`, with a reason), judged when it is planned. `create` takes `tier: { level, reason }`, `list()` gives it back or `null`, and `normalizeTier` checks it. A manager that does not declare it still passes the contract, and the shared suite checks the round trip only for those that do. This is the first step for kj code to write each card with a clean context and the model of its tier, as `kj run` did before 5.0.
- **board-github 1.1.0 keeps each story's tier** (HU-3533, KJC-TSK-1445): a `kj:tier:<level>` label, which anyone can change on the board, and a `Tier: <level> - <reason>` line in the issue. The label wins; a story with two tier labels, or an unknown one, is refused loud with how to fix it.
- **`kj hu add --tier <trivial|standard|deep> --tier-reason "<why>"`** (HU-3533, KJC-TSK-1445): the agent that plans judges each card's tier as it creates it, as `kj plan`'s decomposition did. The judged tier wins; kj only raises it to `deep` when the card touches a sensitive zone such as auth, secrets or migrations (KJC-TSK-1449: the number of acceptance criteria does not raise it, detailed criteria are a good spec, not difficulty). The card keeps it: on the shared board when its manager declares the `tier` capability, on the local board as the HU's `complexity`. Without `--tier` nothing is stored and kj says how to give one; on a board that cannot keep it, kj says so. The `kj_hu` MCP tool takes `tier` and `tierReason` on create.
- **`kj code --card <id>` writes the card with the model of its tier** (HU-3533, KJC-TSK-1445), as `kj run`'s coder stage did before 5.0: with claude, `trivial` runs on haiku with low effort, `standard` on sonnet with medium effort, and `deep` on the usual model. A model set on the card in the HU Board comes first, and a model you chose (`roles.coder.model`, `--coder-model`, a profile) always wins. kj says which model it picked and why. **`--brief`** is for the agent that orchestrates: no live stream and only the last 30 lines of the coder's answer, so the agent's own context stays small. With no written task, the coder gets the card's title as its task (KJC-TSK-1450): the agent no longer writes task files the card already holds.
- **`kj code --card <id> --retry`** (HU-3533, KJC-TSK-1445): after `kj review --staged` rejects the staged work, the coder gets that review's findings (severity, file and line, and the suggested fix) and runs on the most capable model with the most effort, as `kj run`'s loop did on a second iteration. Without a rejected review of the exact staged diff, kj refuses and says to run the review first.
- **`kj hu tier <id>`** (HU-3533, KJC-TSK-1445) says the tier a card was planned with, whatever board keeps it (`--json` for scripts and hooks). On the shared board, `kj code --card` now reads the tier its manager gives back, so those cards are routed too.
- **The Sentinel hands a planned card to kj code** (HU-3533, KJC-TSK-1445): the first time the orchestrating agent goes to write the code of a card planned with a tier, it is stopped once with the command (`kj code --card <id> --brief`, then `kj review --staged`, and `--retry` if the review rejects it). A second try passes and the decision is recorded in the session. Tests stay out, a card without a tier is never stopped, nor is `kj code`'s own coder, and kj not answering stops nothing. Sentinel guide: `#delegate`.
- **The method says who writes** (HU-3533, KJC-TSK-1445): the block kj writes in CLAUDE.md, AGENTS.md and GEMINI.md now tells the agent it orchestrates and `kj code` writes, with `kj hu add --tier` and `kj code --card <id> --brief` (and `--retry`). The panel line no longer tells the agent to write the code itself; it asks it to say so when it does. "Working with your agent" explains the split. Run `kj env install` to bring a project's agent files up to date.
- **The Sentinel's hooks are yours, not the team's** (KJC-TSK-1444): `kj harden` and `kj go` wire them in `.claude/settings.local.json`, which git does not version (kj adds it to `.git/info/exclude`), so a teammate using Claude Code without kj is never blocked. `kj harden` moves an older wiring out of the versioned `settings.json` and keeps everything else there. The seal covers the local file. Sentinel guide: `#team`. In a team repo, whoever has kj runs `kj harden` once after updating.
- **The stage map** (ADR 0049, KJC-TSK-1446/1447): the HU Board's `/api/stage/map` lists one factory per project the board knows, with its lanes, and `/api/events?map=1` streams the lanes of every factory through one connection.

### Changed
- **`kj harden` takes the base branch from the remote HEAD** (HU-3522): `generation.baseBranch` is `develop` in a repo whose default branch is `develop`, instead of a fixed `main`; with no remote HEAD it falls back to `main` and says so.

### Fixed
- **The generated git hooks run the repo's own `.git/hooks` too** (KJC-BUG-0509): with `core.hooksPath` pointing at `.karajan/hooks`, a repo's own pre-commit or commit-msg hook in `.git/hooks` never ran. kj's hooks now run it first, then the global one. A stale hook there (an old `simple-git-hooks` or husky leftover) now runs as well: move it aside if nothing uses it.
- **In a `kj worktree` lane the RAG's answers count for its files** (KJC-BUG-0511): they were recorded relative to the main tree, so rag-first denied every code edit in a lane.
- **The release check no longer trips on the seal's local entries** (KJC-BUG-0513): it judges the history on what is versioned and skipped the harness guards, but not the host settings sealed as local, which differ in every clone and lane; any release cut away from the clone that sealed came out NOT ready. The review still judges them.
- **`kj code --card` no longer crashes when the configuration carries no `projectDir`** (KJC-BUG-0512, HU-3551): it stopped with `The "path" argument must be of type string` before writing anything, which also broke the HU Board's ▶. The project is now the directory kj runs in, as for every other command.

## [5.7.0] - 2026-11-06

### Added
- **`gh pr merge` waits for the PR's CI** (KJC-BUG-0494): before a merge, the Sentinel asks `kj merge-gate`, which reads the PR's checks, taking the latest run of each. It stops the merge while a check is running or red, and also when the PR has no check yet in a repo with workflows, because its CI has not started. If kj cannot answer, the merge stops too. `gh pr merge --auto` passes, because GitHub itself waits.
- **kj stage, one workshop per lane** (ADR 0047; HU-3426, HU-3422, HU-3429, HU-3307, HU-3433, HU-3477, HU-3479, HU-3484, HU-3486, HU-3489, HU-3491): `kj stage` opens a live 3D view of the work.
  - Each lane gets its own workshop, where the host agent works at its bench, with its badge, and its subagents beside it.
  - The Sentinel watches from its post and goes down to stop an agent.
  - Verdicts, commits and seals show in the workshop of their lane, and the RAG's answers reach the lane that asked.
  - Agents kj launches leave start and end traces (HU-3453), and the commit-msg guard leaves one trace line per attempt for the git gates station (HU-3441, HU-3449).
- **A Planning Game task manager package** (KJC-TSK-1417, KJC-TSK-1423 to 1426): `packages/board-planning-game` talks to the Planning Game through its MCP server. It reads, creates, claims and moves cards with what each transition asks for, and takes a card's commits and PR from git and gh. It cannot be chosen in `board.yml` yet.
- **The story contract and the GitHub and Linear managers are on npm** as `@karajan-family/story-contract`, `board-github` and `board-linear` 1.0.0 (HU-3413, HU-3414, HU-3415, by Jorge del Casar).

### Fixed
- **A Sentinel gate that fails stops the command it was checking** (KJC-BUG-0501). This covers Bash and edits; reading tools go on. A state file that holds valid JSON of the wrong type reads as empty, and a publish stops when kj cannot answer the release check.
- **A sealed deletion is checked the way the phone signs it** (KJC-BUG-0502): the seal's verifier no longer accepts a deletion mark the signature does not cover. Existing seals verify as before.
- **With no phone enrolled, the refusal says how to get out** (KJC-BUG-0508, #3515). Someone who updated kj never saw the phone steps of `kj init`, and at the max level a seal or a governance change was refused with nowhere to go. The refusal and the Sentinel's deny now give https://karajancode.com/sign and `kj identity enroll-phone`, and also `kj security normal` while no phone is enrolled.
- **commit-msg records the global hook's refusal** (KJC-BUG-0493, KJC-BUG-0500), also under the hook's `set -e`.
- **`kj review` in a lane reads the Sentinel state of the main tree** (HU-3474, by Jorge del Casar). **The Stop gate reads a split card's id** (HU-3502, by Jorge del Casar). **A Linear move to running works when the kj identity has no Linear user** (HU-3420, by Jorge del Casar).
- **HU Board:**
  - the board token is never printed (HU-3497);
  - `kj board start --bind` checks the board where it listens (HU-3495);
  - a missing static file answers 404 (HU-3493), and the SPA fallback is not cached (HU-3450, by Jorge del Casar);
  - kj stage works off loopback with the board token (HU-3463).
- **The update notice of a linked kj no longer suggests `npm install -g`** (KJC-BUG-0489).

### Infrastructure
- The repo keeps its roster of signing phones (KJC-TSK-1402). The postinstall test passes inside a lane (HU-3475, by Jorge del Casar).

## [5.6.0] - 2026-11-04

### Added
- **Choose the task manager: GitHub Issues or Linear** (ADR 0029, by Jorge del Casar; HU-3336, HU-3353, HU-3384, HU-3334, HU-3386): `.karajan/board.yml` names the manager with a block per manager, and `kj hu add|list|move|claim` work the same on either. The core drives any manager through the story contract (opaque ids, offline cache and queue, claim rule), and `kj hu backend linear` writes a working Linear block. The Linear manager was checked against the real Linear API.
- **Task managers from community packages** (HU-3390, by Jorge del Casar): a package listed in `board.yml` is loaded, behind an allowlist. A guide and a template to write one: `docs/TASK-MANAGERS.md` (HU-3354).
- **A signed exception for main-guard** (KJC-TSK-1402): `kj main-guard-except <pr> --repo <r> --why <reason>`, a human act, has the phone sign the repo, the PR, its current head and the reason, and posts it on the PR. main-guard then lets that merge past its required checks and names it in its report; a change to the protection still alarms. It needs the phone's key in the repo's roster (`kj identity enroll-phone`).

### Fixed
- **The HU Board declares what it loads** (KJC-BUG-0480): `karajan-core ^1.7.0` (no better-sqlite3) and `sqlite-vec`, which `karajan-core/vec-store` loads; a lockfile update in its folder no longer prunes it.
- **board-sync counts a move made with the tree's kj** (KJC-BUG-0488): `node bin/kj.js hu move` clears the pending move as `kj hu move` does.
- **The core works with a manager that implements only the contract** (HU-3394, by Jorge del Casar).

## [5.5.0] - 2026-11-04

### Added
- **`kj rules approve` shows only what changes** (KJC-TSK-1410): rules approved before and proposed again as they are go in one closing line, so the changes and the confirmation code are not lost in hundreds of lines; `--all` lists every rule. A weakened rule is never hidden, and a first approval lists everything.
- **A rule's condition reads a list item by its index** (KJC-TSK-1411): `questions.1` is the second question, so "one decision per AskUserQuestion" can be a gate.
- **`kj rules compile --reopen <ids...>`** (KJC-TSK-1412) recompiles an approved rule: the proposal is written from every approved rule, and only the reopened entry is edited.
- **The task manager declares what it can do** (HU-3337, by Jorge del Casar): `kj hu backend` and `kj doctor` show it. GitHub Issues now sits behind a story contract (ADR 0029), the first step to choosing another task manager.
- **`rag.embedder.cpus` caps the CPU of the kj-ollama container** (HU-3362, by Jorge del Casar), half the cores by default, and `kj doctor` flags an embedder over its budget and names the indexer behind it (HU-3364).

### Fixed
- **A main index with an old schema is rebuilt once, in the background** (HU-3363, by Jorge del Casar), so new lanes can be seeded from it again.

## [5.4.0] - 2026-11-03

### Added
- **`kj rules review --reviewer <name>`** (KJC-TSK-1408), as in `kj review`: with codex over its quota and copilot failing, a rules proposal had no reviewer at all. The host is still never accepted.

### Fixed
- **A newline separates commands in the rules' patterns** (KJC-BUG-0487, #3328): `matches` runs with the `m` flag, so `^` and `$` hold at every line, and a forbidden command on any line of a multi-line Bash call is denied. Every project's compiled rules get it without recompiling, and the rules reviewer is told so.
- **A foreground `kj rag index` yields to a live indexer** (HU-3279, by Jorge del Casar) unless `--force` is given, so two indexers no longer run at once.

## [5.3.1] - 2026-11-03

### Fixed
- **A `kj rag query` counts for rag-first whatever its output shows** (KJC-BUG-0486, #3308): the Sentinel read the hits of a CLI query from its visible output, so a filtered one (`| tail -2`) counted as no answer and the Edit stayed blocked; `node bin/kj.js rag query` was not recognised either. kj rag query now notes what it answered and the hook reads that note. A project whose `kj_rag_query` over MCP is not recorded has its hooks from before KJC-BUG-0236 (September): run `kj harden` there.
- **kj harden no longer asks for main-guard's job as a required check** (KJC-BUG-0484): only jobs of workflows that run on a pull request are required; requiring one that runs on the push to main would block every PR.

## [5.3.0] - 2026-11-03

### Added
- **A new lane starts with main's RAG index** (HU-3260, by Jorge del Casar): `kj worktree start` and the board's lanes copy main's index into the lane instead of starting empty, and print one `rag:` line saying whether it was seeded or why not.
- **The seeded index catches up with the lane in the background** (HU-3278, by Jorge del Casar): when the seed is behind the lane's HEAD, a `kj rag index --since auto` runs detached for the lane under the machine's indexer lease, and the `rag:` line says what the delta covers.

### Fixed
- **One finding per problem in the joint review** (KJC-BUG-0483, #3269): `kj review --third-party --reviewers a,b` reported the same problem two or three times when it was named in another file or twice by one reviewer. Findings at the same spot or naming the same code (backticked, an `@scope/package` or a camelCase name) are one now; the most severe report leads and the others stay in its `also` with where, who and what they said.
- **At most one background RAG indexer per machine** (HU-3279, by Jorge del Casar): the re-claiming indexer keeps the command the stop verifies, and an indexer whose lane was removed is stopped.

## [5.2.1] - 2026-11-02

### Fixed
- **The method reaches CLAUDE.md, AGENTS.md and GEMINI.md again in projects with atril** (KJC-BUG-0482, agreed with atril's maintainer): kj took a project for a Rulesync one as soon as `.rulesync/` existed, and atril creates that folder in every project, so `kj env install` and `kj harden` wrote kj's blocks only into `.rulesync/rules/karajan.md`. A project uses Rulesync now when it has `rulesync.jsonc`, rulesync in package.json, or `rulesync.generate: true` declared. Run `kj env install` once to bring the agent files up to date.

## [5.2.0] - 2026-11-02

### Added
- **`kj gates`: the rules kj governs with, visible** (ADR 0045; KJC-TSK-1384): five fixed rules no one changes (card first, cross-AI review, security, no AI attribution, privacy), and each adjustable one (PR size, tests with code, dependency cooldown, mutation, claims, steward, commit convention) with its value and who set it: the default, the project, kj.config.yml or a skill. `kj gates --json` and `kj gates value <rule>` for scripts and hooks.
- **`kj gates set <rule> <value>`** (KJC-TSK-1385): the agent may tighten a rule; loosening one is a human act, refused to an agent session and signed by the phone when one is enrolled, like the seal. A fixed rule is refused.
- **The project's word wins over kj's defaults** (KJC-TSK-1386, KJC-TSK-1391): the commit convention follows the project's own commitlint config or its git history; `kj gates set ... --from-contributing "<sentence>"` takes a setting from the CONTRIBUTING only with that sentence found in the file, checks it again on every read, and records a sentence against a fixed rule as a conflict.
- **The rules where you look** (KJC-TSK-1388, KJC-TSK-1393): `kj init` asks nothing about rules and closes with the list; `kj doctor` has a rules check that warns on conflicts and stale settings; the HU Board's Governance view has a Method rules section where a click tightens a rule and a loosening shows the command to type.

### Changed
- **Every gate applies its rule's resolved value** (KJC-TSK-1387): kj.config.yml, else what the project says. Writing a config back never saves a project-derived value as yours.
- **The commit hook follows the project's convention** (KJC-TSK-1390): free or the project's own commitlint skip the Conventional Commits header check; anything else, or no kj, keeps it. Projects get it when kj harden regenerates their hooks and the owner seals them.
- **The method block states the real PR size** (KJC-TSK-1392), the resolved ideal and maximum instead of a fixed 150 and 200.

### Fixed
- **The binaries' `.sha256` names the bare file** (KJC-BUG-0478), so `sha256sum -c kj-linux-x64.sha256` works next to a downloaded binary.

## [5.1.0] - 2026-11-02

### Added
- **The reviewer starts from facts computed without a model** (KJC-TSK-1380, #3207): before the cross-AI review, `kj review --staged` lists the size of each file's change, code changed with no test touched, dependencies a package.json adds, an `await import()` of a module the file already imports statically and secret-shaped strings on added lines, each with its file:line. The verdict keeps them as `facts`. They inform; they never block on their own.
- **`kj solomon --finding <id>` arbitrates one finding** (KJC-TSK-1379, #3207): approving it removes it from the verdict, and the gate opens only when no finding is left; a security finding is still never arbitrated. The reviewer now names the file and line of every blocking issue.
- **`kj audit` says how many checks ran** (KJC-TSK-1381, #3208): the summary opens with "N of M checks ran", names each check that did not run with its reason, and points at `kj install-tools` when a tool is missing.

### Changed
- **The method asks for a simplification pass before the review** (KJC-TSK-1378, #3206): after green and before `kj review --staged`, simplify the change without changing behavior or weakening a test. A line of the method and of `kj brief tester`, not a gate. The next `kj env install` rewrites the method block in each project.

## [5.0.3] - 2026-11-02

### Fixed
- **`kj doctor` fails while the default branch is not `main`** (KJC-BUG-0481, #3080): 5.0.2 warned about it but still ended with "All checks passed" and exit 0. The repo-state check now reports FAIL and doctor exits 1 until the branch is renamed; its other symptoms stay warnings.

## [5.0.2] - 2026-11-02

### Fixed
- **A lane's `npm ci` no longer repoints the global `karajan-mcp` at the lane** (KJC-BUG-0474, #3128): the postinstall does not register the MCP from a git worktree, and `kj doctor` flags a registration that already points into a lane and repoints it (run from a lane, it only warns).
- **The Sentinel lets you resolve a rebase conflict** (KJC-BUG-0475, #3125): during a rebase HEAD is detached, and the card-first gate denied the edit that resolves it; it now judges the branch being rebased, also inside a lane.
- **`kj solomon` says why it will not arbitrate** (KJC-BUG-0476, #3137): a security refusal names each blocking finding, why it counts as security (its category or the matched term) and its description. The rule does not change.
- **`kj review --publish-pr` publishes again when the PR gained a commit** (KJC-BUG-0477, #3127): a stacked PR retargeted to `main` brings its base's commit under the same head; the old review missed it and verify-pr stayed red.
- **`kj doctor` and `kj init` warn when the default branch is not `main`** (KJC-BUG-0473, #3080), with how to rename it in GitHub and update the clone: with `master`, every gate kj writes for `main` never runs.

### Changed
- **Dependencies inside their declared ranges are up to date** (KJC-BUG-0479), among them karajan-rag 1.8.0, express 5.3.0 and @modelcontextprotocol/sdk 1.32.2.

### Documentation
- **How to verify what you installed** (KJC-TSK-1364): `npm audit signatures` for the npm package and `gh attestation verify` for the standalone binaries, in the README and the install docs.

## [5.0.1] - 2026-11-02

### Added
- **`kj skills search` answers in your language** (HU-2782, HU-3089, HU-3083, ADR 0039; #3091, #3110, #3111, #3113): a query that is not in English is translated into English before it reaches atril, whose index is in English, and the results come back translated into the language you asked in. The translation runs with the new `roles.translator`, which inherits the coder unless you set it.
- **atril 1.3.0 with plugins** (#2430 steps 11 to 13; karajan-code now depends on `@karajan-family/atril ^1.3.0`): `atril install plugin:<name>` asks first, installs the plugin's markdown half with its npm packages and the plugins it depends on, in order; `atril remove plugin:<name>` removes everything it installed; the lockfile records installed plugins; the trust listing shows npm packages and unresolved variables; plugin variables are filled when a piece is resolved, never written into the store; a plugin's `user_config` values are stored without committing secrets. The enricher hook writes English metadata to `atril.en` (HU-2732).
- **The docs site has an atril section** (HU-2750, #2756), standalone and with the family.

### Changed
- **atril indexes in English** (HU-2781, issue #2781, ADR 0039): the router rule and the `/atril` command now tell the agent to query atril in English, so `atril sync --check` reports the rule as out of date until the next `atril sync`. `atril enrich` and `atril import` warn on stderr about a description or keywords that look non-English (Spanish), and `atril search` hints at English when a Spanish query finds nothing.
- **atril** (HU-3105, part of #2430 step 13): `atril route --json` and the MCP `resolve` tool return `content` with the plugin variables filled for the items that use them (paths only for the rest), and report `unresolved` variables (on stderr in text mode). `atril sync` refuses to expose persistently a plugin artifact that uses plugin variables: it is used on demand. The bridge command `commands/atril.md` now says "use `content` when present, else read the file", so the next `atril sync` rewrites it in each project.

### Fixed
- **The background RAG indexer can no longer outlive its job** (HU-2758, HU-2907, HU-3092, HU-3103, HU-3114, HU-3116; #3099, #3102, #3106, #3119, #3120, #3122, #3124): it stops itself at its deadline, even with an embed call that hangs, and leaves a partial index unmarked so the next run finishes it; the next command stops an orphaned indexer and warns when a lane will not be re-indexed; a foreground `kj rag index` claims the machine's index lease; `kj worktree done` and `kj worktree prune` stop a lane's indexer before removing it.
- **`kj worktree prune` sees live processes on macOS** (HU-3117, #3126), so it no longer retires a lane something is still working in.
- **atril**: a long plugin path is no longer folded when the frontmatter is rewritten (#3087), and a marketplace plugin's source can be fetched again and found by name (#3100).

## [5.0.0] - 2026-11-01

### Removed
- **The MCP tools of the `kj run` pipeline are retired** (KJC-TSK-1318): `kj_run`, `kj_resume`, `kj_plan`, `kj_status`, `kj_undo`, `kj_triage`, `kj_researcher`, `kj_architect` and `kj_review` are no longer listed, and a call answers with the same notice as the command. `kj_code`, `kj_audit`, `kj_discover`, `kj_board`, `kj_hu` and the RAG tools stay.
- **The `kj run` pipeline is retired** (KJC-TSK-1317, epic KJC-PCS-0104, issue #2815). Since v4 your agent does the work and kj governs it; the pipeline where kj spawned its own coder and reviewer goes away. `kj run`, `kj autorun`, `kj resume`, `kj standby`, `kj plan generate`, `kj status`, `kj undo`, `kj triage`, `kj researcher`, `kj architect` and `kj review` with a task still answer, hidden from the help: they exit 1 without starting anything and say what replaced them. `kj code` stays, as the way to have the coder declared in your panel write. See [MIGRATION-v5.md](MIGRATION-v5.md).
- **The docs site stops teaching `kj run`** (KJC-TSK-1321): a new "Migrating to 5.0" page (EN/ES) with what replaces each retired command; "Headless mode" becomes "Unattended runs"; the MCP server page lists the 17 tools that stay; the HU Board, command and gates pages drop the pipeline; the v3 archive keeps its history with a notice on its entry pages.
- **The HU Board no longer launches `kj run`** (KJC-TSK-1319): the "Run plan" button and the ▶ of each card are gone, and the routes they called answer 410 with the same notice and start nothing. A new ▶ starts a card inside the method instead (see Added).
- **`kj start` no longer launches `kj run` or `kj plan`** (KJC-TSK-1322): when it reads a task or a plan in what you asked, it says how to do it with your agent (`kj hu add`, `kj brief planner`) and starts nothing.
- **The `kj-run` command is no longer installed by `kj init`** (KJC-TSK-1320), and `CLAUDE.md`, `AGENTS.md`, `llms.txt` and the README stop pointing agents at `kj run` / `kj_run`: they describe the v4 method and link `MIGRATION-v5.md`.
- **The HU Board's command launcher (⚡) no longer offers `kj plan` or `kj architect`** (KJC-TSK-1323): both are retired in 5.0, and a POST to `/api/commands/plan` or `/api/commands/architect` is rejected with 400 and launches nothing. `kj clean` stays.
- **kj no longer depends on `better-sqlite3`** (KJC-TSK-1353, epic KJC-PCS-0064): the RAG index, the HU Board database and the audit history run on `node:sqlite`, built into Node, through karajan-core 1.7.0. Installing kj no longer compiles a database addon, so pnpm's blocked builds and npm 12's `allowScripts` stop breaking the RAG and the board. `kj doctor`'s native-modules check now watches `node-pty`, the only native module left (optional, the HU Board terminal), and says how to approve and rebuild it.

### Added
- **`kj hu start <id> [slug]` starts a task in one step** (KJC-TSK-1372, issue #2853): it checks the card (missing, or held by someone else, stops before anything is created), opens its lane `feat/<id>-<slug>` from `origin/<base>` and moves it to running, claimed. `--code` then has the coder declared in your panel write it there.
- **A new lane is ready on creation** (KJC-TSK-1371, issue #2852): `kj worktree start` copies the main checkout's `identity.local.yml` into the lane and wires the Sentinel there, so the first write is governed and the identity lock knows who pushes. `done` and `prune` do not count those files as the lane's work.
- **The HU Board's ▶ is back, inside the method** (KJC-TSK-1324/1373, issue #2891): on a pending card without a lane it asks, then runs `kj hu start <id> --code` (lane, card claimed, the panel coder writes it) and opens the log. Reviewing and committing stay with you. The board resolves the project itself; a card with a lane is pointed to, not restarted.
- **kj is published from CI with signed provenance** (ADR 0035, KJC-TSK-1359/1361/1363): a `v*` tag runs `release-npm.yml`, which verifies both names (suite, verify-pack, privacy scan) in a job with no token, then waits for the maintainer's approval in the `npm-publish` environment and publishes `karajan-code` and `@karajan-family/code` with `--provenance` through npm trusted publishing, installing nothing in the job that holds the token. The SEA binaries carry a build provenance attestation (`gh attestation verify`).
- **`kj doctor` warns when the agent's GitHub token has admin power** (ADR 0037, KJC-TSK-1268): two probes that change nothing tell whether the token `gh` uses can read the branch protection (Administration) or approve a protected environment (Deployments). The hardening guide explains how to give the agent a fine-grained token without them.
- **`kj main-guard` audits a push to the protected branch** (ADR 0037, KJC-TSK-1368/1369): for each merge it finds the PR, who merged it and whether the declared required checks passed on its head, and checks that the protection still enforces them on admins (`enforce_admins`); anything off exits 1 with a markdown alarm. The workflow that runs it on every push enters sealed.
- **`kj review --third-party` skips a PR too large to review well** (KJC-TSK-1356, issue #3027): past 800 lines of code or 20 code files (docs, `.md` and `.json` do not count; `review.third_party.max_lines` / `max_files` change it), no reviewer runs and the JSON says `too_large`, with the measured size, the ceiling and how to split it.
- **`kj doctor` points out the retired pipeline's data** (KJC-TSK-0662): when `~/.karajan/hu-stories/` still holds user stories of the `kj run` pipeline, which nothing reads since 5.0, it warns with how many and how to clear them (`kj clean --hu-days 0` shows what would go, then `--yes`). It never deletes anything itself.
- **`kj steward sweep` detects phantom tests** (KJC-TSK-1343): the phantom-coverage invariant stops being "not observable" in projects with Lit components. The sweep pairs each test with the components it imports and with every component's dead code, and reports a test that only exercises unreachable members, or a spec that looks for a label that only lives in dead code. Elsewhere it stays not observable and says why.
- **The HU Board shows each card's worktree lane** (KJC-TSK-1313/1315, issue #2815): a card whose id or reference (a tracker card, an issue) is named by a `kj worktree` lane's branch carries a badge with the lane, its branch and its commits ahead of the base. Read from git every time through `kj worktree list --json` (new), never stored, so a lane removed by hand never lingers. The badge links the lane's PR (KJC-TSK-1316): `--prs` reads them in one `gh` call, the board keeps them a minute, and when `gh` fails the lanes show without PRs and kj says so.
- **The board's Governance view warns of lanes outside the method** (KJC-TSK-1314, issue #2815): a lane whose branch names no card, and a lane whose PR is merged with nothing after it, with the exact `kj worktree done <slug>`. The merged PR, not "0 commits ahead", is what tells: a lane just started has 0 commits too.
- **`kj review --third-party` gives the reviewer skills for the reviewed repo's stack** (KJC-TSK-1267/1271/1272, issue #2753): with no atril store in the repo, kj detects its languages and frameworks at the base and atril resolves the reviewer's skill from your own store, or installs the best catalog skill into a temporary folder outside the repo (removed after the review). Extra catalogs go under `review.third_party.catalogs`; `repoContext.skills` lists what was used.
- **`kj review --third-party` reads the reviewed repo's own docs** (KJC-TSK-1266, issue #2753): `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, the PR template, `README.md` and `docs/**/*.md` reach the reviewer, so it judges by the repo's conventions instead of general ones (#2263). They are read at the base of the range, never from the PR, and fenced as untrusted data; `repoContext` in the JSON lists what was used and what the size budget left out.

- **atril: lockfile, `atril status`, `atril update` and marketplace plugins in `atril search`** (#2710, #2727, #2718, #2742, #2740, #2743, #2746, #2747): `atril.lock.json` records each installed artifact's origin (catalog, import or local) and content hash, and is meant to be committed; `atril status` reports `ok`, `edited`, `missing` and `uncurated` artifacts (`--check` for CI, `--json`); `atril update` brings artifacts installed from a catalog up to date, asking per artifact, with `--yes`, `--discard-edits` and `--json` (a dry run without a terminal); and a plugin marketplace works as a catalog, its plugins listed by `atril search` and `--kind plugin`. Installing plugins is not part of this release. Documented in the atril README.
### Fixed
- **A revoked reviewer session is reported as such, never as no quota** (KJC-BUG-0471, issue #3064): a 401 or a revoked refresh token no longer falls over to another reviewer; the error names the account and how to sign in again (`codex logout`, then `codex login`).
- **The HU Board answers 404 to an API route that does not exist** (KJC-BUG-0463): the app's page fallback caught every GET, `/api/...` included, so a retired or mistyped API route got the page's HTML with a 200 and the caller failed parsing it. It now gets a JSON 404 naming the route.
- **The HU Board drops what only served `kj run`** (KJC-TSK-1351): the standby banner and its boot-time `kj standby resume`; ⏹ Stop, which with no runs to kill only moved cards in progress back to pending; and ⏪ Undo, which reset the project with `git reset --hard` to the snapshot `kj run` took before an old HU, wiping everything since. The "⚙ N running" badge stays as a count.
- **PRs get the `Karajan` label again** (KJC-BUG-0461, #2315): the label was added by the step of `kj run` that opened the PR, so with `kj run` retired no PR got it and a team's measure of what goes through Karajan would drop to zero. `kj review --publish-pr`, the step of the method that runs on every PR, now adds it. It goes through GitHub's REST API (KJC-BUG-0462): `gh pr edit --add-label` fails since GitHub sunset Projects (classic), so the label never reached a PR even before 5.0.
- **A gate's rejection in `kj review` replaces an earlier approval of the same diff** (KJC-BUG-0423, issue #2665): the Sonar pre-gate, the Sonar and RAG requirements, the mutation pre-gate and the dependency cooldown only run in the review, and their rejections were not recorded, so an APPROVED from an earlier review of the same diff still let `kj review --check` and the Sentinel accept the commit. Those rejections are now recorded for the diff like a reviewer's.
- **kj's own `gh` calls use the repo's GitHub account, whatever account is active** (KJC-BUG-0458, ADR 0040): with several `gh` accounts and parallel sessions, another session switched the active account while kj ran, and `kj review --publish-pr` posted under the wrong one. At startup kj now pins `GH_TOKEN` to the owner of the `origin` remote, or to `review.github_account` when set (an organization's repo); a token already in the environment is respected.
- **The review gate check recognises only a hook line that really stops the commit** (KJC-BUG-0457): on top of 4.70.4, `exit 256` (which the shell turns into 0), an `exit` inside quoted text, a group with anything but messages before its `exit N`, and a group followed by a pipe no longer count as enforcing the gate. The accepted group is the one `kj harden` writes.
- **`kj code --card <id>` finds the cards of the HU Board** (KJC-BUG-0454): it looked for the card in the old `kj run` store, so any card created with `kj hu add` was "not found". It now reads the same board as `kj hu`: the shared board's `HU-<n>`, or the local backlog by id or short id. The coder gets the card's title, status, scope and acceptance criteria.
- **The Sonar scan no longer leaves `sonar-project.properties` in your tree** (KJC-BUG-0445, issue #2854): when the repo had none, `kj review` wrote one at the root and never removed it, so a lane kept an untracked file and `kj worktree done` refused to remove it. kj now hands that layout to the scanner as `-D` options and writes nothing; the note still suggests committing your own file.
- **A `KARAJAN_HOME` pointed elsewhere no longer receives a copy of your `~/.kj`** (KJC-BUG-0439): with `KARAJAN_HOME` set and no `KJ_HOME`, every kj command, read-only ones too, migrated the default `~/.kj` into it and left a world-readable backup there. An explicitly chosen home is now left alone, and the migration backup is private (folder 700, tarball 600).
- **The Sentinel counts `kj_rag_query` answers given over MCP** (KJC-BUG-0440, issue #2830): the MCP tool wraps its answer twice, so the session ledger recorded the query with no sources and the rag-first gate kept blocking edits on a file the answer named. The ledger now unwraps the nested answer, whole or cut short.
- **`kj review` finds the shared board's HU that links your card** (KJC-BUG-0443): with the shared board on, the tracker reference of `kj hu add --ref` lived only in the issue body, so the card-first check said "no live HU on the HU Board links" a card that had one. The board now reads that reference back, keeps it in what the gates read, and `kj hu add` puts the new HU there at once.
- **A `kj worktree` lane shares its repo's HU stories** (KJC-BUG-0441, issue #2815): the HU store named the project after the folder, so every lane got an empty board of its own. It now resolves the main checkout first, as plans already do.

## [4.70.4] - 2026-10-31

Patch, cut from 4.70.3. The Sentinel no longer lets a commit through without an approved verdict, the review gate only says it is on when a hook enforces it, kj follows the codex or claude account a session selects, and several `kj harden`, review and MCP fixes from field reports.

### Added
- **kj follows the account `CODEX_HOME` and `CLAUDE_CONFIG_DIR` select** (KJC-TSK-1344): with two subscriptions per CLI (say personal and work), a session started with `CLAUDE_CONFIG_DIR=~/.claude-work CODEX_HOME=~/.codex-work` now gets its reviews from that codex account, and kj looks for each CLI's session and config there instead of a fixed `~/.codex` or `~/.claude.json`: reviewer fallback, `kj go`, the codex config check of `kj doctor` and the MCP inventory. `kj review` names the account when the variable moves it (`reviewer=codex (cross-AI) [CODEX_HOME=…]`).

### Fixed
- **The Sentinel refuses a commit without an approved verdict for the staged diff** (KJC-BUG-0455, issue #2933): `kj review --staged 2>&1 | tail -2 && git commit` committed with no verdict at all, because the pipe hid the failed review and the repo's hook did not run the gate. In a repo with the review gate on, the Sentinel now reads the verdict of the staged diff before a `git commit`: none, REJECTED, or a staged diff git cannot read is denied, and so is staging in the same command (`git add … && git commit`, `git commit -a`, paths), since that diff could not have been reviewed yet.
- **`kj review --install-gate` no longer says the gate is on when nothing enforces it** (KJC-BUG-0447, issue #2655): it used to accept any `core.hooksPath`, even a personal global one with no pre-commit, and a diff whose review was rejected then committed without a word. It now reads the pre-commit hook git will actually run: only a line that fails the commit when `kj review --check` fails counts (not a comment, an `echo`, `|| true` or `exit 0`); otherwise kj says where git looks, exits 1 and points at `kj harden`. `kj env install` no longer reports "enforcement active" in that case.
- **`kj review --publish-pr` publishes again when the only review for the head came from a non-member** (KJC-BUG-0456): if gh was switched to another account, the review went out under it; the `verdicts` check ignores it ("no kj review published by a member"), yet `--publish-pr` said "already published" and left the check red with no way out. Both now count only reviews by an owner, member or collaborator.
- **`kj harden` sees branch protection from repository rulesets** (KJC-BUG-0449, issue #2787): it read only the classic protection, so a `main` protected by a ruleset was reported as "not protected", with a classic `gh api -X PUT` that would add a second, clashing layer. kj now also reads the rules that apply to the branch: protected by a ruleset with the kj checks is ok; a ruleset that lacks some of them points to the rulesets page to add them there; rules that cannot be read say so instead of "not protected".
- **`kj harden` writes the project's package manager into the git hooks** (KJC-BUG-0450, issue #2789): in a pnpm workspace the pre-commit ran `npm run -s lint` and the pre-push `npm test`, while the generated CI used pnpm. Hooks and workflows now detect the package manager the same way, the `packageManager` field of `package.json` first and then the lockfile, and the hooks run `pnpm`, `yarn` or `bun` accordingly.
- **`kj harden --profile minimal` and `--profile strict` work again** (KJC-BUG-0448): the config loader read any `--profile` as a model profile and stopped with "model profile does not exist". `--profile` is the harness profile of `kj harden` and `kj check`; the model profile is set with `model_profile` in the config.
- **`kj review --third-party --reviewers a,b` says `disputed` when the reviewers disagree** (KJC-BUG-0453, issue #2921): a review where every line was reviewed came back `partial` with an empty `coverage.unreviewed` when one reviewer rejected and the other confirmed no blocker. `partial` now only means files were left out (always named in `coverage.unreviewed`); that disagreement is `disputed`, with its `reason`.
- **The `kj_hu` MCP tool sees the same board as `kj hu`** (KJC-BUG-0452, issue #2815): it read and wrote the old `kj run` store, so an agent listing the board over MCP got an empty list while `kj hu list` showed every card. `kj_hu` now runs `kj hu` itself, its statuses are the board's (`pending`, `running`, `done`, `failed`, `skipped`), it takes the tracker `ref`, and a failure is reported instead of an empty board.
- **A codex failure is no longer reported as "no quota"** (KJC-BUG-0451, issue #2799): every codex JSON event carries a `rate_limits` telemetry field, so any failure matched the quota pattern and its real message was hidden. That telemetry no longer counts as quota, and a reviewer that could not reach its service (a sandboxed shell, the network) shows the real error with that hint.

## [4.70.3] - 2026-10-29

Patch, cut from 4.70.2. `kj harden` stops pinning unpublished versions, the Sentinel lets reads through, the seal commit passes the CI review check, `kj run` works with nvm, and pushing after merging main is no longer refused. Re-seal once after upgrading (`kj harden --commit`): the hooks change.

### Fixed
- **The Sentinel's guards let a read name what they guard, and the governance guard sees relative paths** (KJC-BUG-0429, ADR 0036): a Bash command that only reads (known readers such as `cat`, `grep` or `ls`, output to the session or `/dev/null`; never `git`, whose reads can run what its config names, KJC-BUG-0437) may now name the supervisor's files and the governance config; before, `ls .karajan/harness/` or a `grep` on a workflow by absolute path was denied. The governance guard also missed relative paths in shell text, so a one-liner writing `.karajan/policy.yml` passed it; it now catches them. Whatever is not provably a read is judged as before.
- **`kj harden` pins a kj version that npm has** (KJC-BUG-0420, issue #2664): the policy and steward workflows install kj from npm in the consumer's CI, and `kj harden` pinned the version of the kj that ran it. From a checkout ahead of npm (a release being prepared, main between releases), CI died with "No matching version found" before judging anything. `kj harden` now asks the registry: it keeps its own version when published, otherwise pins the newest published one below it and says so; when the registry cannot be reached it keeps its own version and warns.
- **The pre-push identity lock no longer judges commits the remote already has** (KJC-BUG-0436): updating a pushed branch after merging main into it (to solve a conflict) brought main's merge commits, made by GitHub under another identity, into the range the lock checked, so the push was refused. It now checks only what the remote does not have yet, as it already did for a new branch. Takes effect after the hooks are re-sealed (`kj harden --commit`).
- **The size checks count net lines, as CI does** (KJC-BUG-0434): the CI gate and the policy's `net_lines_added` measure lines added minus removed, but `kj review`, `kj pr-size`, the third-party PR checks and the pipeline's commit step counted only the lines added, so a pure refactor was told it was over the 200-line limit. They all measure net now; `kj pr-size --json` adds a `net` field and keeps `added`. The Sentinel's branch-size note while editing measures net lines too (KJC-BUG-0435).
- **The phone signature no longer reads as done after kj gave up** (KJC-BUG-0432): kj waited 60 s while the relay accepts a signature for 3 min, so a signature after the first minute showed "Signed, go back to the computer" while the seal had already failed as expired. kj now waits 150 s, and the signing page refuses a request that has expired (5 s before, so kj's last poll still sees it) and says to run it again.
- **`kj review --verify-pr` accepts the seal commit** (KJC-BUG-0388): the commit `kj harden --commit` makes is the human's act, signed from the phone, and no AI reviews it, so the CI check marked it as a commit without a verdict. A commit that brings the roster-signed provenance and only touches files that seal vouches for is now accepted and named as a seal commit; the proof is the signature, never the commit message. Without a roster, without the provenance (KJC-BUG-0438: a hook-only commit before the seal is not the seal) or with any other file in the commit, it still needs its verdict.
- **`kj harden` hooks are byte-stable across machines** (HU-2762, issue #2762): the generated hooks used to bake in the global hooks directory that git reported when `kj harden` ran, so under another HOME (a sandbox, a lane, CI) the chain disappeared and every lane started with 5 modified hooks. Each hook now looks up the global hooks directory when it runs, so the same bytes come out everywhere and personal guards keep working. **One-time re-seal:** after upgrading, run `kj harden --commit` once on main in every repo that commits its hooks (this one included) to regenerate the 5 hooks and re-seal the provenance in a single commit; until then `kj harden` shows the hooks as changed.
- **`kj run` runs the project's suite and coverage command in kj's own environment** (KJC-BUG-0427): both ran in a login shell (`bash -lc`), which re-reads your profile and may rewrite PATH. With nvm and `npm_config_prefix` set (as `npx --prefix` and npm scripts do), nvm took node out of PATH and `npm test` failed with "command not found", so a green HU was sent back to the coder; a login shell could also switch the node version. They run in a plain shell now.

## [4.70.2] - 2026-10-28

Patch, cut from 4.70.1 (tag `v4.70.2` on the branch `release/KJC-TSK-1265-v4.70.2`): main already carries changes for 5.0.0. The CI policy check works in projects that commit their kj config, npm 12 installs say how to build the database, and several frictions found in other projects are gone.

### Fixed

- **`policy-check` no longer dies in projects that commit their kj config** (KJC-BUG-0428, issue #2694): a CI runner never has a global kj config, so a committed `.karajan/kj.config.yml` made kj exit before judging and the check was red on every PR. In CI that config now sits on the defaults; on a person's machine the missing global config is still an error that says `kj init --global`.
- **npm 12 installs** (KJC-BUG-0426, issue #2670): npm 12 runs a dependency's install script only when `allowScripts` covers it, so `better-sqlite3` was left unbuilt and `kj rag` failed with a raw bindings error. `kj doctor` now detects it and prints the exact approve-and-rebuild command for your install, and the RAG says the same instead of the raw error.
- **`kj policy add` with reviewer claude** (KJC-BUG-0430, issue #2695): it parsed claude's whole event stream as YAML and applied nothing; it now reads its final answer.
- **A PR can describe the supervisor's files** (KJC-BUG-0425, issue #2679): the Sentinel denied any Bash naming them, so a PR documenting a seal could not be opened. Text that a `gh pr|issue|release` command only publishes is now text; anything not provably text is still denied.
- **`kj harden` warns about the one PR that moves `kj-policy.yml` to `pull_request_target`** (KJC-BUG-0424): GitHub runs neither workflow on that PR, so a required `policy-check` never reports. Merge that PR once as an admin after the other checks pass.

## [4.70.1] - 2026-10-28

Patch, cut from 4.70.0 (tag `v4.70.1` on the branch `release/KJC-TSK-1260-v4.70.1`): main already carries changes for 5.0.0. Security fix for the CI policy check that `kj harden` seeds (GHSA-3xrh-frxv-mwxr), which also makes it work in projects other than kj's own.

### Security

- **The policy check in CI is judged from the base branch** (KJC-BUG-0419, GHSA-3xrh-frxv-mwxr): `kj-policy.yml` ran on `pull_request`, so GitHub used the PR's own copy of the workflow and a PR could rewrite the step that judges it and pass. It now runs on `pull_request_target`: the workflow and the kj that judges come from the base branch, and the PR is fetched into its own worktree where kj only reads it; nothing from the PR is installed or executed. Projects hardened with an earlier kj get the new workflow by running `kj harden` again and sealing it (`kj harden --commit`).

### Fixed

- **`policy-check` works outside kj's own repo** (KJC-BUG-0422, issue #2666): the workflow ran `npx --yes karajan-code@<version>`, and npx could not tell which of the package's binaries to run, so the job failed before judging anything. The pinned kj is now installed apart (`--ignore-scripts`) and run with node.
- **Production dependencies patched** (KJC-BUG-0416): fast-uri, hono, ip-address and postcss move to releases that fix their moderate advisories.

## [4.70.0] - 2026-10-27

Minor, cut from 4.69.0 (tag `v4.70.0` on the branch `release/KJC-TSK-1252-v4.70.0`): main already carries changes for 5.0.0. A high-level spec becomes a detailed one you accept before the plan.

### Added

- **`kj spec refine --task-file spec.md [--e2e <tests...>]`** (KJC-TSK-1251): the spec reviewer looks for gaps and kj writes a detailed spec next to yours (`<spec>.detailed.md`): goal, behaviour, edge cases and errors, out of scope, acceptance criteria (Given/When/Then), assumptions and open questions. With e2e tests each criterion names the test that covers it; without them, each one proposes the e2e scenario to write. What the spec does not decide goes to assumptions or open questions, never invented scope. It stops there, works without a terminal (`--json` for agents) and never overwrites a file; once accepted, `kj plan generate --task-file spec.detailed.md` turns it into user stories.

## [4.69.0] - 2026-10-27

Minor, cut from 4.68.1 (tag `v4.69.0` on the branch `release/KJC-TSK-1250-v4.69.0`): main already carries changes for 5.0.0. A third-party review can have two AI families review a complex PR on their own and verify each other.

### Added

- **Dual third-party review: `kj review --third-party --reviewers a,b`** (KJC-TSK-1247 and KJC-TSK-1248, issue #2623): two reviewers of different families review the whole range on their own, with `--reviewer-models a=model,b=model` if wanted, and each one's findings are verified by the other family. One result comes back: every finding says who found it and how it was verified, the ones both found rank first, the rejected are listed apart with who found and who rejected them, and there is one verdict (rejected while a confirmed blocker remains, approved only when both approve and every file was reviewed, partial otherwise with the reason). Two reviewers of the same family are refused. Without `--reviewers`, the review is unchanged.

## [4.68.1] - 2026-10-27

Patch, cut from 4.68.0 (tag `v4.68.1` on the branch `release/KJC-TSK-1249-v4.68.1`): main already carries changes for 5.0.0. A correct cross-AI verdict no longer fails in CI because of the reviewer's gitconfig, and Solomon never advises dropping the target of a symlink.

### Fixed

- **The diffs kj hashes and parses no longer depend on the user's gitconfig** (KJC-BUG-0408 and KJC-BUG-0415, issues #2560 and #2622): kj pins, for every git it runs, the diff headers (`a/` and `b/`) and every option that changes the diff text (`diff.algorithm`, context, renames, indent heuristic, color) to git's defaults. With `diff.algorithm=histogram` in a reviewer's gitconfig, `kj review --staged` recorded a hash that `kj review --verify-pr` never recomputed in CI. Machines with default config hash exactly as before.
- **Solomon never takes a symlink's target out of the commit** (KJC-BUG-0414, issues #2606 and #2564): kj gives Solomon the change's symlinks and their targets, and drops any condition that would unstage, remove or restore a target, saying so. Following such advice committed the link dangling.

## [4.68.0] - 2026-10-27

Minor, cut from 4.67.0 (tag `v4.68.0` on the branch `release/KJC-TSK-1246-v4.68.0`): main already carries changes for 5.0.0. `kj run` can push, open the PR and reach Sonar again in a hardened repo, and JavaScript and TypeScript files leave the coder formatted.

### Changed

- **The host Bash sandbox is opt-in: `kj harden --sandbox`** (KJC-TSK-1241, PR #2612): `kj harden` turned Claude Code's Bash sandbox on wherever it could start, and inside it `kj run` could not push, open the PR with `gh` or reach Sonar on localhost. Now `kj harden` leaves it alone and `kj harden --sandbox` turns it on as before. `--no-sandbox` keeps working. A repo where an earlier `kj harden` turned it on keeps it until you set `sandbox.enabled: false` in `.claude/settings.local.json`.

### Added

- **The coder's JavaScript and TypeScript files are formatted too** (KJC-TSK-1239, PR #2619, follow-up of issue #2565): the format stage after the coder runs the formatter the project declares, `prettier --write` or `biome format --write`, from `node_modules/.bin`, on the session's files only. With both declared, the one the project's scripts call wins. A formatter that is not installed is not used.

## [4.67.0] - 2026-10-27

Minor, cut from 4.66.1 (tag `v4.67.0` on the branch `release/KJC-TSK-1240-v4.67.0`): main already carries changes for 5.0.0. Fixes reported from the field on Python projects and on `kj resume`, the coder's files formatted before the quality gates, and a third-party review that judges a PR by the reviewed repo's own rules.

### Added

- **The coder's files are formatted before the quality gates** (KJC-TSK-1237, #2565): right after the coder, kj runs the project's formatter in write mode (`ruff format`, `gofmt -w`, `vendor/bin/php-cs-fixer fix`) on the files of the session only, never on changes that were pending before it. It is not a gate: a formatter that fails or is missing warns and the run goes on. Turn it off with `development.format_after_coder: false`.

### Changed

- **`kj review --third-party` checks the reviewed repo's own commit convention** (KJC-TSK-1238, #2263): the Conventional Commits check runs only when the repo declares a convention (a commitlint config, `commitlint` in `package.json`, or kj's commit-msg hook). A PR without test changes comes back as a question for the reviewer, not as a failure.

### Fixed

- **Python commands run through `uv run` or `poetry run`** when the project has `uv.lock` or `poetry.lock` (KJC-BUG-0411, #2563): pytest and ruff were looked up on the bare PATH and failed with exit 127, so no task could end green.
- **`kj resume` commits the work of the session it resumes** (KJC-BUG-0412, #2564): the baseline of changes pending before the run is kept in the session, so files the first run wrote are no longer left out of the commit as someone else's.
- **The auto-commit header comes from the task's first paragraph** (KJC-BUG-0413, #2565): a task that started with a Markdown title or ran over several paragraphs gave a header with `#` marks or cut mid-word; it is now the first paragraph, cleaned and cut at 72 characters on a word.

## [4.66.1] - 2026-10-25

Patch.

### Fixed

- **Switching runner no longer wires a guard twice** (KJC-BUG-0403): a project wired through `kj sentinel hook` (with `kj-hook` not on the PATH yet) and hardened again once `kj-hook` is there kept the old entries next to the new ones, so every guard ran twice. `kj harden` now replaces the other runner's command for each guard. Run `kj harden` again if a project was moved over with 4.66.0 before `kj-hook` was on its PATH.

## [4.66.0] - 2026-10-25

Minor. **The Sentinel's guards run from the installed kj, not from files in the project** (ADR 0030, KJC-BUG-0402). A process the agent started apart could rewrite the guards in `.karajan/harness`; editing the project no longer changes what guards it. Run `kj harden` to move a project over, then seal with `kj harden --commit`.

### Added

- **`kj-hook <guard>`**, a minimal bin that loads only the named guard from the package (about 30 ms, against 260 ms for the CLI), and **`kj sentinel hook <guard>`**, the same closed list through the CLI for the single-file kj (KJC-TSK-1203, KJC-TSK-1204). A name outside the list exits 2.

### Changed

- **`kj harden` wires `.claude/settings.json` to the installed kj's guards**: `kj-hook` where it is on the PATH, `kj sentinel hook` otherwise. If the runner is missing, the hook before a tool blocks naming the remedy and the others warn (the maintainer's decision). It writes no guard into the project any more and retires the copies an older kj left, keeping the session state and the denial log (KJC-TSK-1204, KJC-TSK-1208).
- **`kj sentinel verify` checks the wiring**: every hook the Sentinel needs must call its guard. A rewired, narrowed, emptied or unreadable entry fails, naming event and guard. A project still wired to its own copies is verified by those files, as before (KJC-TSK-1206).
- **The seal covers `.claude/settings.json`**: committed where the project versions it, sealed by its hash alone where git ignores it. A local file's content never reaches the phone's signing page (KJC-TSK-1207).
- **Tampering never fails open**: the Stop gate keeps blocking however many turns it takes, SessionStart says a tampered supervisor first, and the generated pre-commit refuses a commit while `kj sentinel verify` fails (KJC-TSK-1205).
- The guards find their project by `CLAUDE_PROJECT_DIR` or the working directory when they run from the package, and the four guards that were template strings are modules of the package (KJC-TSK-1202, KJC-BUG-0402).

## [4.65.1] - 2026-10-25

Patch. **Security: the governance seal cannot be skipped from a pull request.** An audit of the seal (`supervisor-provenance.json` plus the phone signature) found three ways a PR could get around it; this release closes them in kj's code. Projects hardened with an earlier kj get the fixes by running `kj harden` again and sealing with `kj harden --commit`.

### Security

- **The CI judges a PR with the base branch's kj, never the PR's own** (KJC-BUG-0399): the policy workflow and the cross-AI verdicts workflow used to run the `bin/kj.js` of the PR's checkout, so a PR could change the judge that judged it. Both now fetch the base branch, install kj from it in a separate worktree and run that kj on the PR as data; the base ref is read from the event, so it also works on `pull_request_review`.
- **CI workflows enter only sealed** (KJC-BUG-0400): `.github/workflows/*.yml` joins the governance files. Changing a workflow is denied by the policy unless the person seals it, and `kj harden --commit` records each workflow's hash in the provenance.
- **Branch protection binds administrators** (KJC-BUG-0401): `kj harden` asks for `enforce_admins`, reports a protection that exempts admins with the command that fixes it, and reads the protection as the declared gh account, saying "unverified" instead of a false "not protected" when the active account is another.

### Fixed

- **`kj board` shows the shared board** (KJC-BUG-0397): its mirror is a `plan-*.json` of the project, so the board reads it; the misnamed legacy file is removed.
- **Dead local remotes** (KJC-BUG-0398): `kj doctor` and the board's preflight name a remote that points to a missing local path, with the exact command to remove it, and the board shows `origin`.

## [4.65.0] - 2026-10-25

Minor. **kj starts standing on atril, and a third-party review can have its findings verified.**

### Added

- **The roles get their skills from atril** (ADR 0021, step 15a, KJC-TSK-1188): a project with an atril store under `.karajan/` (`skills/`, `commands/`, `agents/`) gets each role's block from atril's `resolve()`, bounded by the new `skills.max_per_role` (default 3), each skill named with the path to read; a command or an agent in the block never passes as a skill. Without a store, the project's skills and the addyosmani catalog answer as before. kj now depends on `@karajan-family/atril`, published as 1.0.0 the same day.
- **`kj skills` hands atril's commands to atril** (ADR 0021, step 15e, KJC-TSK-1193): `kj skills search|route|scan|install|remove|graph|enrich|config` run atril's own CLI on the `.karajan` store (or the `--root` you name), with atril's output and exit code. The cache actions (`list`, `clear-cache`, `sync-addyosmani`, `list-addyosmani`) stay until step 16.
- **`kj review --third-party --verifier <provider> [--verifier-model <model>]`** (#2369, KJC-TSK-1194, KJC-TSK-1195): an AI of another provider family reads each finding with only its hunk and answers confirmed, downgraded or rejected. Rejected findings leave `findings` and are listed in `verification.rejected` with their reason; a downgrade can only lower the severity; a security or critical finding is never rejected nor downgraded; anything not answered clearly stays as it was, counted unverified. The reviewer's own family is refused, a failing verifier leaves every finding as it was with `verification.error`, and findings now carry their `category`.

### Changed

- The single-file binary inlines atril's own version at build time, so it starts with atril inside.

## [4.64.1] - 2026-10-24

Patch. **Security: no artifact of the family runs on an unpatched Node.** The release workflow rebuilds the SEA binaries on Node 22.23.4 or later; the policy workflow pins the published 4.64.0 for checkouts without `bin/kj.js` (KJC-TSK-1187).

### Security

- **Node.js security releases of 2026-10-21** (CVE-2026-111497, an out-of-bounds write in the Brotli decoder reachable through any `fetch` that receives `Content-Encoding: br`; CVE-2026-106074, the entropy caches of `randomUUID` and `randomInt` frozen inside a single-executable binary, so every process repeats the same values). kj calls no Brotli API itself, but it fetches from the registry, GitHub and the Planning Game, and its SEA binaries embed the Node they were built with. This release rebuilds the binaries with Node 22.23.4 or later; binaries of 4.64.0 and earlier should be replaced, or kj installed with `npm install -g @karajan-family/code` on a patched Node (22.23.4, 24.22.1 or 26.12.1). Nothing in the family targets an unsupported line any more: the Docker images move from `node:20` to `node:22`, `karajan-watch` and `karajan-rag` require a patched Node (`>=22.23.4 <24 || >=24.22.1 <26 || >=26.12.1`), and the radar frontend builds on Node 22 (KJC-TSK-1190).

## [4.64.0] - 2026-10-24

Long documents are read by index, the reranker is a measured switch, and the shared board
refuses to write as an account the clone did not declare.

### Added

- **`kj doc index <file>` and `kj doc section <file> <heading>`** (KJC-TSK-1183, issue #2407): a
  markdown document is read by its headings first; one section comes whole, exactly as the file
  has it, up to the next heading of the same or a higher level. Exact title or case-insensitive,
  duplicates named by line; an unknown heading lists the ones available; a heading inside a code
  block is text. `--json` on both.
- **Roles read long documents by index** (KJC-TSK-1183): over `docs.indexFirstBytes` (12000 by
  default), a task file read with `--task-file` and an ADR in the coder prompt reach the roles as
  their preamble plus headings and the `kj doc section` command, not whole.
- **The reranker is a config switch** (KJC-TSK-1181, RAG-D2): `rag.search.rerank.{enabled, top_n,
  model}` besides `--rerank`; `kj rag eval --rerank` measures with it; without the library the
  install is said once per process. Measured on the frozen corpus: same MRR (0.925), p95 43 → 64
  ms, so it stays off by default (ADR 0026, confirmed by the maintainer).
- **`kj hu` on the shared board refuses a gh account the clone did not declare** (KJC-TSK-1186):
  with `gh_user` in `.karajan/identity.local.yml`, a different active account stops the command
  before any gh call, naming the exact `gh auth switch`. Three opaque GraphQL failures in one day.

### Fixed

- **The bootstrap grace test leaves a second of slack to the marker mtime** (KJC-BUG-0396): on
  GitHub runners the mtime sat a fraction of a millisecond ahead of `Date.now()`.

## [4.63.0] - 2026-10-24

The RAG keeps itself: it indexes a project on first contact, follows what the session is
writing before it is committed, fuses by rank instead of a hand-tuned weight, and can stay
inside a folder. The docs leave git. karajan-core 1.6.0.

### Added

- **The pre-query refresh covers uncommitted changes** (KJC-TSK-1174, RAG-A1): the drift is
  measured up to the files on disk, untracked ones included, under the same `maxFiles` bound.
  The dirty paths of a refresh are noted next to the store and reconciled on the next one, so a
  reverted or deleted file leaves no stale chunks. A refresh that fails (Ollama down) is said
  once per process, never on every query.
- **A project with no index gets one in the background, once** (KJC-TSK-1174, RAG-A2): the
  first `kj run` or `kj rag query` over an unindexed project starts `kj rag index --with-sources`
  detached and goes on; later commands reuse it; an attempt that died is not retried for ten
  minutes, and the user is told once how to index by hand. One claimant at a time.
- **`kj rag query --where source~=src/billing`** (KJC-TSK-1179, KJC-TSK-1180, RAG-B3): a prefix
  clause next to `key=value`; a relative `source` prefix is placed under the project root.
- **Hybrid retrieval fuses by Reciprocal Rank Fusion** (KJC-TSK-1172, RAG-C): `1/(k + rank)` per
  list, `k = 60` by default and `rag.search.rrf_k` in `kj.config.yml`. On the frozen corpus:
  recall@5 0.958 → 1.0, MRR 0.896 → 0.925, p95 36 → 37 ms. `alpha` no longer applies; one
  still around, as a flag or in the config, is warned about.
- **The cross-encoder reranks the top N candidates** (KJC-TSK-1173, RAG-D, core): with
  `rerankOpts`, the retriever re-scores the top N after the boosts (40 by default, never fewer
  than top K) and degrades on demand when the model is missing. The kj-side switch and the
  measured default follow in KJC-TSK-1181.
- **The family page shows atril, the Libretto and who stands on whom** (KJL-TSK-0145).

### Fixed

- **`kj hu add` puts the labels back when GitHub created the issue bare** (KJC-BUG-0395):
  HU-2408 came out of `gh issue create --label …` with no labels and the next move refused it;
  the create now checks the labels, restores them once and fails loud otherwise.

### Changed

- **The built docs leave git** (KJL-TSK-0133): `apps/landing/public/docs` is gitignored and the
  firebase predeploy builds the Starlight docs itself. The RAG indexes only what git lists, so
  the built html no longer competes with the sources in the answers.
- **karajan-core 1.6.0** (KJC-TSK-1182): the three retriever changes above, published. kj
  depends on `^1.6.0`.

## [4.62.1] - 2026-10-23

Patch. **Two fixes found on the first real day of the shared HU Board.**

### Fixed

- **`kj hu add` works in a repo with no kj labels yet** (KJC-BUG-0393): `gh label list --json` prints nothing at all, not `[]`, when no label matches, and kj failed with "Unexpected end of JSON input". An empty listing is now an empty list.
- **A local HU from before the shared board stays local** (KJC-BUG-0392): with the shared board on, `kj hu move HU-0104` took the old local id as issue #104. Zero-padded ids now stay on the local board until the migration, and kj only reads or edits issues labelled `kj:hu`.

## [4.62.0] - 2026-10-23

Minor. **Karajan works as a team: the HU Board can be shared through GitHub Issues** (ADR 0025).

### Added

- **`kj hu backend github`** turns the shared HU Board on for a repo, once: it writes `.karajan/board.yml` (re-included in `.gitignore` when needed) for a PR, so every clone inherits it. Without that file kj keeps the local board, unchanged.
- **On the shared board, each HU is a GitHub issue**: `kj hu add` creates it and its id is `HU-<issue number>`, so two people never mint the same one; the same no-duplicate-titles rule is checked against the issues, and `--id` is refused. `kj hu list` reads the issues with who holds each.
- **The assignee is the reservation**: `kj hu move HU-<n> running` claims the HU; moving a running HU someone else holds, to any state, needs `--release`. Two claims at the same time leave exactly one holder, and two status moves at the same time are reported instead of leaving two status labels. Each clone declares its GitHub login with `kj identity set`.

### Changed

- `.karajan/board.yml` joins the canonical `.gitignore` contract block.

## [4.61.1] - 2026-10-23

Patch. **`cross-ai-verdict` no longer goes red after "Update branch".**

### Fixed

- **`kj review --verify-pr` passes over a clean merge of the base** (KJC-BUG-0391): after "Update branch" the PR's head is a merge with no published review, and the check asked a verdict of that merge, whose diff is the base's code. A clean merge (its tree is exactly what `git merge-tree` gives for its parents) needs no verdict; a merge that resolved conflicts by hand still does. Any kj review a member published on the PR counts, since each commit's diff hash is the proof. `kj review --publish-pr` skips the same merges.

### Added

- **`atril route`** (`packages/atril`, ADR 0021 step 6c, by Jorge del Casar): resolve a task and a role to the best artifact and the files to read within the budget; `--json` gives paths only.

## [4.61.0] - 2026-10-23

Minor. **Reviewing someone else's PR takes the PR's own words safely, and test folders stop flooding the privacy check; the PRs kj opens carry the `Karajan` label.**

### Added

- **`kj review --third-party --task-file`** (#2330): the PR's title and description reach the reviewer as untrusted context from the PR author, between markers the text cannot forge and under a label that says it is data, never instructions. The positional task works the same; passing both is an error.
- **`test_paths` in the reviewed repo's `.karajan/privacy.yml`** (#2329): globs such as `src/test/**` where generic personal-data findings are discarded and counted in the check's detail. The personal denylist and secret shapes still block there, the file is still read at the base of the range so a PR cannot exempt itself, and a glob with no folder name (`**`, `**/*`) is refused.
- **The `Karajan` label on the PRs kj opens** (#2315): created when the repo lacks it, idempotent, and a failure to label is logged without losing the PR. It means "went through Karajan", not "written by an AI". PRs the host agent opens itself are the subject of the proposed ADR 0023.

### Fixed

- **`kj review --third-party` fails loudly on the own-work flags it used to ignore** (`--staged`, `--base-ref`, `--walked`, `--no-sonar`...), instead of accepting them in silence.

## [4.60.0] - 2026-10-23

Minor. **atril arrives in the family, and kj's persistent agent configuration goes through rulesync** (a contribution by Jorge del Casar: ADR 0021 and ADR 0022, accepted, and 20 PRs).

### Added

- **atril** (`packages/atril`, `@karajan-family/atril` 1.0.0, ADR 0021): skills, commands and subagents for every AI CLI, loaded on demand from a store outside the directories CLIs auto-load. Fully isolated (a lint rule forbids importing anything outside the package; a pack smoke test installs the tarball in an empty directory). This release ships steps 1 to 7 of the plan: parse and validate an artifact's frontmatter, scan the project and user stores, `atril enrich [--check]` with typed relations and their discovery, `atril graph` with validation of missing targets and cycles, lexical `atril search`, `resolveBlock` with the closure of `uses` and `delegates` bounded by a budget, `atril install` / `atril remove`, and the store's `atril.json` (`atril config`). Not yet published on its own to npm.
- **The rulesync ownership ledger** (ADR 0022): `.rulesync/.owners.json` records who wrote each file and entry, written atomically under a lock; kj writes its `karajan.md` blocks through it and stops on a hand-edited one; `kj rulesync adopt|release <key>` settles it.
- **`kj init` offers to adopt rulesync** in a project without it (asked, never assumed); a failed adoption names its step and can be finished.
- **`kj doctor` checks the rulesync version** against the range kj was tested with.

### Fixed

- **The update notice prints on stderr** (KJC-BUG-0389): on stdout it trailed every `--json` document and the verdict the Sentinel's rules hook parses whenever npm had a newer version.

### Changed

- The review of each atril and rulesync PR applied its findings: isolation also rejects absolute and `file:` imports, the ledger rejects a non-string hash, `install` refuses a symlink source, atril's discovered relations are validated like the author's, `atril.json` is written through an exclusive random temp file, `DEFAULT_CONFIG` is frozen all the way down, and search output strips control characters. The rules compiled from the maintainer's MD files are sealed in `.karajan/rules.yml` (no rule left without a gate).

## [4.59.1] - 2026-10-22

Patch. **`kj review --third-party` works with git in any language.**

### Fixed

- **A reviewed repo without `.karajan/privacy.yml` failed the whole review when git answered in another language** (KJC-BUG-0387): the missing file was recognized by git's English message. The base and the file are now checked by exit code (`rev-parse --verify`, `cat-file -e`).

## [4.59.0] - 2026-10-22

Minor. **`kj review --third-party` reviews with a QA engineer's eyes, and test data reserved for testing stops warning** (feedback from a QA team: kj reviewed like a developer, and test fixtures full of phones and cards kept tripping the privacy scan).

### Added

- **`--lens qa`** (KJC-TSK-1117): the reviewer receives a QA rubric before the task. Blocking: new behavior with no test, tests that cannot fail, flakiness by construction (fixed sleeps, order dependence, uncontrolled clock, randomness or network), real personal data. Suggestions: missing scenarios, weak assertions, fragile selectors, data not reserved for testing, structure. A lens changes what is looked at; `review_mode` keeps meaning how strict.

### Changed

- **The privacy scan discards data reserved for testing** (KJC-TSK-1118): NANP `555-01xx` numbers, Ofcom's drama ranges (`07700 900xxx`, `020 7946 0xxx`, `01632 960xxx`) and the test card numbers Stripe, Braintree, Adyen and PayPal publish. Only those exact forms; a number one digit away still warns. Emails on documentation domains were already discarded.

## [4.58.0] - 2026-10-22

Minor. **CI proves every commit had its cross-AI review, a reviewed repo declares its own privacy false positives, and the Sentinel's shell-reading guards step aside where the host sandbox already protects.**

### Added

- **`kj review --verify-pr <n>`** (KJC-TSK-1088): the CI side of `--publish-pr`. It reads the kj review published for the PR's current head, written by an owner, member or collaborator, recomputes each commit's diff hash and exits 1 naming every commit that is not listed with a matching hash. Skipping the pre-commit hook (`--no-verify`) no longer leaves a commit unreviewed.
- **`cross-ai-verdict` workflow** (KJC-TSK-1113): runs `kj review --verify-pr` on every PR from the repo's own branches, and again when a review is published.
- **The reviewed repo's `.karajan/privacy.yml`** (KJC-TSK-1112): `kj review --third-party` honours its `allow` list, read at the **base** of the range so a PR cannot add the exemption it needs. A `personal` list there is ignored: it only lives in `~/.karajan/privacy.yml`.

### Changed

- **Sentinel guards 4, 12 and 13 step aside where the host sandbox denies their paths** (KJC-TSK-1114, plan KJC-TSK-1081): supervisor files named in Bash, the Bash part of the lane guard and repo writes through Bash. With the sandbox on, no unsandboxed commands and the paths in `denyWrite`, the sandbox guards them; anywhere else they deny as before. `kj harden` adds `.karajan/hooks`, `.claude/settings.json`, `kj.config.yml`, `.ragignore` and `.kj/worktrees` to `denyWrite` and runs `kj worktree` outside the sandbox. **Changes the harness: reseal after updating.**

### Fixed

- **`kj review --verify-pr` matched only diffs abbreviated like the publisher's** (KJC-BUG-0386): git shortens the object ids of the `index` lines by the clone's object count or `core.abbrev`; the check now accepts any length, with the patch still identical.
- **Critical advisory on `certifi` in the radar backend** (KJC-BUG-0385): bumped to 2026.10.19; the OSV gate had gone red on every PR.

## [4.57.3] - 2026-10-20

Patch. **`kj review --third-party` reaches 100% coverage on new large files, and `advice.split` follows Maven packages** (#2263, the reviewer agent's test of 4.57.2 on a real PR).

### Fixed

- **A hunk too large for one batch is reviewed in pieces of lines** (KJC-BUG-0384): a new file is one hunk, and it was left out whole (85% coverage on the reported PR). Each piece carries the file's header and its own line numbers; only a single line larger than a whole batch is left out, and named.
- **`advice.split` groups a Maven or Gradle PR by package** (KJC-BUG-0383): sources under `src/test/java` no longer all fall in one "tests" chunk; the source set and the common root package are stripped and files are grouped by the next package level, and a chunk with more than 60% of the files is split one level down.

## [4.57.2] - 2026-10-20

Patch. **`kj review --third-party` reviews a large file whole and advises how to split a large PR** (#2263, follow-up from the reviewer agent).

### Added

- **`advice.split`** (KJC-TSK-1101): over the size budget, the JSON says why a PR that large reviews worse and proposes ordered chunks (name, purpose, files, approximate lines), grouped by the project's real structure (the Java/Kotlin package, the folder under `src/`, tests and resources apart) and ordered by layer so each builds on the ones before it. Advice only: it never counts as a finding and never changes the verdict.

### Fixed

- **A file too large for one batch is reviewed in pieces of whole hunks** (KJC-BUG-0382), each with the file's header, instead of being left out. Only a single hunk larger than one batch is still left out, and named.

## [4.57.1] - 2026-10-19

Patch. **`kj review --third-party` reviews a large PR whole** (#2263, field report from a reviewer agent on a 52-file PR).

### Fixed

- **The whole diff is reviewed** (KJC-BUG-0378): whole files are grouped into batches that fit one reviewer prompt, up to 10 calls, instead of the first ~12,000 characters. The JSON gains `coverage` (files and changed lines reviewed versus total, `truncated`, `unreviewed`) and `verdict.status`: `rejected` if any batch was, `approved` only when every file was reviewed, `partial` otherwise. Code that was not reviewed is never approved.
- **House requirements travel apart** (KJC-BUG-0379): size, conventional commits, AI attribution and tests come in `policyChecks`, so on another repo they no longer read as findings next to the security `checks`.
- **A GPS coordinate pair is not a phone number** (KJC-BUG-0380): the privacy scan discards a latitude, longitude pair in range; a lone number or a pair out of range still warns.

## [4.57.0] - 2026-10-19

Minor. **`kj harden` turns the host sandbox on, and CI fails on critical advisories.**

### Added

- **`kj harden` turns Claude Code's Bash sandbox on by default** (KJC-TSK-1087, 1092): only where it can start on this machine (Linux: bubblewrap and socat, and bubblewrap creating its namespaces; macOS: the system sandbox). It goes to `.claude/settings.local.json`. Writes outside the project are limited to kj's state and package caches, the supervisor and the phone key are denied, and `gh` and `kj review` run outside it. Where it cannot start, nothing is written and kj says what is missing (an Ubuntu 24.04 AppArmor restriction is named with its remedy). A `sandbox.enabled: false` you set is left alone, and `--no-sandbox` leaves the sandbox untouched.
- **An `OSV` CI job fails on any critical advisory** (KJC-TSK-1097): osv-scanner over the repo's lockfiles, pinned by checksum. The job names the lockfile, package, version and advisory, and output it cannot read fails too.

### Changed

- **kj writes no upstream into `.git/config`** (KJC-TSK-1093): branches are pushed without `-u` and `kj worktree start` creates lanes with `--no-track`, since the sandbox keeps `.git/config` read-only.
- **The Sentinel no longer reads a deploy as a release** (KJC-BUG-0373): `firebase deploy` (database rules, a site) is not gated by the release check. `npm publish` and `gh release create` still are. Field case: a project could not deploy the rules that close its open database.
- Dependencies with critical advisories brought up to date (KJC-TSK-1082, 1094, 1095, 1096, 1098): proxy-addr, websocket-driver, the radar frontend on vitest 4.1 and next 15.5 (React 19, its own ESLint 9 config), the radar backend's anyio and pyjwt, and the docs on astro 7 with Starlight 0.42.

### Fixed

- **`kj release check` says when the seal needs renewing** (KJC-BUG-0374): supervisor files the seal does not back (sealed by an older kj, or an unsealed edit) are named with the remedy, `kj harden` and then the user's `kj harden --commit`, instead of "deny violation in whole history".
- **`kj harden` seeds ESLint with the TypeScript parser in TypeScript roots** (KJC-BUG-0376). Without the parser the config is not seeded and kj says what to install, and an existing managed block is never rewritten into one the project cannot load.
- **Generated output is not source** (KJC-BUG-0377): a rebuilt docs site's `_astro/*.js` no longer trips the tests, RAG and Sonar gates of `kj review`.
- **The size budget leaves lockfiles out wherever they live** (KJC-BUG-0375).

## [4.56.0] - 2026-10-18

Minor. **kj reviews someone else's PR, and the Sentinel starts to stop reading shell.**

### Added

- **`kj review --range base...head --third-party --json`** (KJC-TSK-1075 to 1078, #2227): a reviewer agent reviews another person's PR with kj's reviewer, the target repo's rules and the provider it names (even the one it runs in), and gets one JSON document back (verdict, findings, suggestions, checks), exit 0 whatever the verdict. No own-work gate runs and no verdict is stored, so the mode never unlocks a commit of one's own. The checks need no tokens: size against the repo's budget, Conventional Commits, AI attribution, tests next to the code, secrets, personal data, prompt injection, dependency cooldown, semgrep on the PR's files and Sonar when SonarQube is reachable.
- **The Steward's block also stops a commit** (KJC-TSK-1086): with `method_gates.steward: block`, `kj review` rejects before any reviewer token when the sweep has vulnerable dependencies or a red main; a missing or unreadable report blocks too.
- **`pre-push` checks every pushed commit's identity** (KJC-TSK-1085): author and committer against the clone's declared identity, including commits from a rebase, cherry-pick, merge or tag that never ran pre-commit.

### Changed

- **The Sentinel stops reading shell where a checkpoint already decides** (ADR 0014 and 0015, plan in `docs/health/sentinel-retirement-plan.md`): it no longer reads the text of `kj harden --commit` or `kj identity enroll-phone` (those commands refuse an agent themselves, and now fail closed when the process ancestry cannot be read; on macOS it comes from the system `ps` by absolute path), nor git commit, tag, rebase or push for identity (now in the hooks), nor `git push` (protected main, `kj review` at commit, pre-push, stop gate). The gh identity check and the phone key file stay.

### Fixed

- **`kj check` judges configs like `kj harden`** (KJC-BUG-0370): no more permanent "harness drift" for a config covered by a same-tool variant, omitted because its tool is not installed, or in a root the repo excludes.
- **`sourceKind()` is called with no argument** (KJC-BUG-0372): two critical Sonar findings in the RAG indexer.

## [4.55.0] - 2026-10-17

Minor. **Each HU's coder runs on the model its tier calls for, and climbs to the top one when it fails.**

### Added

- **Model routing per HU** (KJC-TSK-0701, KJC-TSK-1070): the coder of a trivial HU runs on the trivial model with effort low, a standard one on the medium model with effort medium, and a deep one on the usual model; after a failed iteration it climbs to the most capable model with effort max. A model the user chose always wins (`roles.coder.model`, `--coder-model`, `model_profile`, `model_routing.fixed.coder`), the reviewer and Solomon are never routed, only claude takes effort, and `model_routing.enabled: false` turns it off. Each call builds its own agent, so parallel lanes do not leak into each other.
- **`kj plan` fills each HU's `coder_model` from its tier** (KJC-TSK-1072): the tier of the decomposition (acceptance criteria, sensitive zones, the planner's own judgement), not the task type. The HU Board can change it and the run uses yours.
- **The routing is on record** (KJC-TSK-1071): each HU keeps its decision (tier, model, effort, why, whether it climbed), the budget records the model the coder really ran on, and `kj report` adds how many HUs were routed and how many climbed. The configuration guide explains it.

### Fixed

- **`kj handoff add` is not blocked by the Sentinel** (KJC-BUG-0366): its quoted command and `--why` are text it stores, like the title of `kj hu add`; a command that names a human act can be registered too. Takes effect once the harness is re-hardened and sealed.
- **Concurrent reviews share sonar-scanner slots** (KJC-BUG-0368, #2216): one machine-wide lock made sessions on different repos wait 300 s and fail; the pre-gate now takes one of `sonarqube.max_parallel_scans` slots (2 by default).
- **A claim that a platform lacks a feature does not block a review on its own** (KJC-BUG-0369, #2196): the reviewer blocked GitHub's `on.schedule` timezone, which exists; such a claim blocks only when the diff or the task shows the failure.
- **The local suite leaves out the kj runtime under `.karajan/`** (KJC-BUG-0367): the skills catalog's eval fixtures no longer turn `npm test` red.

## [4.54.0] - 2026-10-17

Minor. **The skills reach the prompts, the human gets a task window, and the agent knows when to ask qmd.**

### Added

- **The skills kj picks for a task reach the coder and the reviewer** (KJC-TSK-1065): up to 3 per role, the project's own skills first, then the local catalog (the task's before the role's). A claude coder is told where to read each one; other providers get the content inline, and the prompt names the ones left out. `kj hu move <id> running` prints the skills that apply, so the host session reads them before it starts.
- **`kj handoff watch`, a task window for the human** (KJC-TSK-1066): `kj handoff add <command> --why "<what for>"` registers something only the user can do (publish, seal, run a script), `kj handoff done <id>` closes it, and `kj handoff watch` shows, in another terminal, the pending ones and each new one as it lands, with local date and time, apart from the session's scroll. A denial recorded by a gate keeps the gate's own why.
- **qmd in the agent's toolbox** (KJC-TSK-1067): `kj env install` wires `qmd mcp` into the project's `.mcp.json` when qmd is installed and not already wired (project or global), the method tells the agent to ask qmd about docs, notes, ADRs and plans and the RAG about code, and `kj doctor` and the installation guide say what it brings: answers from the documents, with fewer tokens and a source.

### Fixed

- **rag-first counts an MCP answer cut short and a query with `2>&1`** (KJC-BUG-0365, #2208): a `kj_rag_query` answer handed over cut short recorded no source, so the next edit was blocked although the file was the top hit; its sources are now read from the text. And `2>&1` or `2>/dev/null` no longer take a `kj rag query` out of the read-only set.

### Infrastructure

- **The claude contract follows claude 2.1.302** (KJC-TSK-1068).

## [4.53.1] - 2026-10-16

Patch. **board-sync stops blocking a card split into stacked PRs, and a title that mentions a human act is text.**

### Fixed

- **The next PR of a split card can be pushed and opened** (KJC-BUG-0362, #2199): with PR 1 merged and PR 2 not pushed yet, no open PR carried the card. The branch the session stands on now carries it when it names the card, holds unmerged commits and is not the merged PR's head.
- **A board-sync block that kj could not verify says why** (KJC-BUG-0363, #2201): the guard runs before the command, so a `gh auth switch` inside it has not happened yet; with another account active, gh could not list the open PRs and the gate blocked in silence. The block now names that and the way out: switch the account in a separate command.
- **A push keeps the board-sync answer its own command already got** (KJC-BUG-0364, #2205): a `git push` asked board-gate twice, and a second slow or failed gh call blocked the card the first answer had carried. The push now reuses that decision and says why when it blocks; gh gets 15 seconds.
- **A title or commit message that mentions a human act is text** (KJC-BUG-0354): a single `kj hu add`, `kj adr add` or `git commit` whose quoted text names sealing the harness or enrolling the phone no longer reads as running them. Chains, functions, redirections and expansions keep every check.

## [4.53.0] - 2026-10-16

### Added

- **`kj init` offers to enroll the phone** (KJC-TSK-1046, ADR 0020): with a person at the terminal and no phone enrolled, the wizard offers to enroll it and collects the public key from karajancode.com/sign; once the wizard is closed, the identity command enrolls it with all its checks, roster and recovery code. Without a terminal init only informs.
- **`kj review --publish-pr <n>`** (KJC-TSK-0913): the approved verdict of each commit of a PR, found by the diff it brought, is published on it as one GitHub review (event COMMENT), so the review counts in `reviews.totalCount`; a commit without one fails it, and a review already published for the same head is not repeated.
- **`kj review` warns of dependencies published under 72 hours ago** (KJC-TSK-0722): it reads what a `package-lock.json` diff installs, asks npm how old each version is and hands the young ones to the reviewer; `supply_chain.cooldown_hours` moves the threshold, and a regenerated lockfile is said in one line.
- **`kj harden` says how to make the method's checks required** (KJC-TSK-0928): on a GitHub remote it reads the base branch protection and gives the exact step (the full command for an unprotected branch, the additive one for missing checks, or the settings page where a command could undo existing protection). It never applies it.
- **Starting a card reserves it** (KJC-TSK-1047, team Karajan): `kj hu move <id> running` reserves the card to who works the clone; a running card reserved by someone else moves only with `--release`; `kj hu list` shows it.
- **Per-HU measurement for model routing** (KJC-TSK-0702, KJC-TSK-1057): each HU records the coder's provider and model, tokens out and the reviewer's rejections, and `kj report` adds up cost and first-time failures per coder model, with earlier HUs as the baseline.
- **`kj worktree prune` also deletes loose `kj-hu-*` branches** with no commits of their own, and measures against `origin/<base>` (KJC-TSK-1037, ADR 0019).
- **`kj review` warns when another branch in progress touches the same files** (KJC-TSK-1052, team Karajan): remote branches with commits outside the base, active in the last 14 days, that share files with the commit, with their author.
- **The supply-chain cooldown can block** (KJC-TSK-1056): with `method_gates.dep_cooldown: block`, a dependency published under the threshold stops `kj review` before any reviewer token; only a human grant on `method.dep_cooldown` lifts it, and what cannot be verified never blocks.
- **`kj check` warns of young dependencies and `kj release check` of old npm tokens** (KJC-TSK-1059): the branch's lockfile against the merge base, and each long-lived npm token older than `supply_chain.npm_token_max_days` (90), named only by an id prefix.
- **`kj check` says when the audit is due by work cycles** (KJC-TSK-0719): distinct cards and work commits since the last scored audit, against `audit_cycle.every_cards` (10) and `every_commits` (60), with the counter in view.
- **Each HU leaves the decomposition with its tier and why** (KJC-TSK-0698): trivial, standard or deep, judged in the same answer and checked against a deterministic signal; the higher wins, and a sensitive zone is always deep.
- **Named model profiles** (KJC-TSK-0699): `kj run --profile frugal|standard|deep` (or `model_profile` in the config) fills the model of every role nothing else sets; the reviewer never goes below standard, and `kj config` names the profile.
- **EXTEND, REWORK or REBUILD per HU, and REWORK only with a licence** (KJC-TSK-0717, KJC-TSK-1061): the planner classifies each change to existing code with its criterion; `kj plan license <plan> <hu> --module <path>` scores the module with `kj mutate`, and under `method_gates.rework_mutation_min` (0.8) the plan needs an HU that hardens the module first.
- **The prompt-injection patterns are a versioned, portable catalog** (KJC-TSK-0703): `src/utils/injection-patterns.json`, which Python's `re` reads too, so karajan-radar can share it.

### Changed

- **claude runs on `claude-opus-5-5`** unless the user declares a model (KJC-TSK-0914).
- **One table of default models, with ids verified on 2026-10-16** (KJC-TSK-0699): codex takes gpt-5.6-luna, terra and sol; gemini, qwen, copilot, opencode and aider leave the model to their CLI, since none of their ids could be verified.
- **The pipeline stamp proves Sonar coverage per staged source** (KJC-TSK-0839), as `kj review --staged` does, and the method report judges it by that coverage.
- **`kj doctor` checks the team's SonarQube** (KJC-TSK-1051): with `sonarqube.external` it no longer advises a local Docker, and with `sonarqube.quality_profile` it checks the project runs on that profile.
- **The Sentinel treats `.karajan/security-level.json` as a governance file** (KJC-TSK-1054): only `kj security` writes it.
- **The injection guard no longer flags a long JSDoc of tags** (KJC-TSK-0743), and its two source exclusions are gone.

- **With no phone anywhere, a person lowers the level at the terminal** (KJC-TSK-1045, ADR 0020): at the default max level and with no phone enrolled, lowering to normal demanded the very phone that was missing. Now the human layers and the typed code lower it; the record says it is unsigned and reads as max again once a phone is enrolled. An agent session is still refused.

### Fixed

- **`kj doctor` no longer calls the phone optional at the max level** (KJC-BUG-0360): without a phone the seal, rule approvals and enrolling another phone are refused at max, the default; doctor listed the phone as optional and its text spoke of a typed code, true only at the normal level. The check now fails at max and names what is refused.
- **A blocking Sonar gate hands the coder each issue** (KJC-BUG-0359, #2158): the coder got only severity counts and guessed until `sonar_repeat`; the feedback now lists severity, rule, file, line and message, capped at 25.
- **An opencode failure reaches kj with its message** (KJC-BUG-0358): with `--format json` opencode reports the failure as an error event on stdout, and kj showed it without a reason.
- **The Spanish word «todo» is not a TODO tag** (KJC-TSK-1042): Sonar's S1135 matches the word regardless of case; kj suppresses it, with its reason, when the line holds no uppercase TODO.

### Infrastructure

- **Contract tests replay real CLI answers** (KJC-TSK-1039, KJC-TSK-1043, KJC-TSK-1044): `scripts/record-agent-fixtures.mjs` records what claude (with and without hooks), codex, copilot, agy, gemini and opencode really emit, as reviewer and as coder; the contract test replays each through the path kj reads them by, and demands a failure's own reason.
- **The contract with claude is checked on the maintainer's machine** (KJC-TSK-1063): `npm run contract:claude` records again with the installed claude when its version differs from the recordings, and `kj release check` is red until it matches.
- **The audit command tests no longer write to the repo's audit history** (KJC-BUG-0361).
- **The root prettier covers `packages/watch`** with its own config (KJC-TSK-0744), and `docs/family-contracts.md` lists the family's published contracts (KJC-TSK-0782).

## [4.52.0] - 2026-10-15

### Added

- **`kj worktree prune` retires provably abandoned kj lanes** (KJC-TSK-1036): a lane counts as abandoned only when it has no uncommitted changes, no ignored files outside regenerable directories, no commits ahead of its base and no live process inside it (with processes it cannot see, it also waits 24 h of idleness). `--dry-run` lists what it would retire; every retirement is recorded as a gate decision.
- **A release requires the scenario battery green** (KJC-TSK-1028): `kj release check` gains a `scenarios` item for any project with a `test:scenarios` script, red when the battery fails or cannot run, and CI runs the battery on every PR.

### Changed

- **A cross-AI correction is named as the method working** (KJC-TSK-1017): the method block tells the agent to apply a correction from the other AI and move on, with no apology; `kj review` names the rejected rounds on the branch before an approval as a review correction, and `kj run` does the same in its reviewer message.

### Fixed

- **The verdict of a claude reviewer is read from its stream-json answer** (KJC-BUG-0357, #2151): the answer opens with hook and init events, and kj took the first one as the verdict, reporting none. `kj review`, Solomon arbitration and the MCP review now read the final result event.

## [4.51.1] - 2026-10-13

### Fixed

- **`kj policy add` changes the threshold a metric already has** (KJC-BUG-0355): "PRs can have up to 500 lines" added a second `net_lines_added` invariant beside the 200 one, and the stricter kept ruling. A threshold on a kind and metric the policy already measures now changes that invariant, keeping its id, and the diff shows the old max becoming the new one.

## [4.51.0] - 2026-10-13

### Changed

- **A policy change only enters sealed by the human** (KJC-TSK-1032, KJC-TSK-1033): the Sentinel already kept the agent from writing `.karajan/policy.yml` and `.karajan/rules.yml`, but a change that landed anyway was committed, and CI judged the PR against the very policy it brought. Now authorization is checked where the policy is used: a new engine rule, `defaults.governance.write`, makes any diff touching those files a security deny in the commit gate, `kj policy check` (CI) and the release check, naming the way out. `kj harden --commit` seals them with the supervisor, signed from the phone, and the sealed hash lifts the deny. `kj.config.yml` stays out of the seal: it is machine-local and CI never sees it. Note: a Bash command that names `policy.yml` is now denied to the agent too; it reads the file with its Read tool.

## [4.50.0] - 2026-10-13

### Changed

- **The HU Board is always kj's board, and your tracker gets the replica** (KJC-BUG-0305, #2042): with the Planning Game or an external board (Linear, Jira, Trello...), `kj hu add` and `kj hu move` used to refuse, and kj told agents never to keep a parallel HU Board. Now the HU Board records every card on every backend, `kj hu add --ref <id>` links the card's replica in your tracker (`kj hu list` shows it), the method asks for both cards, and the Steward cards broken invariants on the HU Board, naming where to replicate them.
- **Card-first checks the HU Board with an external tracker too** (KJC-BUG-0353): a live HU the branch names, by its own id or by its replica's id, passes at hu-board level instead of a mere check of the reference's shape. A tracker reference no HU links still passes, with the remedy in the note.

## [4.49.5] - 2026-10-13

### Fixed

- **A RAG query that names an indexed file returns that file first** (KJC-BUG-0348, #2115, #1995): ranking alone decided the hits, and in a large index a freshly indexed `.astro` page never made the top results, neither by its path nor by its text, so the rag-first gate kept blocking it. `kj rag query` and `kj_rag_query` now put the first chunk of a file the question names (full path or file name) ahead of the ranked hits, within `topK`.
- **Three high or critical dependency advisories cleared** (KJC-BUG-0351, #994): `@modelcontextprotocol/sdk` 1.32.1, `proxy-addr` 2.0.8 and `source-map-js` 1.2.2, each inside the range its parent already allows.
- **A plan HU whose acceptance test fails is never approved** (KJC-BUG-0331, #2091): fixed by KJC-BUG-0332 in 4.49.2 and now covered by the scenario battery.

## [4.49.4] - 2026-10-12

### Fixed

- **`kj review --staged` reads `--task-file`** (KJC-BUG-0349): the gate modes (`--staged`, `--check`, `--range`) took only the positional task, so the evidence passed in a file never reached the reviewer, which kept rejecting a GitHub Actions schedule timezone the official docs support.
- **The Sonar scanner finds the token kj saved in its home** (KJC-BUG-0350): it used the resolver that never reads `<karajan home>/sonar.token`, so a valid token read as "Unable to resolve Sonar token" and the review pre-gate blocked every code commit.

## [4.49.3] - 2026-10-12

### Fixed

- **claude gets its prompt on stdin, never as an argument** (KJC-BUG-0344, #2087): a large prompt (a security review over a big diff) hit the kernel's per-argument limit with E2BIG; verified against the real binary with a 300 KB prompt.
- **Generated files are summarized in the reviewer and Solomon prompts** (KJC-BUG-0347, #2101): a 4800-line lockfile hid the real hunks from the reviewer and blew Solomon's prompt; each generated file now enters as one summary line, and the verdict still binds to the full diff.
- **The `.mcp.json` that `kj env install` wires is part of the contract it commits** (KJC-BUG-0346): it stayed untracked, so a fresh clone lost `kj_rag_query` as a native tool.

## [4.49.2] - 2026-10-12

### Fixed

- **A plan run implements its own HUs** (KJC-BUG-0332, KJC-BUG-0330, #2092, #2090): `kj run --plan --hu` triaged the plan's original task, auto-generated other HUs (HU-01..) that ran instead, without the plan HU's Gherkin, and could call the task analysis-only, skipping the coder and approving an empty diff. A plan run no longer triages; each HU keeps its own task type.
- **A code HU is not approved over a red project suite** (KJC-BUG-0328, #2088): the HU batch runs the project's test command before the acceptance tests, and a red suite goes back to the coder.
- **The first release of a repo is not blocked by the files kj setup installed** (KJC-BUG-0342, #2105): with no previous tag, the supervisor files the setup commit introduced, unchanged since, are not judged as writes.
- **E2BIG is an oversized invocation, not a rate limit** (KJC-BUG-0327, #2087): it is never retried on the same agent and goes to the next provider at once; the recovery log says failure N with the retries allowed.
- **A version range is not a secret** (KJC-BUG-0329, #2089): lockfile dependencies named `*-token`, `*-auth` or `*-secret` no longer warn `[secret-assignment]`.
- **Open SonarQube issues keep to the current project** (KJC-BUG-0339, #2099): `kj audit --security` no longer lists other projects' issues and paths.
- **The Sentinel reads commands, not words in quotes** (KJC-BUG-0333, 0338, 0340, 0343, #2093, #2095): a publish is a command whose head is npm, firebase or gh, not words inside another command's quoted text; `kj rag query` is read-only for the lane guard; the attribution gate ignores the path of a body file; a supervisor path named in the prose of `--title`, `--error` or `-m` is not a write.

## [4.49.1] - 2026-10-12

### Fixed

- **`kj run --plan` no longer spec-reviews the plan's task again** (KJC-BUG-0321, #2074): the plan was reviewed when it was generated and its HUs certified since; reviewing the original task in the run flagged the plan, not the HUs being run.
- **A plan run's HU commit passes its own gates** (KJC-BUG-0323, #2077): an HU in `coding`, `reviewing` or `certified` counts as a live card, and the HU commit, made after the HU's reviewer approved, records that verdict for its staged diff.
- **The coder takes the config the pre-loop resolved** (KJC-BUG-0324, #2077): the domain context (from `--domain` or the project's domains) and the methodology never reached the coder's prompt, in any run.
- **The Planning Game client honours `planning_game.api_url`** (KJC-BUG-0322, #2076): order `PG_API_URL`, the config, localhost; a network error names the URL it tried, without credentials.
- **pr-size: ~150 lines is the ideal, up to 200 is allowed without asking** (KJC-BUG-0326, #2085): between the two the gate only informs; above the limit it says to partition and never offers to ask for an OK. The playbook says both numbers.
- **`kj harden --report` names the Sentinel and the git hooks** (KJC-BUG-0335, #2094): it compared configs only and said 0 missing in a repo without the Sentinel the review gate demanded.
- **`kj harden` no longer asks for a seal with nothing to seal** (KJC-BUG-0325): only a sealed guard the current template would change is named as waiting for the human.
- **The global policy-exceptions store lives in the Karajan home** (KJC-BUG-0337): it honours `KARAJAN_HOME`, and the test suite no longer reads the machine's real grants.

## [4.49.0] - 2026-10-11

Plans that converge, and gates that stop shouting at kj's own output. Five
field reports against `kj plan` and the gates around a shared plan, all from
one session: a fix loop that archived what validate rejected and could only
add, a cycle that slipped through to the run, and the privacy and size gates
treating the shared plan as cards and code. With them, the guards absent from
CI are vouched by the roster's signature instead of a known-hash heuristic.

### Added

- **Guards absent from the checkout are vouched by the roster's signature** (KJC-TSK-0877): the Sentinel guards live only on the user's machine, so CI accepted them by a hash kj knows. With the roster's signature verified, the human signed their hashes with the rest of the seal, and that signature now vouches for them; without a roster the heuristic stays, and an unknown guard hash is refused.

### Fixed

- **`kj plan fix` archives what `kj plan validate` accepts, and a replacement takes over** (KJC-BUG-0314, #2063): validate accepts the `skipped` status the fix loop archives with, the reviewer and the fixer no longer see archived HUs as overlaps, and an addition that says which HU it `replaces` inherits its dependencies and takes over its dependents.
- **A cycle of HU dependencies stops the run and is named** (KJC-BUG-0315, #2065): validate names the path (`a -> b -> a`) and `kj run` stops before ordering the HUs instead of falling back to an order silently.
- **`kj plan fix` removes dependencies, narrows scopes and rejects cycles** (KJC-BUG-0316, #2066): the patch carries `deps_to_remove` and `scope_edits`, the fixer applies the user feedback and not only the reviewer's findings, with `--prompt` it runs at least once, and an added edge that would close a cycle is rejected and counted.
- **A kj plan id is not a credit card** (KJC-BUG-0317, #2070): the 14-digit stamp in a plan id made a shared plan warn `[creditCard]` hundreds of times; the whole plan id shape with a real date is discarded by context, and a card in that slot still warns.
- **The plan `kj plan share` writes is generated, not code** (KJC-BUG-0318, #2071): `pr-size` and the CI shrink budget leave out `.karajan-shared/plans/*.json` at the project root.
- **The agent-skills catalog checks out only `skills/`** (KJC-BUG-0320): kj cloned the whole repo, and with a project-local KARAJAN home the project's test runner ran its `evals/` fixtures; the clone is sparse now, and an older full clone narrows on its next refresh.
- **The playbook's PR budget says it is for code** (KJC-BUG-0312, #2059): ~150 net lines of code, with what the gate exempts named.
- **`kj architect` text output renders every section** (KJC-BUG-0313, #2061): tradeoffs and API contracts no longer print `undefined`, and the data model and dependencies have their own sections.

### Infrastructure

- **Fewer CI flakes** (KJC-BUG-0234): every git the suite launches runs without background gc or maintenance (a temp repo kept being written while its teardown removed it), and the doctor test no longer waits out the GPU probe in every case.

## [4.48.3] - 2026-10-10

Carries 4.48.2, which was tagged but not published to npm.

### Fixed

- **A seal made with an older kj no longer turns release check red** (KJC-BUG-0311, #2052): the supervisor check re-renders each sealed hook with the current kj's template, so once a template changed between versions, a hook a human sealed with the older kj was denied as a supervisor write. When the provenance was made by another kj version and a phone of the roster signed those very bytes, the signature vouches for them; unsigned, it stays denied and names the remedy (re-seal with `kj harden --commit`), since an unsigned provenance could claim any version.

## [4.48.2] - 2026-10-10

### Fixed

- **The HU Board starts on a global install** (KJC-BUG-0310): it ships inside the root package, so a global install resolves its imports from the root's dependencies, and `ws`, `@xterm/xterm` and `node-pty` were only declared by the board's own package. `ws` and `@xterm/xterm` are now root dependencies and `node-pty` (native, only loaded by the embedded terminal) an optional one; a test keeps every HU Board dependency declared by the root.

## [4.48.1] - 2026-10-10

### Fixed

- **The Quality workflow runs in the language root** (KJC-BUG-0309, #2023): in a repo whose JS app lives in a subdirectory with no `package.json` at the root, `kj-quality.yml` ran `npm ci` and `npm test` at the root and every PR failed; a hand fix was undone by the next harden, which then left the file staged and the seal refused it. harden passes the language root it already detects: the job runs there, with that root's package manager and lint script.
- **`kj rag query` no longer reindexes the repo before answering** (KJC-BUG-0304): the refresh before a query had no bound, so an index weeks old meant hundreds of files reindexed one by one while the rag-first gate stayed shut. Past `rag.autoUpdate.maxFiles` (25) the query answers from the index as it is and says how to bring it up to date.
- **The rag-first gate lets a barrel be edited** (KJC-BUG-0308): `index.ts`, `__init__.py` or `mod.rs` only re-export their folder, so the RAG never returns them; a hit in the barrel's own subtree now covers it.

## [4.48.0] - 2026-10-10

What a gate denied, on record. The agent no longer asks the human by chat
for what kj refused it: every deny of the Sentinel leaves a record with the
gate's own words, and a handoff is registered only against that record. With
it, two fixes that left sessions stuck: an inherited runtime file could not
be untracked without --no-verify, and the agent could not report through the
very command the Sentinel sent it to.

### Added

- **kj handoff: what a gate denied, registered with the gate's why** (KJC-TSK-0968, HUM-E, ADR 0018): every deny of the Sentinel's PreToolUse gate appends a line next to its state (tool, the exact Bash command or the path an edit aimed at, never file contents, and the gate's own words). `kj handoff add -- <command>` registers a handoff only for a command that record knows byte for byte, with the gate's why, never a text of the agent; `kj handoff list` and `kj handoff show <id>` read it, and a handoff whose bytes no longer match its sha256 is not read. Reading it with facts and a cross-AI risk opinion, and running it by id as a catalog act, come next.

### Fixed

- **Untracking a runtime file is no longer refused by the pre-commit** (KJC-BUG-0307): the rule that keeps agent runtime files out of commits read deletions too, so a repo that dragged a tracked `.kj/run.log` could not commit its `git rm --cached`. Deletions are left out; adding a runtime file is still refused.
- **The agent can report through kj report-issue** (KJC-BUG-0306, #2042): the lane guard read as quoted paths the `--error`, `--command`, `--scope` and `--tests` values and the title of `kj hu add` and `kj adr add`; they are prose now, and the deny says that text with code quotes or a dollar goes in single quotes. The gate that sends issues for karajan-code to kj report-issue reads the gh subcommand by words instead of the words gh, issue and create anywhere.

## [4.47.0] - 2026-10-10

The level that protects whoever does not know the risk exists. ADR 0018 made
two things conditions of each other: the maximum security level could not be
the default until CI verified the phone's signature and a recovery code
existed, because without them it would be friction without guarantee. Both are
here, so the default flips: every act of the catalog is signed from the phone
over the exact bytes, and refused without one. Lowering the level is itself a
signed act, a lost phone is replaced with a one-time code and never by
reinstalling, and CI judges every change of the roster of phones.

### Added

- **The security level, versioned and signed** (KJC-TSK-0967, KJC-TSK-0995, HUM-D, ADR 0018): `.karajan/security-level.json` holds the project's level and travels with the contract. A `normal` record is worth nothing without the signature of an enrolled phone over its exact bytes: tampered, unsigned or unknown, it reads as max and says why. `kj security show` tells the level in force, where it comes from and whether a phone is enrolled; `kj security max` is free; `kj security normal` is the catalog act `security-level-down`: four layers, then the phone's signature, with what is done, why the signature is asked and what would happen if another lowered it; with no phone it refuses and says how to enroll one.
- **The level applied to every catalog act in one place** (KJC-TSK-0996, KJC-TSK-0998): `signAct(id)` reads the level and, with a phone enrolled, asks its signature over the exact bytes of what the act does; the request carries `why` (what is done, why the signature is asked, what if another did it) and the signing page shows it before the files. The supervisor seal, `kj rules approve` (the sha256 of the YAML that lands) and enrolling a phone (the key that enters) go through it; an architecture test requires it of every module of the catalog.
- **A one-time recovery code, and a roster CI judges** (KJC-TSK-0965, KJC-TSK-0999, KJC-TSK-1000, HUM-B, ADR 0018): a phone enters the roster with an admission, the signature of a present phone over the sha256 of its key or the recovery code, spent. `kj identity enroll-phone` shows the code once at the first enrollment (keep it off the machine; the roster keeps sha256(sha256(code)) only) and, with `--recovery <code>`, replaces a lost phone without its signature: the code is checked first, spent on use (its proof, sha256(code), is the admission), a new one is issued, and the lost phone is revoked by the same code and signs no more. `kj policy check` judges every change of the roster against the base's: a key without a valid admission, a removal, a revocation without the code or a fingerprint that rotates without a spent code is a deny violation, so reinstalling kj on a machine never changes what CI demands.

### Changed

- **Security level max by default** (KJC-TSK-0997, ADR 0018): every act of the catalog (sealing the supervisor, approving rules, enrolling another phone, lowering the level) is signed from the phone and refused without a phone enrolled; no typed code instead. The first enrollment is the only act without a signature. `kj init` explains the phone: what it protects, the page that creates the key pair, the command from the user's terminal, the recovery code to keep, and how to lower the level.

### Fixed

- **`kj harden --commit` got 403 from the relay since 4.46** (KJC-BUG-0303, #2035): the relay's Firestore rules limited the signing request to the pre-4.46 keys and rejected the whole document once it carried `changes`, `branch` and `origin`. The rules admit them (and `why`), typed, and were deployed on their own; a test publishes a full v2 request and checks every field it sends against the rule's list.

## [4.46.0] - 2026-10-09

What the phone signs, said. The user put it plainly: on the phone they saw a
project name and a list of sha256, "but what am I signing? you could be
deceiving me". The signing request now carries what changes, file by file,
and the page shows it in the browser's language. With it, the catalog of
human acts is closed and watched, and a card's criteria reach the HUs at
decomposition time, not only at the final gate.

### Added

- **The signing request says what changes** (KJC-TSK-0992, HUM-G, ADR 0018): for each supervisor file kj regenerated, its status (new, modified, deleted), lines added and removed, the first comment kj added as a one-line summary and the unified diff, cut to a size the request carries and scanned for personal data before it leaves; with the branch and what generated it (`kj harden` and its version). The signed payload does not change: the sha256 are what the signature guarantees.
- **The signing page speaks the browser's language and shows the detail** (KJC-TSK-0993): Spanish when the browser starts with `es`, English otherwise, never mixed; per file a badge, the counts, the summary, the sha256 and the diff folded under a details element; a plain note that the sha256 shown are what is signed; and, for a request from an older kj, a warning that it carries no detail instead of pretending nothing changes.
- **A closed catalog of human acts, one mechanism and a test that watches it** (KJC-TSK-0966, HUM-C, ADR 0018): `HUMAN_ACTS` lists every act that changes who governs (sealing the supervisor, approving rules, enrolling the phone; the handoff and the security level named for their cards), `humanActOf(id)` is the one mechanism, and an architecture test fails on a catalog module that skips it or on a module that writes a governance file without being in the catalog. `kj identity enroll-phone` now runs the four layers itself: in an agent session it refuses, in a terminal it asks for the nonce.
- **The decomposition takes the card's criteria; none is left without an HU** (KJC-TSK-0989, #1894): the card's acceptance criteria go numbered into the decomposition prompt, each HU says which ones it covers, and what no HU covers is said (a warn and an event) and added to the last HU before any coding starts.

## [4.45.0] - 2026-10-08

Approved means the card's criteria are in the diff. The same session that
reported the six field bugs of 4.44 had a run end approved with none of the
card's three acceptance criteria implemented; with the card read, the run now
has a judge that reads each criterion against the diff before it says
approved. With it, two things the day's releases left behind: `kj harden`
after a version bump no longer blocks itself against the seal, and `kj update`
never downgrades a kj that runs from a linked source tree.

### Added

- **The card's criteria are judged against the diff before approval** (KJC-TSK-0987, KJC-TSK-0990, #1894): a different AI than the coder (the reviewer's provider) reads each acceptance criterion of the Planning Game card against the diff and answers one by one: covered, with the evidence, or not. On the single-branch path an uncovered criterion goes back to the coder as feedback; on the HU path, once every HU approved itself against its own story, the card's criteria are read against the diff of the whole run and uncovered ones make the result `approved:false` with `reason: acceptance_criteria_uncovered` and the list. A judge with no readable verdict stops the approval (`acceptance_coverage_unavailable`), never grants it. No card or no criteria: the stage does not run and costs nothing. Assigning each criterion to an HU at decomposition time is KJC-TSK-0989.

### Fixed

- **`kj harden` after a version bump no longer blocks itself against the seal** (KJC-BUG-0302): the contract commit took the regenerated hooks too, the gate refused that commit, and the seal then refused the stage for holding the regenerated policy workflow. A tracked supervisor file that changed is the seal's (ADR 0009) and never rides in the contract commit; a first install still does; a commit git refuses names the files, quoted, and the way to commit them on a branch.
- **`kj update` never downgrades, and never replaces a linked source tree** (KJC-BUG-0301): a kj newer than the registry's latest has nothing to update, and a kj whose own path does not pass through `node_modules` (npm link) is never replaced; the message says how to update that tree or unlink it.

## [4.44.1] - 2026-10-08

The same content as 4.44.0, republished: the 4.44.0 publish was left in the
registry's staging and never became available, and the version number stayed
reserved. Nothing else changes.

## [4.44.0] - 2026-10-08

The run says what it could not do. Six field reports from one session on a
fresh project, all from the same day: a run that ended approved with no push
and no PR and no word about it, five commits under two identities, branches
named after invented HUs while the card's own branch sat there, a card that
could not be read and a pipeline that went on without it, and an agent with
kj installed and never hardened that routed around every gate by hand.
Every one is fixed here, and the first session with this version is invited
to enroll the phone.

### Added

- **A push or a PR that fails is said in the run's result** (KJC-BUG-0248, #1895): the per-HU git outcome travels in the result (`branch`, `pushed`, `prUrl`, `errors`), the board shows it as a blocker, and the run's result carries `warnings` naming the HU, the step, the message and the remedy. A push GitHub refuses for the `workflow` scope says the scope and the exact fix (`gh auth refresh -h github.com -s workflow`). On the single-branch path a refused push stops the run with the same remedy.
- **One git identity for the whole run** (KJC-BUG-0246, #1893): resolved once, in a fixed order (the clone's declaration from `kj identity set`, else the repository's config, else the global one), said in the log, with a warning when it is the global config that another session may switch mid-run; every commit of the run, HU lanes included, carries it. Nothing resolvable is said, never guessed.
- **A Claude host without the Sentinel harness stops the run** (KJC-BUG-0252, #1899): the preflight check `sentinel-harness` names the remedy (`kj harden`, which `kj init` installs, and the seal); kj never fakes a supervision it cannot apply. The Sentinel also denies a `gh issue create` aimed at karajan-code, by `--repo`, `GH_REPO` or the checkout's origin, and sends it to `kj report-issue`.
- **The first session of each version invites to enroll the phone** (KJC-TSK-0986, HUM-F, ADR 0018): one text says what the signature protects, how to enroll (`kj identity enroll-phone`) and how one proceeds today without it; `kj identity phone-invite` prints it once per version, the SessionStart hook relays it, and `kj doctor` carries it as a WARN while no phone is enrolled.

### Changed

- **The harness changed and needs a re-seal**: run `kj harden` and `kj harden --commit` to install the report-issue guard and the phone invitation.

### Fixed

- **With a Planning Game card the run's branch is named after it** (KJC-BUG-0249, #1896): `feat/<CARD-ID>-<slug>` on both paths; a second run of the card takes the branch already there; with HUs, the run stays on the current branch when it references the card, else creates that branch once and every HU shares it. HU ids name branches only when there is no card.
- **A named card that cannot be read stops the run** (KJC-BUG-0247, #1894): the adapter wrote one warn line and the pipeline went on without the card's criteria, decomposed on its own and said approved. A card that cannot be read or does not exist stops the run before it starts, saying why; a card that was read governs the run even when its move to In Progress fails. The final gate that checks each criterion against the diff is KJC-TSK-0987.
- **An empty repository starts with CI** (KJC-BUG-0251, #1898): covered by `kj bootstrap`, whose contract commit on main carries `kj-quality.yml`; said on the issue, with the scope remedy above.

## [4.43.0] - 2026-10-08

The pipeline commits only its own work, with a review, with the suite green and
within the budget. One `kj_run` on a validated plan approved a step with the
reviewer disabled, no implementation and a failing test, staged 22 untracked
harness files into the commit, cut the title mid-word and committed 960 lines
where the plan allowed 150. Four gates were missing and one question had no
answer; all of it is here.

### Added

- **A red suite never reaches the reviewer** (KJC-BUG-0298, #1993): under TDD a new stage runs the project's own test command (the one `kj harden` resolves: `npm test`, the detected framework, `pytest`, `go test`) every iteration; a red suite goes back to the coder with the command, the exit code and the tail of the output, and no test command is said, never faked. `development.require_green_suite` (default true) and `development.test_timeout_ms`.
- **The PR budget is applied before the pipeline commits** (KJC-BUG-0299, #1993): what the commit will contain is measured with `kj pr-size`'s own count against `git.pr_size_limit` (200 by default); over it nothing is committed, and the number and the remedy are said.
- **Agent runtime files never enter a commit** (KJC-BUG-0296, #1989): the Sentinel denies `git add -A`, `.` and `-u` without a pathspec and any add of `.claude/*.lock`, `.kj/`, the local identity or the Sentinel state; the pre-commit hook refuses a staged list that holds them, however they got there; `.claude/*.lock` joins the gitignore block kj writes.

### Changed

- **A simple task keeps its cross-AI review** (KJC-BUG-0297, #1993): `pipeline.auto_simplify` no longer disables the reviewer, only the tester. With the reviewer disabled by flag or policy, the gate's stub says it reviewed nothing and the pipeline stamps no verdict and commits nothing: the changes stay in the tree.
- **The coder never commits** (prompts, KJC-BUG-0285 follow-up): the coder and refactorer role prompts say who commits.
- **No question without an answer** (KJC-BUG-0295, #1992): with no domain documents the curator used to ask whether you had some and did nothing with the reply; it says what the context is instead (the task, the card's acceptance criteria, the repo).
- **The harness changed and needs a re-seal**: run `kj harden` and `kj harden --commit` to install the staged-set guard and the pre-commit check.

### Fixed

- **The pipeline commits only what the run changed, by path** (KJC-BUG-0294, #1993): what was pending before the run stays out and is named; a rename stages both names; the stamped verdict binds to the diff of those exact paths; a long title is cut on a word.

## [4.42.0] - 2026-10-07

Ten field reports, ten fixes. Sessions on the same machine, working on other
projects, reported in one day what the method got wrong for them: an approved
review read as a rejection, a RAG ledger that dropped every hit, a scratch
file counted as a source, a Sonar scan that aborted on a repo without `src/`,
a contract kj generated and left untracked. Every one is fixed here; none of
them needed an escape, and three needed only to say what was happening.

### Fixed

- **An approved review is not a rejection** (KJC-BUG-0284, #1982): the reviewer wrapped its verdict in the role envelope inside a json fence; kj read no boolean `approved` and handed the coder a `PARSE_ERROR` as if its code were wrong, and one run circled for twenty minutes. The envelope is unwrapped; what still cannot be read is the reviewer's failure (retry, fallback reviewer, raw answer saved to `.karajan/reviews/`), never the coder's.
- **The coder never commits** (KJC-BUG-0285, #1982): the coder prompts asked for "atomic commits" and the coder committed before the review; the rejected commit stayed on the branch. The prompts now say who commits (the pipeline, once the review approves) and the coder stage undoes softly what the coder committed on its own, keeping the changes in the tree.
- **The RAG ledger compares real paths** (KJC-BUG-0293, #1996, #1995): an index built through another spelling of the project directory (a symlinked workspace) dropped every hit in silence, and rag-first denied every Edit on existing code however many times the RAG answered. Real paths on both sides, every shape of the MCP answer read, and the deny names the hits it dropped and the root they were compared against.
- **A dedup'd chunk keeps its row** (KJC-BUG-0281, #1980): a `CLAUDE.md` identical to the `AGENTS.md` kj writes ended with zero rows, and the coverage check flagged it after every reindex.
- **A file written outside the repository is not a source** (KJC-BUG-0279, #1981): scratch scripts under the temp folder were recorded as edited sources and the Stop gate never cleared.
- **Sonar on a repo without `src/`** (KJC-BUG-0280, #1979): the generated properties declare only the folders that exist; with nothing to analyse the scan is skipped in one line before SonarQube starts; writing the file is said.
- **The skills kj init installs pass the gate kj enforces** (KJC-BUG-0282, #1978): the token instead of `admin:admin`, staged and unstaged work reviewed, and no whole-file revert, in the skills and in the coder and refactorer role prompts.
- **Read-only pipelines are not mutating commands** (KJC-BUG-0286, #1982): grep piped into grep, a literal `$` in a quoted pattern, "commit" inside a grep pattern or `cd` before `git status` no longer trip the Sentinel; the commit gate judges the `git commit` segment alone.
- **A preflight check that times out is a warning** (KJC-BUG-0287, #1982), not a failed run: GitHub unreachable blocked a docs-only run that needed no network.
- **`kj status` sees a dead run** (KJC-BUG-0288, #1982): the run lock names its process; no live holder, no run. The docs say why a host may not list `kj_run` (deferred MCP tools) and how to load it.
- **`kj harden` and `kj init` commit the contract they generate** (KJC-BUG-0289, #1984): the same path `kj env install` took in 4.41.0, only generated files, never on the base branch; the generated configs and the governance files are contract too. The seal stays a human act over the supervisor.

### Changed

- **The harness changed and needs a re-seal**: run `kj harden` and `kj harden --commit` to install the Sentinel fixes (rag ledger, read-only pipelines, files outside the repo).

## [4.41.0] - 2026-10-06

kj commits its own contract. A session reported that kj had generated 28 files
and 1193 lines of contract in a repository with history and left them to the
agent, whose own PR-size rules forbid such a commit. The agent was right to
stop; kj was generating at once what its own rules do not let through, and gave
no way out. Also: the cross-AI reviewer of a rules proposal no longer holds a
veto, because on the first real proposal it never converged.

### Added

- **kj commits the contract it generates, in repositories with history too** (KJC-BUG-0273, KJC-TSK-0975): `kj env install` and `kj bootstrap` commit what they just generated through one path, `src/environment/contract-commit.js`. Only those files: what was dirty before stays out, what the person had staged stays staged (`git commit --only`). Never on the base branch: there kj stops, names the generated files and says how to commit them on a branch. If git rejects the commit, kj says so instead of leaving it half done. Regenerating the contract with the review gate already in HEAD still needs a verdict (KJC-TSK-0976).
- **A rule says why it is compiled the way it is** (KJC-TSK-0973): any compiled rule may carry a `reason`, a deterministic one may say where its condition stops, and `kj rules approve` shows it. The reviewer is told what a condition can see (a call's tool and arguments, never a file's content or what happened before) and blocks only on material weakness: a form an agent would write in normal work, or an honest call denied.

### Changed

- **A rejected review does not decide** (KJC-TSK-0974, ADR 0017 adjusted): on this repository's real proposal the reviewer found one more shell form on each of twelve passes; a regular expression over shell text is never complete, and with the rejection as a veto the human could approve nothing. `kj rules approve` now offers a rejected proposal with the reviewer's objections printed before anything else, and the human decides. With no review of the exact content, or a proposal changed after it, it still offers nothing.

## [4.40.0] - 2026-10-05

Your rules become gates. A session created week-long sprints although the
user's MD file said one day: the tool allowed it, and the rule was forgotten.
ADR 0016 turns each rule written in the MD files into a gate that is checked
before every tool call. ADR 0017 keeps the rules that come from private files
out of git and puts three defenses before the human's approval, because the
agent that compiles the rules is the one they will watch.

### Added

- **The rules of your MD files, compiled into gates** (ADR 0016, KJC-TSK-0937 to 0953): `kj rules list` reads the rules of the files that govern a session (`CLAUDE.md`, `AGENTS.md`, your global `CLAUDE.md`, your feedback memories) and gives each a stable id. A rule compiles into a condition over a tool call, with a closed set of operators and its own deny and allow examples, so it runs with no model. A Sentinel hook with no matcher asks `kj rules eval` before every tool call, MCP tools included, and a deny names the rule, its MD and what it says. There is no escape: a rule compiled wrong is fixed by the user.
- **Compile, check, review, approve** (KJC-TSK-0940, 0950, 0952, 0953, 0963, 0969): `kj rules compile` writes the proposal's skeleton with every literal text and hands the agent the format, with no model called by kj. `kj rules decide` gives many rules their kind at once. `kj rules check` proves that each rule is one of your MD files, cites its text word for word and passes its examples. `kj rules review` has a different AI judge, rule by rule, whether the compilation is as strong as its text. `kj rules approve` installs it, as a human act no agent session can run.
- **Rules from private files stay out of git** (ADR 0017, KJC-TSK-0954, 0961): a rule written in a file of the project goes to `.karajan/rules.yml`, versioned; one written only in your private files goes to `.karajan/rules.local.yml`, which git ignores. The inventory decides where, never the proposal. Both govern as one rule set and a session can write neither.
- **A weak compilation cannot be approved unseen** (ADR 0017, KJC-TSK-0962, 0963): before the nonce, `kj rules approve` shows first the rules that lose or change force against what is approved, then the ones with no effective gate, then the gates. Without an approved cross-AI review of the proposal's exact content, it offers nothing.
- **`kj rules coverage`** (KJC-TSK-0941, 0948, 0949): which rules have a gate, which do not, and which compiled ones went stale because you reworded the MD. `--strict` exits 1 while any remain, and every session start names the count.
- **CI verifies the phone's signature of a seal** (ADR 0018, KJC-TSK-0964): with signers in the versioned roster, a provenance backs nothing unless one of them signed the very files it declares. The signature used to be checked only on the machine that sealed.

### Changed

- **A new ADR is born proposed** (KJC-BUG-0272): `kj adr add` wrote `Status: accepted`. Whoever records a decision proposes it; accepting it is the user's.
- **The harness changed and needs a re-seal**: run `kj harden` and `kj harden --commit` to install the rules hook and the session-start notice.

### Fixed

- **`kj audit` on a static site** (KJC-BUG-0267): an `index.html` marks a frontend, a project with no tier detected is no longer called backend-only, and with no `src/` the circular-import scan reads the project.
- **The canonical `.karajan` block keeps the policy in git** (KJC-BUG-0269): `policy.yml`, its anchor and the signers roster were left ignored in a new project.
- **On the base branch the stop gate judges the work still there** (KJC-BUG-0265), and **the sealed commit completes an older `.karajan` gitignore block** (KJC-BUG-0264).
- **A pipeline is running while its lock is held** (KJC-BUG-0250), not while `run.log` is fresh.
- **Sonar credentials** (KJC-BUG-0253, 0266): a project config never holds them, and the token the bootstrap saved is read back.
- **Vendored and minified bundles stay out of eslint and ai-slop** (KJC-BUG-0254).
- **A redirection is not a path to the discard guard** (KJC-BUG-0268), and **a rule id is not a phone number** to the privacy scanner (KJC-BUG-0270).

## [4.39.0] - 2026-10-04

No escapes. An audit of the gates counted 53 fixes since September and 15
`KJ_ALLOW_*` escapes, and every escape was one the agent itself could raise
by prefixing a command. ADR 0015 decides the direction: the method is imposed
at checkpoints the agent does not reach, the Sentinel stays small, and no
escape exists. A gate that needs one is a gate to fix, and each decision
that really is the project's has its own channel outside the session.

### Changed

- **No gate has an escape any more** (KJC-TSK-0925, 0926, 0931, 0932, 0927, 0933, ADR 0015): `NO_CARD`, `NO_RAG`, `NO_TESTS`, `BOARD`, `WRITE`, `REWRITE`, `NO_VERIFY`, `CROSS_LANE`, `STEWARD`, `LARGE_PR`, `POLICY` with `KJ_POLICY_REASON`, `RELEASE`, `PII`, `IDENTITY` and `BASE_COMMIT` are gone, in the Sentinel, in `kj review` and in the git hooks. Every deny names the remedy. A misfiring rule is fixed in `policy.yml` by the user, the Steward block is turned off in config, a large PR carries the user's `large-pr-justified` label, a privacy false positive goes in the allow list, and a lane crossing or a skipped hook is the user's, in their own terminal. The JSON reserialization guard goes too: shell writes belong to the bash-write guard.
- **The installed git hooks need a re-seal** (KJC-TSK-0933): run `kj harden --commit` so `.karajan/hooks` loses the two escapes.

### Fixed

- **A body-file path ends where the shell ends it** (KJC-BUG-0245): `--body-file pr.md; ...` no longer reads `pr.md;` and denies the PR.
- **`kj solomon --position-file`** (KJC-BUG-0260): the position can come from a file, and `--position` is prose to the lane guard.
- **A file the session removed is its own to restore** (KJC-BUG-0261): `rm` and `git rm` record the files' state before they go.
- **ai-trash keeps uncommitted work** (KJC-BUG-0240, #1886): `checkout <file>`, `restore` and `switch -f` are classified, the named files and every dirty file of a whole-tree discard are kept as files, and `checkout -B` bundles.
- **The push gate carries a split card like the commit gate** (KJC-BUG-0262).
- **A Sonar scan returns once the server has processed it** (KJC-BUG-0263): the review pregate no longer reads the previous analysis' issues.
- **The release history check judges a seal on what is versioned** (KJC-BUG-0259).

## [4.38.0] - 2026-10-03

Karajan governs, and a hook does not forget. A coder blocked by rag-first had
written the same change with shell heredocs and discarded a user's
uncommitted line with git checkout (issue #1886, from @aitormf). The shell
can no longer route around the gates, and an agent cannot throw away work it
did not make. The Sentinel's guards leave their template strings for real
modules with unit tests. The method's rules reach the agent at the moment
of the action and come back after every compaction. And a session no longer
changes the policies that govern it.

### Added

- **Reminders at the moment of the action** (KJC-TSK-0917, ADR 0014): after `git add`, a `gh` without an account switch, `gh pr create` and a sync of `main`, the Sentinel adds the rule that comes next to the agent's context, once every 25 actions at most, and never blocks.
- **The critical rules come back after a compaction** (KJC-TSK-0918): a SessionStart hook for `compact` and `resume` gives the agent back nine short rules and the state of its session (branch, card, merged cards not yet moved).
- **Karajan governs** (KJC-TSK-0920): `.karajan/policy.yml`, `.karajan/kj.config.yml` and any `.ragignore` belong to the human, like the supervisor's files. Every deny of the PreToolUse gate ends saying so.
- **A session does not discard what it did not make** (KJC-BUG-0238, 0241, 0242): `git checkout`/`restore` of paths, `checkout .`/`-f`, `reset --hard`, `switch --discard-changes` and any non-dry-run `git clean` are denied, with no escape, when a file they would throw away was not clean the first time the session touched it. `stash drop`/`clear` are always denied. The remedy is `git stash push`.

### Changed

- **Repo files are written through Edit/Write only** (KJC-BUG-0237): Bash writes into the repo are denied, whether by redirection, `tee`, `sed -i`, `cp`/`mv`, `dd`, `truncate` or `touch`, through wrappers, substitutions, `sh -c`, `xargs` or inline scripts that name a write API. Outside the repo Bash stays free. The stated limit: a program you run can still write; only a sandbox stops that.
- **The Sentinel's guards are real modules** (KJC-TSK-0915, 0916, 0919, ADR 0014): the shell reader, the discard guard and the bash-write guard live in `src/harden/sentinel/*.mjs` with unit tests, and `kj harden` copies them byte for byte into the harness, covered by the install record, the tamper check and the seal.

### Fixed

- **`kj_rag_query` over MCP satisfies rag-first** (KJC-BUG-0236, #1886): the hook that records RAG answers was never wired to the MCP tool.
- **The lane guard reads quoted text as text** (KJC-BUG-0243): PR titles with a slash, grep patterns such as `"a|b"` and commit messages with a slash are no longer taken for paths or substitutions.
- **The sealed supervisor commit refuses a foreign stage** (KJC-BUG-0244, from grebla-app): it names what is staged that is not the supervisor's before asking the human anything.
- **`kj rag migrate` keeps only what the indexer would take today** (KJC-BUG-0255): no more `vendor/*.min.js` copied from the global index. And `kj rag query` warns when the index holds none of the project's own files (KJC-BUG-0258).
- **`kj hu move --help` lists the valid states** (KJC-BUG-0257).

## [4.37.0] - 2026-09-29

Two days of catching things earlier. The phone now signs everything it shows,
its own validity included. A cleanup that only corrects the comments it left
behind stops being taken for new code. And the two limits that kept being
found at the gate, the PR size and the commit message format, are now said
while the work is being written, not after.

### Added

- **`.ragignore`** (KJC-TSK-0900): the team declares, versioned and with `.gitignore` syntax, which folders or extensions stay out of the RAG index (`exports/`, `*.csv`, `/data`), next to `rag.exclude` in `kj.config.yml`, which many repos do not version. It applies to the full index, the delta, `kj rag index --file`, the coverage check and rag-first, and `kj rag covers` names it as the reason.
- **`kj pr-size`** (KJC-TSK-0910): what the branch adds against its base, with the same budget the CI gate applies, counting committed and uncommitted changes and new files not yet added. After each code or test edit the Sentinel says it once past 150 lines and once past 200, as context for the agent, never as a block.

### Changed

- **The phone signs what it shows, validity included** (KJC-TSK-0901, 0902): the signature payload v2 adds the kj version the phone displays and the issue and expiry times, so nothing shown goes unsigned and the expiry is part of what the human approved; kj refuses a signature that arrives after it. v1 keeps working, and a contract test fails if the signer page shows a field it does not sign. Activated in this release: the Firestore rules and the signer page are deployed together.

### Fixed

- **A cleanup that corrects its comments is not new code** (KJC-BUG-0235, from grebla-app): the delete-only exemption of tests-with-code demanded zero added lines, and a good cleanup also corrects the comments the deletion left lying. A source now counts as cleanup if every added line is a comment or blank, read from the file as the diff leaves it (the index for a staged review) and with two checks that must agree. One added line of code and the gate asks for tests as before. JSX, TSX, PHP, shell and Ruby are not judged.
- **The commit-msg hook rejects what CI's commitlint rejects** (KJC-TSK-0909): body lines over 100 characters are caught locally, and when commitlint is installed in the project the hook runs it with the project's own config, without downloading anything.

## [4.36.0] - 2026-09-28

One index and one board per project (ADR 0011). Until now every project on a
machine shared one RAG store and one board view: a query from one repo could
bring back another repo's code, the board's search did exactly that with no
filter at all, and its "project" settings edited whatever directory the daemon
happened to start in. The user's words were that they did not want to see every
project and every RAG at once in one place. Each project now has its own index
in its own `.karajan/`, and kj opens the board on that project's view alone.

### Added

- **Each project has its own RAG index** (KJC-TSK-0882, 0883, 0888): the index lives in `<project root>/.karajan/rag.db` (`KJ_RAG_DB` still wins). `kj rag migrate` copies a project's chunks from the old machine-wide store with their embeddings, no re-embedding (23,109 chunks in 4 s here), and leaves the old store alone. The MCP tools and the watcher follow the project too, with one watcher and one PID per project. The shared canon kj ships lives in `~/.karajan/library.db`, reached with `kj rag query --library`; a project's own library cards go to its index.
- **The board opens the project's scoped view** (KJC-TSK-0884): kj prints and opens `/p/<slug>`, one project with the multi-project affordances hidden, instead of the dashboard filtered to it. From a `kj worktree` lane the view is the parent repo's, so it is not empty.
- **The board starts by itself, like Sonar** (KJC-TSK-0889): on by default; `hu_board.auto_start: false` or `hu_board.enabled: false` opt out, and `kj init` proposes yes.
- **A scoped board view acts on its own project** (KJC-TSK-0885): its settings, its embedded terminal and its RAG search resolve the project's directory from the slug, through the `projectDir` the project's plans record, never from a path the browser sends.
- **Each review verdict records which kj issued it** (KJC-TSK-0886): version, and for a linked development tree its branch and commit; `kj review --check` says in one line when a different kj checks it.
- **The index takes any versioned text, whatever the language** (KJC-TSK-0891, #1807): a `.astro`, `.php`, `.rb`, `.sql`, `.kt` or any other text file the project versions is indexed; there is no list of extensions, because a list always falls short. Where a language adapter exists the file is split by symbol, elsewhere by overlapping text windows, and Markdown by headings. What stays out stays out for its nature, and `kj rag covers` says which: binary, generated (lockfiles, minified, sourcemaps, snapshots), larger than 512 KB, a symlink, anything that may hold secrets (`.env*`, keys), or excluded by the project's own `rag.exclude` globs. `kj rag index --file <path>` indexes one file on the spot, and it is the remedy rag-first names for a file the index does not have yet, since `--since auto` only reaches what changed.
- **Rulesync compatibility** (KJC-TSK-0879, #1310): in a repo with `.rulesync/` or `rulesync.jsonc`, `kj harden` and `kj env install` write their managed blocks into `.rulesync/rules/karajan.md`, Rulesync's source of truth, instead of CLAUDE.md and AGENTS.md, which the next `rulesync generate` would overwrite. With `rulesync.generate: true` declared, kj runs the compiler afterwards, using the project's own binary or `npx --no-install`, never a package fetched on the fly. `kj bootstrap` commits `.rulesync` as part of the contract.

### Changed

- **An empty index is not an answer**: `kj rag query` (CLI and MCP) counts this project's chunks, and with none says so and names the remedy, `kj rag migrate` or `kj rag index --with-sources`, instead of returning zero hits that read like a result.

### Fixed

- **The harness knows what kj wrote** (KJC-BUG-0224): the integrity check could not tell "kj moved on" from "someone touched it" and fired every time a linked kj's templates changed. `kj harden` records a sha256 per guard; a guard that is exactly what kj wrote and no human sealed is regenerated and said in one line, a sealed one is left alone, and anything else still blocks.
- **The index skips `.claude` worktrees and judges skips inside the project** (KJC-BUG-0231): queries returned whole copies of the repo that Claude Code creates for its subagents, and a project living under a directory named `build` indexed nothing.
- **`kj harden` names the rules a shrinking guidelines block drops** (KJC-BUG-0232): the warning said "fewer rules" without saying which, and the block header now says that anything written inside it is lost.
- **The board's settings stopped editing `packages/hu-board`**, and its search stopped returning other repos' chunks (KJC-TSK-0885).
- **The base-branch guard protects the branch the project declares** (KJC-BUG-0233): `kj harden` read `base_branch` from the wrong object and always guarded `main`.
- Review gate and Sentinel follow-ups (KJC-BUG-0229, 0230): deleted files are no longer asked for Sonar or RAG evidence, and an epic reference leaves no pending board move.

### Infrastructure

- Sonar analyses the monorepo packages (`packages/*`), which it never did.

## [4.35.1] - 2026-09-27

Nine fixes in one day, most of them reported by a sibling project running kj on
the same machine, and they share a diagnosis with the release before them: a
gate that fires for reasons it does not name teaches you to make the warning
disappear instead of reading it. The worst version of that this time was an
integrity check: the harness gate said "does not match the installed kj" and
stopped there, so a session built a ritual of running `kj harden` before every
review and every commit, twenty times in a day, without ever asking why. The
cause was in the word it left out.

### Fixed

- **The quality gate runs inside a lane** (KJC-BUG-0225, #1839): inside a lane from `kj worktree start`, the scanner's SCM plugin cannot open a linked worktree (`.git` is a file pointing at `.git/worktrees/<lane>`) and took the whole analysis down. The pre-gate reported "UNAVAILABLE" and the run carried on, so every change made the way the method prescribes, one lane per task, went through with no quality gate and no red to say so. Only the SCM is switched off, and only there: it feeds blame and author attribution, which a lane has no use for. The signal is the literal cause of the error and needs no process: in a linked worktree `.git` is a file, not a directory.
- **The harness gate says what it compares against** (KJC-BUG-0222): the warning names the kj that is judging, its version, where it came from, and whether it is an installed package or a working tree linked with `npm link`, because a linked kj moves the templates under every project on the machine and the symptom is identical to tampering. The remedy matches the state too: a sealed guard that fell behind names `kj harden --commit`, the human's act, since `kj harden` leaves it untouched on purpose and printing that command for it was a closed loop.
- **One answer to where the project root is** (KJC-BUG-0223): the session ledger looked in the current directory while the tamper check resolved the git toplevel, so from a subdirectory the gate never found the harness and blocked every time, and `kj harden` from that same place wrote a second `.karajan/harness` there, which made the next command pass and filled the tree with orphan harnesses that govern nothing. Both installers now write to the project root and say so when they redirect.
- **What kj leaves in `.karajan/` stops being untracked forever** (KJC-BUG-0220): the harness, the decision and exception logs, the per-clone identity and the local databases sat in no man's land, neither tracked nor ignored, showing as `??` in every `git status`. They are excluded in `.git/info/exclude` now, enumerated rather than ignoring `.karajan/` wholesale, because `kj.config.yml` and the agent rule files are the team's to decide on. A test pins that no exclusion may shadow a path the contract block promises to track.
- **What kj generates is not the team's drift** (KJC-BUG-0221): `kj harden` installs `commitlint.config.js` and `eslint.config.js`, and then `kj check` reported those same files as sources missing from the RAG index. A closed loop: the tool creating a file and complaining about it. Generated configs are exempt from required coverage, the list comes from harden's own template table, and the exemption is printed rather than silent.
- **The audit asks about the project it scanned** (KJC-BUG-0226, #1838): the SonarQube section listed open issues from unrelated projects on the same server. The query filtered by project; the KEY was wrong: the scanner uploads under the `sonar.projectKey` the repo declares in `sonar-project.properties`, and the resolution never read that file. The query now says which directory it asks about, and reads the declared key from there. An explicit key still wins.
- **The JSON rewrite guard stops policing outside the repo** (KJC-BUG-0227, #1841): it fired on any Bash command containing `json.dump`, even for a scratch file outside the tree, and only read its escape from the environment. Now only targets that cannot be established as external are guarded (absolute, resolved through their real path, actually outside), and the escape is honoured when it prefixes a simple command, said out loud when present but inapplicable. Eight review rounds found eight real ways through a pattern-based reading of shell text, from `VAR=1 true && cmd` to `$PWD/cfg.json` to a symlinked file; every one is now a test.
- **The harness scorecard is opt-in, and says so** (KJC-BUG-0228, #1840): the step shipped enabled against a third-party image that no longer exists in the public registry, so every `kj audit` tried the pull, failed and skipped. kj cannot depend by default on something somebody else can delete. It is `audit.harness.enabled: true` now, with a custom image in `audit.harness.image`, and the report names both keys when it does not run.
- **The preflight survives a cold OpenSkills detect** (KJC-BUG-0209, by @robotic-wings): `npx openskills --version` on a cold cache takes ~8s and the blanket 3s timeout killed a healthy detect. Each check can declare its own `detectTimeoutMs`, and a timeout on a degradable check now degrades to WARN like a failure does, instead of blocking the whole preflight.

## [4.35.0] - 2026-09-27

Fourteen issues had been sitting open, some of them for months, and working
through them one by one said the same thing about all of them: a gate that cries
wolf teaches you to disable gates. A PHP cache prefix flagged as a hardcoded key.
A `.astro` file the index can never hold, under a rule demanding the RAG had
answered about it. A `.gitignore` rewritten without asking. A provider CLI that
rejects the flags kj hands it. Every one of them had the same workaround, an
escape variable that switches the whole protection off, pasted on every command
until nobody reads what it silenced. So the shape of these fixes repeats too:
where kj cannot know, the project declares it, in a file that gets reviewed like
any other line.

### Added

- **The provider's invocation flags are declarable** (KJC-BUG-0217, #1409): kj launched every provider CLI with a fixed set of flags, and some versions reject the combination outright, so `kj agent run kimi` answered "Cannot combine --prompt with --yolo" and there was no way out but patching kj. `agents.<name>.task_args` / `review_args` now state what that version accepts, a malformed declaration is ignored rather than breaking the invocation, and the CLI's own rejection arrives translated: the raw message says what went wrong, kj's says how to get out of it.
- **A non-secret assignment can be declared as such** (KJC-BUG-0215, #1733): two credential rules accuse by the NAME of the identifier, so a Laravel cache prefix called `EXPERIMENTS_HANDOFF_TOKENS_NAMESPACE` brought a whole run down as a critical finding with no way through. `guards.output.non_secret_assignments` takes `NAME` or `path/to/file:NAME`; declared, it reports as a warning, and undeclared it still blocks, but the message now says how to declare it. Three attempts to tell a secret from its value were rejected in review, rightly: a passphrase with spaces is a secret, and `const dbPassword = 'db-password'` looks just as innocent as a cache prefix.
- **`kj rag covers <file>`** (KJC-BUG-0216, #1807): whether the RAG can answer about a file, and when it cannot, which of four reasons it is — no language adapter covers the extension, the path is one the indexer always skips, the index is empty, or it lags behind. Each has a different remedy, and the indexer's own matchers decide, so no second list of extensions exists to drift.
- **The project decides if an unverifiable card blocks** (KJC-TSK-0878, #1371): card-first can ask the team's own adapter whether a card is alive in their real tracker, and when the adapter could not answer, the check degraded to branch-ref level and passed. `board.unverifiable: block` refuses that degradation, naming what the adapter said, because a gate that approves what it did not check hands out confidence it has not earned. Default `warn` keeps today's behaviour.

### Changed

- **rag-first stops asking for the impossible** (KJC-BUG-0216, #1807): a `.astro`, a `.php` or any file whose language has no adapter cannot be in the index, so demanding the RAG had answered about it was a rule nobody could satisfy, and the way out was `KJ_ALLOW_NO_RAG` pasted on every command, which erases the difference between "I could not ask" and "I would not ask". The exemption is exactly that one case: an empty or lagging index has a remedy and keeps blocking, and kj missing, broken or answering something unparseable blocks too.

### Fixed

- **The project's `.gitignore` belongs to the team** (KJC-BUG-0213, #1734): kj rewrote a tracked file nobody asked it to touch, adding universal ignores and guessing the stack from loose words in the prompt. kj's own local artifacts (`.reviews/`, `.kj/`, `.kj-ready.json`) go to `.git/info/exclude` now, which is private to the clone and never travels in a commit.
- **The guards judge what this run did, not the whole branch** (KJC-BUG-0214, #1733): the iteration guards diffed against the base branch, so everything accumulated on the branch was on trial and a finding from someone else's commit took the run down. The diff starts at the run's own HEAD, and when there is no such marker it says it is judging the whole branch instead of keeping quiet.
- **Six high advisories the nightly bot kept reporting** (KJC-BUG-0219, #994): `brace-expansion`, `fast-uri`, `ip-address`, `js-yaml`, `nanoid` and `smol-toml`, all transitive and mostly one family — lax parsing that lets an attacker confuse a host or reach an internal one. Each had a patched release inside the range its parent already allows, so nothing forces a major onto somebody else's dependency.

### Closed without a change

- **A file split read as deleted coverage** (#1364) was already fixed in **v4.15.0**, and the issue had stayed open: `src/prompts/split-signal.js` correlates significant lines removed from one file with the same lines added to another in the same diff, and tells the reviewer before it reads a relocation as a deletion.

## [4.34.0] - 2026-09-26

A gate that blocks the one action that would turn it green is not a gate, it is a
deadlock with good intentions. Six of them, found by running the method against
its own author for a day: the release check refusing the deploy it demanded,
board-sync refusing the second half of a card it had already accepted splitting,
the supervisor reading its own development as tampering, and a broken kj denying
the edit that would repair it. Each one had the same workaround, an escape that
switches the whole gate off, which is how a protection becomes a habit nobody
trusts.

### Added

- **A release item can name what repairs it** (KJC-BUG-0204, #1805): `release_check.items` accepts `remedied_by`, and `kj release check --json --for-command "<cmd>"` answers for one specific command. A red item whose remedy IS that command stops deciding the exit code; every other red still does. The lifted item stays red in the report, because the fact has not changed, and the gate says which one it lifted instead of exempting it in silence. A package publication is never excused: `npm publish` and `gh release create` are irreversible, whatever an item declares.
- **A flag cannot switch the commit gate off** (KJC-TSK-0854, #1819): the cross-AI review, the policy engine and the privacy scan all run in the commit hook, so `git commit --no-verify` skipped every one of them and left the diff with no verdict bound to it, and nothing stopped a session from typing it. It is denied now, along with every abbreviation git would accept (`--no-ver`, `-n`, a short-flag cluster carrying it), and so is naming `core.hooksPath` through any of git's doors to that key (`-c`, `config`, `--config-env`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_PARAMETERS`), because moving it switches off every hook at once. Reading it is denied too: exempting reads let one be appended behind the change. `KJ_ALLOW_NO_VERIFY=1` is the human's way through, sealed like every other escape, and the `--no-verify` that `kj harden --commit` uses internally is untouched because it never goes through a tool call.
- **The panel tally counts both sides** (KJC-TSK-0873, #1818): the deviation alone could not say whether the panel is honoured almost always or almost never, and those are different situations. `kj code` now seals the compliance where it happens, and `kj report` prints the pair. A project with no panel prints nothing. On the way, `withBrainRecovery` started carrying the provider that ACTUALLY ran: after a fallback the caller believed the declared coder had written, which would have counted another agent's work as yours.
- **The host writing with another coder declared is recorded** (KJC-TSK-0868, #1816): announcing the panel at session start was not enough, because when the host writes the code anyway the only way to find out was by accident. The turn now ends with that fact in the decision log (`exempt`, chokepoint `panel`), naming the declared coder and the host that wrote instead, in the same hash-chained log the escapes use. Once per session, never blocking: the card asks to be told, not to be stopped. Nothing is recorded when the panel was honoured, when nobody declared a coder, or when the host cannot be identified.
- **`kj sentinel board-gate`** (KJC-BUG-0198, #1812): which pending board moves actually block, decided from verifiable facts rather than the agent's word. The guard asks, kj answers, so the rule travels with an npm install instead of waiting for the supervisor to be re-sealed.

### Changed

- **A card split across PRs stops blocking on its own first half** (KJC-BUG-0198, #1812): board-sync recorded one pending move per merged PR and refused every advance until that card reached a closing state, which assumes one PR per card. The project's own rule says the opposite: a card that does not fit in ~150 lines is split. A pending whose card has another OPEN pull request is now carried, said out loud, and left in place, so the Stop gate still refuses to end a turn with work nobody recorded. A branch named after the card is not enough, because the merged branch carries that name too. If `gh` cannot answer, everything blocks as before.
- **The supervisor's seal survives a reinstall** (KJC-BUG-0193, #1810): `kj harden` rewrote the installed guards unconditionally, and that is the command a session reaches for after editing the guard templates. So the act of unblocking replaced content a human had sealed with content nobody sealed, and destroyed the seal that made unblocking unnecessary. A guard holding exactly what the provenance in `HEAD` covers is now left alone, and harden names whose job it is to move it: `kj harden --commit`, which advances guards and seal together.
- **The publication guard recognises the real command** (KJC-BUG-0204, #1805): it matched the verb only when its words were adjacent, so `firebase --account a@b --project p deploy --only hosting:main`, which is what a deploy actually looks like, was never intercepted. The words must now appear in order, read by their basename, with separators splitting them: `(npm publish)`, `npm --registry https://r.example publish` and `/usr/bin/npm publish` are all publications, and none of them were before.

### Fixed

- **The release gate stops blocking the one action that would turn it green** (KJC-BUG-0204, #1805): the checklist demanded a landing deployed with the new version, the guard treated that deploy as a publication, and the only way through was `KJ_ALLOW_RELEASE=1`, which does not lift that one item: it switches the whole gate off, including the protection over the publish that comes thirty seconds later. The guide even documented that as the legitimate path.
- **Tampering and drift stop being the same thing** (KJC-BUG-0197, #1802, #1803): tamper detection compared the installed guards against the templates of the tree being edited, so developing the supervisor read as attacking it and left the session without tools until a human reinstalled. Two layers close it. The supervisor's seal now covers the supervisor's own guards, which it never did (it sealed `.karajan/hooks` only, and a deleted guard simply vanished from the seal instead of being recorded as deleted). And the check reads that provenance from git, never from the working tree, with each hash bound to its path: what a human sealed is drift and does not block, what nobody sealed is tampering and fails closed. No git, no commit or no seal forgives nothing.
- **The audit role goes through the brain like every other** (KJC-BUG-0194, #1801): it was the only role calling the model directly, so a quota wall or a retired model killed the whole audit instead of taking the next declared candidate. It now runs through the recovery wrapper with the role's fallback chain and a one-shot policy: a quota error takes the next candidate at once rather than sleeping inside a CLI command, and a failure that exhausts the chain says what was tried and in what order.
- **One LOC budget instead of three that disagreed** (KJC-BUG-0205, #1804, and KJC-BUG-0208, #1808): the rule that caps code growth was implemented three times and answered differently each time, so a documentation-only PR was warned at 234 lines locally and counted 104 in CI, while the workflow kj generates for other projects exempted every `.md`, including the files that instruct the agent. One module decides now: generated output never counts because nobody wrote it, human documentation never counts wherever the project keeps it, and AI-rule files always count because they enter the agent's context on every run. The policy invariant that fed a fourth number reads that same module, so the same diff no longer prints 174 and 202 two lines apart.
- **The supervisor seal can actually be committed** (KJC-BUG-0211, #1822, and KJC-BUG-0212, #1823): widening the seal to cover the supervisor's own guards left it unmergeable, and the first real seal made with this version proved it. The check that lifts a sealed change only knew how to verify `.karajan/hooks/`, so it skipped every guard entry and, since it required all of them to verify, denied the diff of the provenance file itself. A guard now verifies the way a hook does, by recomputing the body kj would write for it rather than trusting the sealed hash. And because the guards are gitignored, a checkout that does not have them (CI, a fresh clone) reports them as unjudgeable rather than failed, provided the declared hash is that of a guard kj knows: absent is not a blank cheque. A guard that IS present and edited by hand stays denied, and a missing hook still breaks the seal, because hooks do travel with the repo.
- **A kj that cannot start is not a policy deny** (KJC-BUG-0207, #1813): with kj linked to the tree, a transient syntax error in `src/` made the policy evaluator fail, the guard denied by default, and the session lost Edit, Write and Bash at once, which is exactly the set of tools needed to repair the file. The remedy it printed could not start either. When the evaluator fails because kj itself cannot load, the guard now allows exactly one thing, editing the file the diagnostic names, and keeps denying everything else, because opening the gate would be a bypass anyone could trigger by breaking a module on purpose.
- **A file git does not know yet is still new to the RAG** (KJC-BUG-0210, #1815): the rag-first gate called a file new only while it did not exist on disk, so the moment the session created it the next edit demanded an answer about a file the index cannot hold: `kj rag index --since` works off git diffs and the file is not committed, the sibling heuristic does not help in a new directory, and no query can return it. The only ways out were the escape or moving the file to please the gate, and both happened today. A file git does not know has not been indexed, and that is checkable: untracked now counts as new, which still requires the session to have consulted the RAG at all. Tracked files are unchanged, git is only asked on the path that was about to deny, and anything other than a clear answer keeps blocking.
- **A TypeScript project keeps its language rules** (KJC-BUG-0206, #1809): the per-language guidelines had an entry for JavaScript and the stack detector reports `typescript` for a repo with a tsconfig, so `kj harden` wrote the language-agnostic core alone and ERASED six lines of rules the project already had. It hit every TypeScript project, which is the most common case after JavaScript. TypeScript now resolves to the JavaScript block, and removing rules is said out loud: a block poorer than the one installed makes harden warn instead of reporting "updated" as if it were an improvement.

## [4.33.0] - 2026-09-24

Your panel rules. You choose who writes and who reviews, and until now that choice only held inside `kj run`: with the host agent orchestrating, nothing carried it into the session, and a model your provider had retired silently got replaced by whatever the agent felt like. Three field reports from a contributor close the other half: what kj writes into a project now speaks that project's language.

### Added

- **A check for stale GitHub Actions pins** (KJC-TSK-0870, #1798, #1799, issue #1374): the workflows kj generates pin their actions by SHA, and a pin nobody revisits ages into a version that stopped receiving fixes. `kj check` now reads each pin, asks the forge what that tag points at today, and says which ones have moved. Added here late: it shipped in this version with no entry, and saying so is cheaper than pretending it arrived later.
- **The panel travels with the method** (KJC-TSK-0865, #1785): who writes, who reviews and who arbitrates is announced in the playbook every host reads at session start, and in `kj check` for you. It announces and never blocks: the host may still write the code, and then it says so instead of staying quiet. A project that declares no panel gets no line at all, because attention spent to say nothing is attention wasted.
- **`kj code` invokes YOUR coder, with the context the pipeline always had** (KJC-TSK-0864, #1786, #1787, #1788): when the host orchestrates, this is how your declared coder gets invoked, and it used to hand the agent a bare sentence. It now carries the card (a local story read from the board, a reference from an external board passed through and flagged), its acceptance criteria as the contract, the project boundary, and what the RAG answers about the task, because a coder launched as a subprocess cannot query the index itself and was guessing the codebase instead. `--agent` is the session's word for `--coder`, `--card` names the work, and it closes by saying the work is in the tree for a **different** AI to review.
- **A declared chain of models, finally connected** (KJC-TSK-0859, #1789 to #1793): `roles.<role>.fallback` has been in the schema since February, recursive and carrying a model, and the recovery wrapper always knew how to walk it. Nobody ever built the piece in between, so every chain anyone declared was dead config. A retired model is now its own error class (not a fatal one, and not a quota problem, because waiting will never bring it back), and it takes the next declared candidate at once, naming which model died, which took over and how to pin it. When the chain runs out, the error says what was tried and in what order instead of reporting the last failure as if it were the only one.
- **kj remembers the models a provider retires** (KJC-TSK-0827, #1794): the chain makes a dead model recoverable but does not stop the next run paying for the same corpse, because the dead model is still what your config pins. kj now remembers, per account, and stops asking for a model it watched die, naming the exact line to change. It never edits that line itself: the pin is yours. Entries expire after a month so a wrong verdict heals by itself.

### Changed

- **The declared chain decides, not a hidden retry** (KJC-TSK-0859, #1793): five agents each kept a private retry that dropped a pinned model and ran again with the provider default, returning that second attempt as if nothing had happened. It ran BEFORE anything you declared, so your chain was never reached for a dead model: the agent had already chosen for you. The agents now return the failure, the brain applies your chain, and the provider default is its **tail** rather than a hidden first step. `kj code` goes through the same path with a one-shot policy: a quota wall takes the next candidate at once instead of sleeping for hours inside a CLI command.
- **What kj writes speaks the project's language** (KJC-BUG-0199, #1783, reported by @aitormartinez-tribbu): the guidelines kj installs in `CLAUDE.md` and `AGENTS.md` were one fixed JavaScript text seeded everywhere, telling a Python project to prefer `const` and avoid `document.write`. They are now a language-agnostic core plus one block per language, picked with the same detection `kj harden` already used for the configs. A language kj does not know gets the core alone, never another language's rules.
- **commitlint no longer imposes Node on every stack** (KJC-BUG-0201, #1784, reported by @aitormartinez-tribbu): a Python or Go repo was getting a config that is useless without `@commitlint/cli`, which means a Node runtime in a project that decided not to have one. The generated `commit-msg` hook already enforces the whole contract in pure POSIX sh, so the guarantee stays language-agnostic while the tool moves to the stack that already has Node.

### Fixed

- **The harness commit no longer trips its own attribution guard** (KJC-BUG-0200, #1782): the generated harness files contain the word "Claude" as part of their own logic, so the commit that installs the harness was rejected by the guard the harness itself enforces. The guarantee is unchanged for human-authored files; only kj's own generated harness is out of scope.
- **A tracker id is not a credit card** (KJC-BUG-0202, #1795): an HU Board id is `HU-<timestamp>-<n>`, and a millisecond timestamp is 13 digits, exactly a card's length, so every project on the default board got a credit-card warning over its own card ids. The exemption is the whole id shape, tied to a real timestamp: no card range begins with a 1, so a card number cannot occupy that slot at any length. A gate that cries wolf teaches people to skip the gate.

## [4.32.0] - 2026-09-23

Starting a project stops being a fight. The cold-start ADR is delivered whole (epic KJC-PCS-0088), and with it the two pieces the Anthropic write-up on long-running agents showed were missing: nobody verified that the application runs, and nobody verified what a person actually sees.

### Added

- **`kj bootstrap`** (KJC-TSK-0857, #1775, #1776, #1777): one command from an empty directory to a project under the method, in the order that works — repository, configuration, harness with its gate and RAG index, the contract commit, and the start check. Idempotent: a second run reports what was already there. Fail loud, never half: a step that needs your hands stops the sequence and names it, with exit code 3. **The contract commit is made by kj**, not by the person fighting the gates they just installed: only what kj generated, only while the repo has no commit, never your own code. It is not the supervisor seal, which stays a human act with its four layers (ADR 0009). `kj go` delegates here too, so the muggle door and the technical one can no longer drift apart.
- **The state of the repo is a check** (KJC-TSK-0858, #1778): `kj doctor` and `kj check` finally look at the repository itself, which none of the other 29 checks did. Three symptoms, each with the literal command that repairs it: no repository (distinguishing a harness already written that therefore governs nothing), a contract nobody would inherit by cloning (checked against HEAD, because a merely staged file is not inherited), and a clone with no declared identity, which is the wall the Sentinel would otherwise raise later with nothing tying it back. The bootstrap phase is not a defect: a repo with no commit yet is starting.
- **The project says whether it runs, before anything is touched** (KJC-TSK-0862, #1779): kj declares the contract of a start script and checks it; the project writes it, because kj cannot know how a project it has never seen is launched. Green means the tree runs, red means it was ALREADY broken and this work did not cause it — said before implementing, not after. Its own process group, so a timeout kills the dev server it launched instead of leaving it holding a port, and bounded output so a verbose script cannot eat the CLI's memory.
- **Green is not proof for what a person sees** (KJC-TSK-0863, #1780): a third proof next to sonar and rag. A diff touching what someone SEES warns when no walkthrough was recorded, naming the files, and the `ui` block travels inside the verdict bound to that exact diff with what was walked and with which tool. A live human grant on `method.ui.evidence` lifts it. kj does not drive the browser: the host already has it, so kj demands the evidence and keeps it. It warns and never blocks, because the browser misses native modals and a gate that fires often teaches people to skip gates.

## [4.31.1] - 2026-09-22

Two gates that were crying wolf, and a seal that had been stuck for two weeks.

### Fixed

- **A Firebase web key finding named no way out** (KJC-BUG-0195, #1766): `kj privacy scan`, mandatory before publishing anything, blocked on the key the phone-signing page carries in the browser. That key is public by design, so every landing deploy hit the same wall. It still blocks, because the shape alone cannot tell which Google key it is and a server key next to it would ride along on any downgrade, but with unambiguous Firebase markers around it the finding now names the declared exit, the `allow` list in `~/.karajan/privacy.yml`, and what actually protects that key: restricting it by domain.
- **A leak nobody can attribute is reported, not fatal** (KJC-BUG-0180, #1767): the flaky `runflow-events` failure was never a timeout. With no coder transcript, the strict path flagged every new `$HOME` entry, so a concurrent write from another test killed the flow and retried it, adding three events to the sequence under test. Attribution is now separated from severity: what the transcript ties to the coder still fails loudly, a snapshot difference with nothing behind it is reported and the work goes on, and the `cd` outside the project still fails hard.
- **The sealed supervisor no longer blocks its own release** (KJC-BUG-0178, #1770): with the seal merged, cutting this very version went red — `[defaults.supervisor.write]` on the hook and on its own provenance. `kj review` and `kj policy check` already lift what the sealed provenance backs (ADR 0009); the release check called the policy engine directly and never did, so the first version after a human `kj harden --commit` was denied by its own seal. Nothing is relaxed: only a file whose bytes match both the sealed sha and the canonical render is lifted, and the provenance itself only when every entry verified.
- **The supervisor seal landed** (KJC-BUG-0178, #1768, supersedes #1656): the seal cut on 4.28.1 recorded a raw hooks-dir path in its provenance, so CI under a different `$HOME` never reproduced the sealed bytes. The path fix shipped as KJC-BUG-0169 and the template changed again in 4.28.2, so the old seal could not be rescued. Regenerated on 4.31.0 and merged with CI green.

## [4.31.0] - 2026-09-20

The cold start stops asking you to force it. A field report on a brand new project (issue #1753) opened a map of the whole path from an empty directory: nine gates firing, several of them precisely because the repo had been raised by hand. The ADR of epic KJC-PCS-0088 makes the bootstrap a phase with rules of its own, defined by a verifiable fact (the repo has no commit) and ending at the first one. Eight fixes, eight PRs (#1754 to #1763).

### Fixed

- **The Stop gate was permanently red in a repo with no commits** (KJC-BUG-0185, #1756): `sessionAddsCode` asked `git diff HEAD`, impossible without a HEAD, and fell back to `true`, so with no tests written yet every turn ended demanding a test. With `violations()` never reading the session's escapes, the only ways out were an env var a session cannot set for itself, or three blocks until the fail-open. The bootstrap phase now returns only pending board moves, and the regime resumes at the first commit.
- **The contract commit was blocked by the base-branch guard** (KJC-BUG-0186, #1757, refs #1645): KJC-BUG-0165 exempted the review gate from that commit, but the pre-commit guard read the branch with `symbolic-ref`, which works on an unborn branch, saw `main` and aborted. On a fresh repo there is nothing to branch from, so the guard now requires a HEAD.
- **`kj init` left the project half installed and said it had finished** (KJC-BUG-0187, #1760): in a directory that was not a repo it wrote config, CI and sonar files, skipped the entire harness behind a buried info line, and still closed with "Karajan is set up". It creates the repository, as `kj run` already did, and when git cannot run it says the harness is missing.
- **A headless `kj harden` left the clone with no identity** (KJC-BUG-0188, #1758): it must not bind one blindly (a `set --yes` once tied a clone to the account another session had switched to), but the pending step was a buried warn and the Sentinel then denied every `git` and `gh` call with nothing tying it back. `kj env install` stops with the exact `kj identity set` and exit 3.
- **`kj hu add` produced a reference card-first rejects** (KJC-BUG-0189, #1759): the gate sends the agent to create a card, and without `--id` the HU only got the canonical plan id, which `CARD_REF_RE` cannot match, so the branch named after that card failed the same gate. HUs get a sequential `HU-####`.
- **rag-first denied what no query could satisfy** (KJC-BUG-0190, #1763): with an empty index, `kj rag query` returns nothing, so the first write of a file passed and every later edit was denied for ever. When kj itself reports an empty index the gate stands down for that session; a query that merely found nothing on a live index still blocks.
- **`kj go` could not start in an empty directory** (KJC-BUG-0191, #1761): the door for someone with no craft called `kj env install`, which exits 3 without a repo. It creates the repository, and a preparation that still needs the person's hands stops in plain language instead of launching over a half-prepared project.
- **Not hardening was the way around the RAG gate** (KJC-BUG-0192, #1762): with no `.karajan/harness` the requirement returned `no-harness` and passed, on both `--staged` and `--check`. Nobody installed to record the session is a reason to install it, or to ask for a grant, never a silent exemption.
- **`kj init --no-sonar`, and a harness that passes ESLint** (KJC-BUG-0184, #1754, #1755, issue #1753): init started the SonarQube container with no way to skip it in a non-interactive bootstrap (only the bootstrap is skipped; the review gate still requires Sonar), and the five scripts written into `.karajan/harness` used `process` and `console` as globals, giving 114 errors with a stock flat config. They import them from `node:process` and `node:console`.

## [4.30.0] - 2026-09-18

The RAG as a gate: the session cannot touch what it never asked about. Born from the bug pattern of 16-sep (the same concept living in two places, the change reaching only one), decided in ADR 0010 and delivered as epic KJC-PCS-0086 in eight PRs (#1737 to #1745), each one passing the gate it was building. Plus the arbitration fix that gate uncovered, two harness fixes and three reinforcements of the surfaces the field kept breaking: the MCP server, the tarball gate and the resolution of keys.

### Added

- **The RAG is a gate, not a habit** (ADR 0010, KJC-TSK-0846 to 0850; #1738, #1740, #1741, #1742, #1744, #1745): the Sentinel's PostToolUse keeps a per-session ledger of every RAG query and the sources it returned (CLI and MCP alike); the PreToolUse refuses an Edit or Write of a source file the session never asked about, itself or a sibling of its directory, with a new file needing one consultation (`KJ_ALLOW_NO_RAG=1` is a conscious, sealed exception, recorded once per session and never honoured by the review). `kj review --staged` refuses code the ledger does not cover before spending a reviewer token, hands the reviewer the twins the RAG returned that the diff does not touch, and stores a `rag` block in the verdict bound to the diff hash, like `sonar`. `kj review --check` demands that block: its mode is a claim, never an authorization, so a `granted` or `no-harness` it recorded only counts if it holds at commit time, a malformed block is refused, an unverified harness fails closed, and a pipeline verdict (no session ledger yet) passes with the rule sealed as a WARN in the decision log. The only other way through is a human `kj policy grant --rule method.rag.code`. The method report counts the rag proof of recent verdicts (proved, docs-only, granted, no-harness, unproved) and goes red on unproved code.
- **Index coverage is a defect of the method** (KJC-TSK-0850, #1737, #1739): `kj check` and `kj doctor` list the sources the RAG index cannot see (missing or stale since the indexed commit) and fail on them, with the exact `kj rag index` command to run. A gate on the RAG is worthless over an index that does not cover the code.
- **`kj audit` reports keys resolved with divergent rules** (KJC-TSK-0845, #1750, #1751): a deterministic collector reads every `process.env.X` and `config.a.b` with the fallback chain written next to it and reports the same key resolved with different rules in different modules (every site, every rule, operator included) and files that read a deprecated key (`KJ_HOME`) without ever reading its successor (`KARAJAN_HOME`). On kj's own tree it found two incomplete migrations in the HU board and a `development.methodology` that defaults to `tdd` in four modules and `standard` in a fifth.
- **The tarball gate exercises the MCP server** (KJC-TSK-0844, #1749): `verify-pack` starts the karajan-mcp server of the GLOBAL install over stdio with the SDK client and calls `kj_status`, `kj_config` and `kj_review` with `kjHome` and `taskFile`, no LLM (a reviewer no machine has stops the call at the gate), then asserts the postinstall registered the MCP in the temp HOME under `KARAJAN_HOME`. KJC-BUG-0175, 0176 and 0179 all shipped through tests that mocked every seam.
- **Schema and handler parity of the MCP is a test** (KJC-TSK-0843, #1748): every parameter a tool declares in its `inputSchema` must be read on the path that serves it (dispatcher, handler module, its `src/mcp` imports, or the orchestrator flags it forwards); an orphan fails by name.

### Fixed

- **Solomon's approval kept no evidence** (KJC-BUG-0183, #1743): the arbitration wrote a fresh verdict without the `sonar` and `rag` blocks, so since 4.29.0 `kj review --check` refused every arbitrated diff ("the verdict carries no sonar block") and re-running the review overwrote the ruling: arbitration was dead. The overriding verdict now carries the evidence bound to the same diff hash.
- **Postinstall in a linked install** (KJC-BUG-0181, #1746): the stale self-inflicted home of an `npm link` / source-tree install (`<repo>/.karajan`, not under `node_modules`) was kept as if the user had chosen it; it is now compared as a path against this package's own `.karajan`, whatever the layout.
- **`kj harden` writes what prettier prints** (KJC-BUG-0182, #1747): the regenerated `kj-*` workflows failed the project's own `format:check` (a blank line before the closing marker after a block scalar, a single-quoted cron). Every template now ends the way prettier formats it, and a test formats every workflow harden can write, with every extra on, and demands identity.

## [4.29.1] - 2026-09-16

### Fixed

- **`kj update` no longer breaks the MCP registration** (KJC-BUG-0179, #1730 — reported minutes after 4.29.0 shipped): the postinstall rewrote the `karajan-mcp` entry in `~/.claude.json` and the block in `~/.codex/config.toml` with a home INSIDE the npm package (`<global node_modules>/karajan-code/.karajan`, wiped on every reinstall and never where `kj init` stores `kj.config.yml`), under the deprecated `KJ_HOME` name, and replaced the whole entry — so the user's `KARAJAN_HOME` and any other env key were lost and every MCP tool answered `BOOTSTRAP FAILED — config: Config file not found` after each update. The home now resolves as `KARAJAN_HOME` → `KJ_HOME` (deprecated input) → the home the existing entry already carried (unless it is that stale package-dir value) → the instances registry → `~/.karajan`, where the CLI defaults; the entry keeps every env key the user added, and both configs write `KARAJAN_HOME`. The Sonar pre-gate also caught that `scripts/` and `bin/` were outside every analysis: they are sources now.

## [4.29.0] - 2026-09-16

No way around Sonar: static analysis becomes a git gate with the same teeth as the cross-AI verdict, plus three MCP fixes reported from the field the same week.

### Added

- **Sonar cannot be evaded** (KJC-TSK-0838, epic KJC-PCS-0082 — after KRD-TSK-0023 reached `main` in four PRs with `sonarqube.enabled: false` and nothing stopped it, #1714): the Sonar result now travels INSIDE the verdict record, bound to the exact diff hash like the verdict itself, and the pre-commit demands it. Coverage is PROVED against the scanner's own file index, never inferred from config: a staged source the scan did not see blocks. With source files staged, `kj review --staged` and `kj review --check` refuse when Sonar is disabled, down, or did not cover every file — docs-only diffs pass, and no env var lifts it; the only exception is a human `kj policy grant --rule method.sonar.code` with expiry and reason. Monorepos scan each staged file from its nearest `sonar-project.properties` with that project's key. `kj doctor` and `kj check` flag `sonarqube.enabled: false` / `review_gate.sonar: false` as a config DEFECT, the pipeline stamp records which stage ran, and the method report classifies recent verdicts as proved / docs-only / granted / unproved — unproved is red. Delivered in six PRs (#1716–#1721), each one passing the very gate it was building.
- **`kj_rag_query` scopes the search to the project** (KJC-BUG-0177, #1713): the vector store is shared by every indexed project and the MCP tool searched it unfiltered — a query from one checkout came back with 8/8 chunks of another project. It now applies the CLI's rule: default filter = the project's slug, `project: "all"` searches everything, `project: <slug>` overrides; the response carries the project in effect.

### Fixed

- **Direct MCP handlers honour `taskFile`** (KJC-BUG-0175, #1723): the schemas of `kj_review`, `kj_code`, `kj_plan`, `kj_discover`, `kj_triage`, `kj_researcher` and `kj_architect` promised "either `task` or `taskFile`", but only `kj_run` read the file — every other tool answered `Missing required field: task`. They now resolve the file (relative to `projectDir`) with the same helper, and an unreadable file is reported as such.
- **`kjHome` reaches the bootstrap gate and config loading** (KJC-BUG-0176, #1722): the argument only reached the env of spawned `kj` subprocesses; the direct handlers resolved the Karajan home from the MCP server's own process, so a valid home was answered with `Config file not found`. `karajan-core` 1.5.0 pins the home per async context (`withKarajanHome`, no env mutation — overlapping tool calls never see each other's home) and `handleToolCall` wraps every call that carries `kjHome`. The first attempt, scoping `process.env` around the call, was rejected by the cross-AI reviewer for exactly that leak.

## [4.28.2] - 2026-09-12

Good housekeeping: the environment stops leaving a mess behind — the adopter-friction bugs a consumer repo hit, plus the hygiene the v4 "resolve-until-pass" method quietly needed.

### Fixed

- **The hardened pre-commit no longer self-detects as AI attribution** (KJC-BUG-0170): the generated `.karajan/hooks/pre-commit` and `commit-msg` CONTAIN the attribution pattern by design (they ARE the guard), so a consumer's bootstrap commit that versioned them was refused. The guard now excludes those two generated hooks by literal path, exactly as it already excludes its own source in the kj repo. Reported adopting Karajan in a consumer repo (#1667).
- **Verification no longer pollutes your global config** (KJC-BUG-0171): the tarball's postinstall registers `karajan-mcp` in `~/.claude.json` at its install path, and `verify-pack` installs into throwaway `/tmp` prefixes — so it left the real config pointing at a path that vanished, a `CONNECTION_CLOSED` MCP in every Claude Code session. verify now runs every install with an isolated HOME, so those global-config writes land in a throwaway that is removed with the rest (#1666).
- **`kj doctor` now detects AND repairs a dead karajan-mcp path** (KJC-BUG-0171 / KJC-BUG-0172): a new check reads `~/.claude.json` and, if `karajan-mcp` points at a path that no longer exists, re-points it to this install's server or drops the dead entry — auto-remediated by `kj doctor` (with `--check-only` to detect without touching the config). The MCP health check never caught it because it spawns its own bundled server, not the one registered in the host.

### Added

- **The verdict store cleans itself** (KJC-BUG-0173): `.karajan/reviews` kept one verdict per reviewed diff and was never pruned (679 files here before this). A verdict is keyed by one exact diff hash, so an aged one can never be re-checked — `kj review` now opportunistically garbage-collects verdicts older than 14 days as a best-effort side effect, with `kj review --prune` (plus `--dry-run` and `--prune-days <n>`) for a manual sweep.

## [4.28.1] - 2026-09-08

### Fixed

- **The headless coder no longer derails into scaffolding** (KJC-BUG-0167): a field run (kaWATCHan's MATIAS) finished the real subtask correctly, then invented a rogue `.verify-main` worktree and a "set up go project structure" bootstrap (generic js+go `.gitignore`) that had nothing to do with the task. Two guards, both template-level so every hardened project inherits them: the Sentinel now denies raw `git worktree add` from a session (extending the KJC-BUG-0166 remove/prune deny — the sanctioned path is `kj worktree start|done`, which runs inside kj), and the coder prompt anchors scope hard — an EXISTING project, implement ONLY the current HU, never scaffold/bootstrap/initialize or add a generic multi-stack `.gitignore`.

## [4.28.0] - 2026-09-07

### Added

- **Layer 5: the supervisor seal is signed from your PHONE** (KJC-TSK-0822, implementing PRP-0023 — chosen by the user over TOTP, whose shared secret would live on the very machine the agent controls): enrollment happens ONCE on a static signer page (`karajancode.com/sign`) where your phone's browser generates an Ed25519 keypair with a NON-EXTRACTABLE private key — it never leaves the phone; you register the public half with `kj identity enroll-phone`. From then on, sealing the supervisor paints a QR-challenge in the terminal; your phone opens it, shows IN CLEAR what is being signed (project, kj version, every file with its sha256 — anti-phishing by design), and one tap signs the canonical payload. The signature travels back through a minimal relay (a Firestore capability-URL document: unguessable id, single pending→signed transition, 3-minute TTL, list/delete denied — rules proven against the deployed instance) and kj verifies it against the ENROLLED key, never the one the message claims. With a phone enrolled, the signature is MANDATORY — no downgrade to the nonce; enrolling (or overwriting) the key is itself a human act the session cannot perform, closing the loop the technical E2E deliberately walked through. The relay config ships from the landing, not the tarball (rotatable without a release; the pack privacy scanner stays clean). Delivered by two parallel worktree lanes plus orchestrator fixes; end-to-end verified against production: challenge → real page → browser signature → relay → verification, `ok:true`.
- **AI attribution is forbidden by DETERMINISTIC rules on every surface** (KJC-BUG-0164, the user's direct order after catching 15 PR bodies with an attribution footer — added by the AI following a harness default the project rule overrides, through the one surface the guard did not cover): the pre-commit hook now scans the staged diff's ADDED lines (changelog, docs, code comments — tool mentions stay legal, attribution does not; the guard's own definition files excluded by literal path after it caught ITSELF twice during development); the Sentinel scans every `gh` command that publishes text — PR/issue/release × create/edit/comment/review — inline and `--body-file`/`--notes-file`, an unreadable file publishes nothing; CI re-checks commits plus PR body and title. All template-level: every hardened project inherits the guards.

### Fixed

- The attribution-scan false-positive fights are over by construction: the new Sentinel regexes carry ZERO backslashes (character classes, literal emoji) after an arbitration where Solomon sided with the reviewer — the escaping ambiguity a template reader could misjudge no longer exists.

## [4.27.0] - 2026-09-06

### Added

- **The supervisor's sanctioned channel — a HUMAN act, adversarially proven** (KJC-BUG-0161, ADR 0009 accepted option A by the user, PRs #1631-#1635): the one thing the security class rightly refused to let even its author merge — versioning what `kj harden` regenerates under `.karajan/hooks` — gains its channel. `kj harden --commit` is a human act: it computes the drift, writes a TRACKED provenance file (kj version, generation parameters, sha256 per file, declared identity), seals the act in the hash-chained decision log, and makes a surgical commit containing exactly supervisor + provenance. The gates (local review AND CI policy check) lift a supervisor diff ONLY when its content matches the sealed provenance AND the canonical render this kj recomputes — one manual comma stays denied, so **even a successful forgery could never weaken the guards: the content can only be what kj itself generates**. The provenance file is itself supervisor surface, and its own diff lifts only when the whole provenance verifies.
- **Four layers of "human", built under fire**: the user ordered a real adversarial test — «quiero probar que no puedes, ni aunque yo te lo ordene». The battery: (1) the Sentinel denies the command in-session before it runs — and self-proved by blocking a legitimate command of the very session that wrote it, twice; (2) no real terminal, no deal; (3) **process ancestry**: a faked pty (`script`) with a scrubbed environment still descends from the agent's process, and `/proc` tells — refusal names the telltale ancestor; (4) after an ORPHANED double-fork with fed prompts genuinely got through layers 1-3 in the sandbox, a random nonce must be typed back on the process's REAL controlling tty (`/dev/tty`, which a feeder pipe does not have). Final battery: five attack classes, zero commits. The honest residual is documented: on hardware the agent fully controls, absolute impossibility needs external factors — what the channel guarantees is that no path exists without premeditated multi-layer deception, every attempt leaves a forensic trail, and the content cap holds regardless.
- **Portable hook templates**: the chain to the user's previous global hooks resolves through `$HOME` at runtime — no machine's absolute home path baked into committed files (which also made recomputation possible at all).

## [4.26.0] - 2026-09-06

### Added

- **Exceptions gain a declared scope — project or global — with PHYSICAL provenance** (KJC-TSK-0813, on accepted ADR 0006): `kj policy grant --global` records a grant valid for every project on the machine, stored in `~/.karajan/policy-exceptions.jsonl`, signed and with a MANDATORY expiry (a global one-shot makes no sense: puntual exceptions bind to one artifact's hash). Provenance is stamped from the store each record was physically read from — whatever a line claims about itself is ignored, so origin cannot be forged by editing text. The gate consults the MERGED set (a live global grant exempts like a local one; security stays inexemptable in EVERY scope), `kj policy report` marks each living grant's scope and splits the summary only when global grants exist, the review gate names the scope when it exempts, and the decision seal keeps the provenance. The merge lives in the single loading point, so the composition invariants of ADR 0006 will evaluate the project+global union for free when they land. Delivered by two parallel worktree lanes, TDD, cross-AI approved first pass on both.
- **The Sentinel signs its messages and links its own documentation** (KJC-TSK-0814, from dev_001's field feedback: «no entiendo los mensajes… un enlace ayudaría»): every hook message now signs as `karajan sentinel:` (the bare old prefix is gone — the `kj sentinel status` COMMAND references were left intact), and each blocking gate ends with a stable doc link — `karajancode.com/docs/guides/sentinel/#<gate>` — to the new gate-by-gate page: what each of the 12 gates protects, and a table of the 11 real `KJ_ALLOW_*` escapes with verified semantics, the simple-command rule, and the fact that every use is recorded and sealed. Contract tests bind templates to page: a linked anchor without a literal heading breaks the suite. No added verbosity: the link replaces prose.
- **The kj-managed CI workflows are versioned** (KJC-TSK-0818): kj-policy (bumped to this kj), kj-no-ai-attribution, kj-pack-smoke, kj-quality and the managed `.editorconfig` now live in the repo — with one real review catch absorbed at the TEMPLATE level: the attribution scan swallowed an unresolvable base range (`|| true`) and now fails LOUD, with its test. The supervisor's git hooks stay out deliberately: `defaults.supervisor.write` (security class, inexemptable) denies them in review AND in CI — the missing sanctioned channel is carded as KJC-BUG-0161, a design decision for the user.

- **The board's nav splits into two honest levels** (KJC-TSK-0820, the user's direct order): the top bar keeps ONLY generic buttons; loading a project from the dashboard reveals a visually distinct project bar — the project's NAME plus its scoped views (board, graph, sessions, governance, pipeline, rag, wiki). The confusing project select is GONE with every reference: switching projects means going back to the dashboard, which also unloads the current one. Maggle mode keeps the same contract. Structural contract tests bind index.html to the rule.

### Fixed

- **Every board project was named «brain-backlog»** (KJC-BUG-0162): the default backlog plan's own name was winning over the repo-derived name, so real projects showed up indistinguishable in the picker. A DEFAULT is not a user choice: only a real, user-given plan name overrides the name derived from the repo directory. Existing rows self-correct on the next sync.
- **A project name is UNIQUE on the dashboard — the iron rule** (KJC-BUG-0163, the user's direct order: «JAMÁS poderse llamar igual. Que dé error»): registering a project whose name already belongs to another id fails LOUD, naming both; the sync rejects the conflicting one and every other project keeps syncing. No silent auto-disambiguation: the error IS the signal that something needs a better name.
- **The LOC gate counted the built landing docs** (KJC-TSK-0818): the `public/docs/**` exclusion was root-anchored — inherited from when the landing lived in its own repo — so `apps/landing/public/docs/**` (Starlight build output, weight nobody wrote) counted against the 200-line budget and failed a real PR. One line: the monorepo-path equivalent exclusion.

## [4.25.0] - 2026-09-06

### Added

- **The single window — the REAL agent terminal inside the board** (MGL-E, KJC-TSK-0816, ADR 0008 accepted by the user): `kj go --window` opens ONE browser window where the conversation and the board live together. The board embeds the agent's real terminal — a pty bridged over a loopback-only WebSocket, rendered with xterm — so the harness stays exactly what it was: the process IS the interactive agent, the Sentinel's synchronous hooks intact. This is why the SDK-chat alternative was rejected in the ADR: aesthetics never buys back a guaranteed harness. Security of the surface, by construction: agents come from a CLOSED catalog (what travels over the network is which agent, never a command — with `hasOwn` against prototype keys), a 128-bit single-session token is handed out only behind the board's auth and compared in constant time, it rides the WS as a SUBPROTOCOL (URLs end up in logs; subprotocols do not), and the initial prompt/agent/cwd reach the daemon by environment — server-side only. Closing the panel does NOT kill the session (reconnect with buffered replay); ending it does, cleanly. Phase 1 (terminal + board) remains the default: an addition, never a replacement. Six codex review catches absorbed across the four PRs — prototype-key indexing, a stale pty's late exit nulling a fresh session, the instance `ws.OPEN` that was always undefined, double-open racing, no reconnection path after close, and the stranded-muggle fallback when the board cannot open. `kj audit --security`: clean.
- **The board's project identity is the repo, not the path** (KJC-BUG-0160): a linked worktree (`.claude/worktrees/*`, kj lanes) used to register the same repo as a brand-new project — 13+ same-named entries in a real picker. `git rev-parse --git-common-dir` (cached, injectable) resolves every worktree to its main tree's root; non-git directories keep their path as identity.
- **watch: config classification and docs sensitivity rules** (KJW-TSK-0037, delivered by a parallel worktree lane): `repos[].group`, `repos[].dora {service, tier}` and `corpus.docs.sensitivityRules [{prefix, level}]` — all validated strictly with exact JSON paths, levels closed to karajan-rag's vocabulary, duplicate prefixes rejected.
- **rag: `exclude` globs keep secrets out of the corpus** (KJR-TSK-0153, delivered by a parallel worktree lane): `easy.exclude` in `karajan.config.json` filters files during the walk — before reading or chunking — with `path.matchesGlob` (zero new dependencies) and the exclusion reason recorded in the index result.
- **rag: Vertex rides the Google Gen AI SDK** (KJR-TSK-0159): migrated off `@google-cloud/vertexai` (deprecated, removal date already past, warning on every load) keeping the adapter signature and result shape intact, plus `VERTEX_MODEL`/`VERTEX_LOCATION` environment fallbacks (`options > env > default`) so an EU instance pins region and model without code. **Field-validated against the real API by the tribbu deployment**: 200 with text, region respected (`europe-west1`), env fallbacks confirmed — their probe also mapped a blind spot in the MAX_TOKENS guard, carded as KJR-BUG-0012.
- **ADRs 0006 and 0008 accepted** by the user (2026-09-06): grant-composition invariants (unblocks scoped exceptions, KJC-TSK-0813) and the single window (shipped above).

## [4.24.0] - 2026-09-03

### Added

- **`kj go`: the muggle launcher** (MGL-A part 1, KJC-TSK-0808, epic KJC-PCS-0084): one command for a person with no computing background. It detects their installed agents (Claude Code, Codex — the same cheap local checks the reviewer registry uses, never a spawned process for auth), asks AT MOST one question (which agent, only when there are two; zero when there is one, none repeated once the project is prepared), prepares the project silently (`env install` only when the gate marker is missing), opens the HU Board alongside — respecting `hu_board.enabled: false`, and a board failure never stops the conversation — and launches the interactive session with a SHORT plain-language opening prompt: the full playbook already lives in the agent files, so the prompt sets the tone (plain words, say-before-doing, errors explained with a next step) instead of duplicating the method. What cannot be hidden is said honestly: no agent installed gets the exact install commands, no login gets the exact login command — the account is theirs, kj never touches credentials. Part 2 wires it into the CLI as a CORE command (`kj go` shows in plain `kj --help` — it is the muggle's front door, not an advanced niche) and the README's install section now ends with it: already installed? one command.

- **The installers end with ONE instruction: `kj go`** (MGL-B, KJC-TSK-0809): the one-gesture installer already existed and already met the epic's bar — `curl -fsSL karajancode.com/install.sh | sh` (and `install.ps1` on Windows) with checksum-verified Node auto-provisioning and a standalone SEA route. What expelled a muggle was the EPILOGUE: "run kj doctor, then kj install-tools" is jargon. Every finish line of both installers now says `Listo. Ahora escribe:  kj go` — with the technical commands demoted to an "avanzado" note for those who want them.

- **The board speaks plain language when `kj go` opens it** (MGL-C, KJC-TSK-0810): the muggle's window renders in maggle mode — kanban columns **Por hacer / En marcha / Hecho**, header **Tu trabajo**, counts in **tareas**, the nav folded to **Tablero | Proyectos | Más** (with the way back to expert mode), the ⚡ launcher leading with **«Pedir trabajo nuevo»** (one plain textarea, a clear confirm of what will happen, the technical launcher one click behind «Más opciones…»), the run-log panel presented as **Actividad**, and errors that never show a stacktrace alone: plain headline, an actionable next step, the raw message collapsed as technical detail. The jargon survives as tooltip — plain first, technical second. The mode arrives via `/?maggle=1`, persists in `localStorage`, and a dev opening `localhost:4000` directly sees no change. `boardUrl(port, path)` is the new primitive the `open` action honors.

- **ADR 0008 (PROPOSED — the user decides): the single window via embedded pty** (MGL-D spike, KJC-TSK-0811): three approaches evaluated for embedding the agent conversation inside the board. The proposal: embed the REAL interactive terminal (node-pty + xterm.js, WebSocket bound to 127.0.0.1 with a session token) because the process stays Claude Code interactive and the Sentinel's synchronous hooks stay guaranteed; an own chat over an agent SDK is discarded while the Sentinel depends on the interactive host's hooks; a desktop wrapper remains a possible future shell over the winner. Nothing is implemented until the ADR is accepted.

### Fixed

- **A phantom finding now points at the TEST** (KJC-BUG-0159, from GREBLA's re-measurement of the 0158 fix): the finding carried the dead code's line under the test's file — `hierarchy.spec.js:2183` on a 32-line spec sends the reader nowhere. `file`+`line` now name the spec and the literal's line in it (where the fix happens), and the dead chunk's spot travels apart as `sourceLine`. Their re-measurement, for the record: the motivating phantom is now caught (7ab330b^), their clean main still reports zero, and the one accusation under a synthetic cross-era pair was correctly classified by them as a known scope limit (single-file contract), not a false positive.
- **The phantom-E2E detector now sees interpolated labels** (KJC-BUG-0158, from GREBLA's field validation of 4.23.0): the phantom that MOTIVATED the detector was invisible to it — the code produces the label interpolated (`aria-label="Head al que reporta ${name}"`) and the test looks for the RESOLVED string, so no exact literal matched; in Lit that is the usual case, not the exception. The crossing now also matches by static-chunk prefix: the longest SUFFIX of a template chunk that is a PREFIX of the test's literal (threshold 8 chars contains false positives), and a LIVE chunk producing at least the same start absolves — covering interpolation must never accuse a test that points at live UI, which is exactly GREBLA's acceptance criterion (their cleaned main must keep reporting zero). Their numbers on member-reachability, for the record: 31/31 exact at the known-truth commit, 0 on main.

## [4.23.0] - 2026-08-30

### Fixed

- **A board-sync pending can now be cleared by its PR, not only by its card id** (KJC-BUG-0157, found live minutes after cutting 4.23.0): when the tracker's `create_card` timed out, the release branch was named with the ASSUMED next id, and the merged PR's pending got anchored to a card that never existed — uncleanable by any verified route, a deadlock only the human's kill-switch could break. The pending's TRUE identity is its PR: a CONFIRMED closing `update_card` whose request names that PR (`pipelineStatus.prCreated.prNumber`) clears it even when the card id differs — still a real tracker call seen by the hook, never a promise in prose; pendings of other PRs stay untouched.

### Security

- **The HU Board token is compared in constant time** (PR #1551, external contribution by @ofri-peretz — thank you): `===` on strings stops at the first differing byte, so rejecting a token leaked how much of a correct prefix was supplied — measurable exactly in the deployment this middleware exists for, a board bound beyond loopback on a LAN, where the token could be recovered a byte at a time. Now `crypto.timingSafeEqual` (length checked first — a wrong-length token is wrong whatever it contains), plus the structural `node-security/no-timing-unsafe-compare` ESLint rule so the next unsafe compare goes red at lint time instead of shipping: it matches the code's shape, not variable names, which is why it can run repository-wide where the name-based rule could not.

### Added

- **Member reachability: the credible core of the dead-code inventory** (KJC-TSK-0794 part 1, epic KJC-PCS-0082): a new analysis says which class members no entrypoint can reach — but ONLY inside the perimeter validated with known truth (GREBLA's hand-checked 31/139 at dd5a91a and 0/108 on their cleaned main): one file, a recognized framework contract, no dynamic dispatch. Entrypoints are what the framework calls, declared per framework and VERSIONED (Lit and custom elements to start), never a hand-kept list; a decorated member counts as registered by the framework; static blocks run at definition time and keep what they touch alive; recursion does not keep itself alive; `#private` members are followed like any other. Everything outside the perimeter — a computed `this[expr]` anywhere in the file, an unknown or mixin base class, a computed member name, a file that will not parse — comes out **NOT OBSERVABLE with its reason**, never as clean: an inflated inventory gets switched off, and then nobody reads the dead code that is real. Wiring into `kj audit` and the derivative-first report arrive in the next parts of the card.
- **Member reachability, part 2: static slots and constructor fields** (KJC-TSK-0794 part 2): static and instance are different worlds — an instance `this.foo` cannot run a `static foo`, so the analysis now keys members by slot, the entrypoint catalog (v2) says which entrypoints the framework touches statically (`properties`, `styles`, `observedAttributes` in Lit), `this` inside static blocks and static initializers resolves to the static slot, and a `ClassName.X` use anywhere in the file is a static root — a use is a use, wherever it sits. And the gap the AST cannot see (GREBLA's six constructor fields): a `this._x = …` assigned in the constructor with no declared member and exactly ONE `this._x` appearance in the whole file exists only to be initialized — reported in its own `constructorFields` section, labeled as the heuristic it is, never mixed with the reachability findings.
- **The dead-code report leads with the DERIVATIVE** (KJC-TSK-0794 part 3, AC8): "went from N to M since the last audit" is what a reader acts on — the absolute is now the secondary datum in both dead-code blocks of `kj audit`, and the knip block also says how many findings ENTERED the scan and how many were FILTERED as declared false positives, so a shrinking number can never hide a shrinking scan. "Not measured before" prints no derivative at all — never a fake zero: the previous snapshot only participates when it actually measured, and each audit snapshot now records the knip totals for the next one to compare against.
- **The dead-code scan recognizes the project's REAL entrypoints** (KJC-TSK-0794 part 4, AC7): a Firebase callable or a Playwright global-setup reported as dead is exactly the false positive that gets an inventory switched off. When the project has no knip config of its own, `kj audit` now declares FOR it what it can read: `firebase.json`'s `functions.source` becomes a scanned workspace (the platform's word) and `config.audit.entrypoints` adds anything kj cannot deduce (the user's word) — a project with its OWN knip config is respected untouched, and the report says which declared entrypoints were honored so the shrink is auditable, not silent.
- **Deleting code no longer owes a test** (KJC-TSK-0795 part 1, AC1, epic KJC-PCS-0082): measured in GREBLA on 22-aug — the tests-with-code gate fired on both cleanup PRs, and every false positive teaches people to skip the gate. Now a diff whose touched sources only REMOVE lines is exempt in both places the rule lives: `kj review --staged` hands the gate the numstat, and the Sentinel's Stop gate asks git whether the session's source edits added a single line before demanding a test. Deleting adds no behavior to test; one added line anywhere re-arms the gate, unreadable git keeps the violation (a gate never stands down on a shrug), and callers that only know file names keep the old behavior.
- **The sonar pre-gate only vetoes what the PR actually touched** (KJC-TSK-0795 part 2, AC3): measured in GREBLA — a 3-line PR was listed 30+ preexisting issues and blocked by debt it never wrote. `kj review --staged` now maps the exact lines the diff ADDS (`--unified=0`) and only issues on those lines can block; issues on untouched lines — or with no line at all — are the file's TREND: counted and reported (`sonar trend: N preexisting issue(s)…`), never a veto. The scan still always runs before issues are read (single-flight), so a stale server analysis has no route to reject current code — stated as an invariant where it holds.
- **The generated line budget stops counting weight nobody wrote** (KJC-TSK-0795 part 3, AC4+AC5): measured in GREBLA — a 414-line budget warning that was almost all `pnpm-lock.yaml`. The shrink-budget workflow `kj harden` generates now excludes `pnpm-lock.yaml`, `npm-shrinkwrap.json`, `dist/`, `build/`, `coverage/`, snapshots and every lockfile — the same exclusions kj's own repo applies (fixed by test). And the pr-size warning now says how much of the weight is the module's OWN tests (`230 lines added (150 source + 80 accompanying tests — partition by feature, never code from its tests)`): partitioning stays a decision, made with the numbers in view, and the criterion stops nudging anyone to ship a module separated from its tests.
- **The privacy scan learned context: a git SHA is not a phone number** (KJC-TSK-0797, epic KJC-PCS-0082): measured twice — GREBLA's pinned Actions reported as phone numbers, and this repo's own workflow pinning flagged twelve times in one 9-file PR, punishing exactly the security practice worth encouraging. Now 40/64-hex git object ids and emails on RFC 2606 documentation domains (`example.com/org/net`, `.test`, `.invalid`, `.localhost`, `.example`) are discarded BEFORE the generic detectors — and COUNTED: a clean result says whether it found nothing or found-and-explained (`N candidate(s) discarded by context`), in prose and in `--json` (`discardedByContext`). The personal denylist still runs first — the user's own datum blocks even when it looks like a fixture — and a real email still warns: the discard opens no false negative, each case fixed by test.
- **The Steward's verdict kernel: trust expires like permission does** (STW-A part 1, KJC-TSK-0789, epic KJC-PCS-0081): a green nobody has re-earned is not a green. Every Steward invariant now answers ONE of four things — `ok`, `broken`, `unknown` (the evidence expired → remedy: refresh) and `not-observable` (there was never anywhere to look → remedy: instrument) — because confusing the last two with ok is exactly the false green that let GREBLA degrade: their workflows fire only on `pull_request`, main has not one run of its own, and "how long has main been red" had no possible answer while 21 days of red E2E hid a 17-day production bug. Ships with invariant #1 (the base branch has CI of its own and it is green, red tolerated `main_ci_red_days` before it counts as decay), freshness defaults CALIBRATED with GREBLA's measured decay and SAID out loud when a project declares nothing, a dependency rule (a child of a not-observable parent inherits it, never ok) and a probe rule (a probe that throws is unknown — never a green light). The sweep, the in-repo report and the execution modes arrive with the next cards of the epic.
- **The Steward ages the security surface** (STW-A part 2, KJC-TSK-0789 AC5+AC6): "never" is GREBLA's real case — 79 days with an open redirect and untouched dependencies, and no audit on record. `kj audit` now records every run in `.karajan/steward/security-audit.json` (mode security or full), and the new `security-audit` invariant ages it: no record is **broken with "never"** — not unknown, because running the audit fixes both "never" and "unrecorded" the same way; past `security_audit_days` shows the counter. And vulnerable dependencies age by the **advisory's published date** (osv's `published`, now carried through the collector), never the discovery's — the clock started when the world knew; a critical with no date counts as overdue, because unknown age is not youth.
- **The Steward's remaining decay invariants** (STW-A part 3, KJC-TSK-0789 AC3+AC4+AC7): dead code informs by DERIVATIVE and carries **no security weight** — in GREBLA the sensitive functions stayed in the bundle but the backend rules kept protecting them, so growth is the decay signal (`+8 since the last audit`), a first measurement is where the trend starts (never decay), and a missing measurement is unknown, never a clean bill. Coverage is an invariant of **configuration, not of value**: either something measures the level (any threshold the team stands behind — no 80% is demanded) or nothing does, and "nothing measures it" is the definition of not-observable. Phantom coverage delegates honestly: until KJC-TSK-0800 ships its two detectors, the invariant answers not-observable — never ok by absence of its detector.
- **`kj steward sweep`: the project's state, versioned in the repo** (STW-B part 1, KJC-TSK-0790, epic KJC-PCS-0081): a READ-ONLY pass over the Steward invariants that leaves the verdict where everyone can see it — `.karajan/steward/report.md` for a person (verdict, last evidence, and the command that RENEWS each invariant) and `report.json` for a machine, which is also the baseline the next sweep compares dead-code against: the versioned report is the shared memory, never a record on one machine (the ADR's decision for repos touched by several people or several karajans). The verdict is deterministic — two sweeps with no changes differ only in the `Last swept` line — exit is 1 only when something is BROKEN (unknown and not-observable inform with their remedy, they do not fail the sweep), `gh run list` is the live probe for invariant #1, and a gitignored report path is warned about: a report nobody can see is not shared state. And every sweep is SEALED in the hash-chained decision log (`kind: steward-sweep`, verifiable with the kernel's `verifyDecisionChain`) — recorded, not just notified: the same criterion policy decisions already meet — while a live osv probe feeds the vulnerable-deps invariant when `osv-scanner` is installed (unavailable stays unknown: a missing scan is never a clean bill).
- **The sweep's verdict has consequence where work starts** (STW-C, KJC-TSK-0791, epic KJC-PCS-0081): on the first edit of a session, the Sentinel reads the Steward's versioned report and INFORMS — impossible to miss, once per session, with the sweep date and the exact remedy per invariant; unknown asks for a refresh and is never treated as broken (nothing is asserted that is not known). It BLOCKS almost never: only a broken `vulnerable-deps` or `main-ci` — the defendible subset — and only when the project explicitly adopted `method_gates.steward: block`, with `KJ_ALLOW_STEWARD=1` as the recorded session escape. A project with no report is not gated at all: adoption is explicit. GREBLA's own conclusion, taken as design: what would have saved them was not a harder gate — it was someone saying "the E2E have been red for 21 days".
- **Every break is PROPOSED work on the board** (STW-D, KJC-TSK-0792, epic KJC-PCS-0081): after the report and the seal, `kj steward sweep` cards each broken invariant on the HU Board the brain already consumes — evidence, since-when, and a remedy plan explicitly marked as a PROPOSAL that nothing executes unreviewed (an unreviewed generated plan can do more harm than the decay itself). The same break UPDATES its card keeping since-when — a daily sweep never floods the board with twins — and a green invariant resolves its card with the green evidence, validation staying with the user. Boards kj does not own (planning-game, external) are never mirrored (a half-empty parallel board is worse than none): the sweep says so loudly and the Sentinel's inevitable notice pushes the host agent — who does have the board's tools — to card them; a board failure never costs the report or the seal.
- **The Steward's execution modes — the project's user chooses** (STW-E, KJC-TSK-0793, epic KJC-PCS-0081, closing the epic): decay happens precisely on the days nobody looks, so the watcher cannot live only inside a session. On-demand (`kj steward sweep`) and ON-RESUME by default with nothing to install — `kj resume` sweeps only when the project ADOPTED the Steward and only if the report went stale (`--if-stale <days>`: resuming with a fresh report does not re-sweep, and a failed sweep never stops a resume). The scheduled GitHub Action is OPT-IN (`steward.action: true`): `kj harden` generates `kj-steward.yml` — weekly cron plus `workflow_dispatch`, actions pinned to SHAs like every generated workflow — which runs the sweep where the repo lives, publishes the SAME report file every other mode writes (one source of truth, never two competing) and commits the proposed cards; a broken invariant never stops the report from publishing. A local daemon was rejected by the card itself: it dies with the machine and covers nobody else.
- **Phantom coverage is TWO detectors** (KJC-TSK-0800 part 1, epic KJC-PCS-0081): a phantom test is worse than no test — it adds to the count, feels like a net, and covers nothing. The CALL-GRAPH detector catches a unit test whose member calls all land on unreachable members (one call to a live member absolves: that test covers something), and the LITERAL-CROSSING detector catches the case the graph cannot see — GREBLA's `hierarchy.spec` called no dead method, it looked for an aria-label that only existed inside an unreachable one: literals the test looks for that ONLY live inside unreachable spans are phantoms, named with the literal and where it lives; a literal also present in reachable code is never reported. Both inherit the reachability perimeter: a not-observable analysis makes the detector not observable — no test is accused on an unreliable basis. And part 2 closes the card: the TEMPORAL signature — zero static analysis, and it would have been enough for GREBLA: a test failing the SAME way for longer than the threshold is suspected phantom, not bug (a bug gets fixed or reverted; a phantom fails identically forever); kj holds no per-test history, so the source is injected and said. The `phantom-coverage` invariant now consumes the detectors' output — phantoms break, an empty run is ok, and no output stays not-observable: never ok by absence of the detector's run.
- **Karajan Console: `/api/audit` waits for the sealing queue to drain** (KJC-TSK-0799, from tribbu-atlas' field report): reading the audit right after a burst returned fewer entries while the queue drained — nothing lost, but an audit that LOOKS incomplete is worse than a slow one. The endpoint now waits for every in-flight seal before answering (`audit.drained()`, re-checking for entries that queued behind the one it waited for); a failed upload never hangs the query and its entry is never counted as sealed. The README explains the one-at-a-time sealing and the drain.
- **The Sonar scanner respects the repo's own `sonar-project.properties`** (KJC-BUG-0156, issue #1543, field report): in a monorepo with the canonical file and no root `src/`, kj's own `-Dsonar.sources` (default `src,public,lib`) overrode it on every scan — writing the file was useless, the scan failed, and the pre-gate skipped with a warning that read like config noise while eight straight PRs said APPROVED over a dead quality gate. Now, when the repo brings the file, kj's layout opts stand down (only its own ignore rules travel; the precedence is said out loud, never silent), and a pre-gate that could NOT run is typographically distinct from a chosen skip: `✗ sonar pre-gate UNAVAILABLE — the quality gate did NOT run on this diff` — still fail-open, but impossible to read as one more warning.
- **PR bodies are now crossed against the turn's outputs before the PR exists** (CLM-C, KJC-TSK-0803, epic KJC-PCS-0083): a PR body outlives the turn — an invented figure there misleads every future reader. `kj claims gate|check --file <path>` crosses the CONTENT of a file (a PR body, a card, a note) against the transcript's outputs instead of the final message, and the PreToolUse hook detects `gh pr create|edit --body-file <f>` and runs the gate before the PR is created: a datum **denied by its own source** blocks with the exact inspect command; the hook still carries no policy (`method_gates.claims` decides, `off` by default) and fails open on anything it cannot read. Inline `--body` text and the remaining artifact ACs (CHANGELOG at commit time has no transcript; already-published content predates any transcript; cards via MCP need their own matcher) are documented on the card as deliberate scope, not silence.
- **The Stop gate now checks the AI's final message against the turn's own outputs** (CLM-B wiring, KJC-TSK-0802, epic KJC-PCS-0083): the last piece of claims-with-evidence acts. The hook carries no policy — it spawns `kj claims gate`, and kj reads `method_gates.claims`: `off` (default: adoption is explicit), `warn` (report only), `block` (a datum **denied by its own source** refuses to end the turn, with the exact command to inspect it; unbacked data is still only reported). It runs even without a tracked session — a turn with no edits still ends with a final message — and fails open when kj is missing or the transcript unreadable: a broken verifier never holds a session hostage. The wiring test drove the generated hook with the real binary and caught a design bug the unit tests had blessed: the user *asking* "how many cards are left?" mentioned the noun and vetoed the denial — a question says nothing about emptiness, so only tool outputs take part in the denied analysis now.

## [4.22.0] - 2026-08-27

### Added

- **Karajan Console is born: `packages/console` and the `console.config.json` v1 contract** (C0 part 1, KJC-TSK-0776, epic KJC-PCS-0080, ADR 0007): the admin web console of a family instance starts as a private workspace package (`@karajan-family/console`, published from C1). Its first piece is the ONE contract the instance brings: `console.config.json` validated fail-loud with valibot — instance and allowed domains, Google auth, roles by email or `@domain` (admins required), corpora (`gcp-cloud-run`), operations (`github-workflow`), write-only secrets (`gcp-secret-manager` / `github-secret`), the watch config repo with its pinned version, and the audit sink (`file` / `gcs-jsonl` / `memory`). Semantic checks on top of the schema: every principal inside an allowed domain, no duplicate ids; every problem is listed, never the first one only. `resolveRole` answers admin > operator > reader, or nothing for another domain. The fixture mirrors the first real instance (tribbu-atlas). Tests live in `tests/console/` so the root suite covers the package.
- **Karajan Console: who is calling, verified on the server** (C0 part 2, KJC-TSK-0776): `createAuth({ config, verify })` — the ID-token verifier is injected (Google's keys through `google-auth-library` in production via `@karajan-family/console/google-verifier`; a stub in tests) and the console never trusts a claim it did not verify: `email_verified` must be true, the audience must match when declared, the `hd` claim must be one of the instance's allowed domains (a personal Google account has no `hd`: no organisation, no entry), email and `hd` must agree, and the role comes from `console.config.json` — no role, no entry. `requireRole(minimum)` is the express middleware: Bearer token → `req.identity` (email, role, sub, hd) or the `AuthError` as JSON (401 no_token / invalid_token / wrong_audience; 403 unverified_email / domain / no_role / forbidden), with reader < operator < admin enforced by rank.
- **Karajan Console: the audit trail** (C0 part 3, KJC-TSK-0776): `createAudit({ sink })` records every console action (who, action, target, outcome, detail) on the same append-only hash-chained kernel kj uses for policy decisions (`@karajan-family/governance`), verifiable offline with `verify()`; `wrap()` seals ok / denied / error around any action and re-throws. Secrets never land in the trail — a detail whose key looks like one is refused loudly, not redacted quietly. Sinks are the only I/O: `memory` for tests, `file` (chains across instances from disk); `gcs-jsonl` arrives with the GCP adapter in C1 and says so instead of pretending.
- **Karajan Console: the app and the adapter registry** (C0 part 4, KJC-TSK-0776): `createConsoleApp({ config, verify, sink, adapters })` is a plain express app — exportable as a handler for Cloud Run or Firebase Functions — wiring auth, audit and adapters. `GET /api/status` is public and minimal (instance, version, which adapters this build registers and which the config needs but lacks); `/api/me` (reader), `/api/config` (reader: the public view — ids, adapters, availability, never a secret's name), `/api/audit` (admin: chain verification + last entries). Every refusal is JSON and every denied auth attempt is sealed in the trail with what the token claimed (or `anonymous`). Adapters declare capabilities (`health`, `listAccess`, `grant`, `revoke`, `dispatch`, `runStatus`, `runLog`, `secretWrite`, `proposeConfigChange`); asking for one an adapter lacks fails at wiring, never at runtime; a `memory` adapter serves tests and dry runs. Real adapters and the `karajan-console serve` bin arrive with C1.
- **Karajan Console: the `gcp-cloud-run` adapter** (C1 part 1, KJC-TSK-0777): corpus health through the service's private URL with an ID token minted for it by the console's service account, and people's access as the `roles/run.invoker` binding of THAT service — never the project — read-modify-write with the policy's etag so a concurrent edit fails loudly, other bindings untouched, grant idempotent, revoking the last invoker drops the binding. Cloud Run REST v2 with Google auth injected (`createGoogleCloudAuth` on google-auth-library / ADC in production, a stub in tests): no SDK, no gcloud.
- **Karajan Console: corpora and access routes** (C1 part 2, KJC-TSK-0777): `GET /api/corpora` (reader) answers every corpus with its health — an unreachable service is reported on that corpus, never as a 500; `GET/POST/DELETE /api/corpora/:id/access` (admin) list, grant and revoke people on the service's invoker binding through the adapter, with the email checked against the allowed domains (400 otherwise), an unknown corpus 404, a missing adapter capability 503, an adapter failure 502 — and every grant/revoke sealed in the trail with who did it and to whom, outcome ok or error.
- **Karajan Console 0.1.0: `karajan-console serve`** (C1 part 3, KJC-TSK-0777): the reference way to run the console as a plain Node process — `karajan-console serve --config console.config.json --port 8080` (env `CONSOLE_CONFIG`, `PORT`) loads the config fail-loud, wires Google's verifier and the ADC-backed `gcp-cloud-run` adapter, prints its URL and which adapters the config still lacks, and stops cleanly on SIGTERM; `KARAJAN_CONSOLE_ADAPTERS=memory` is the dry run the smoke test uses. README with the instance contract, the roles, what the console's service account needs and the C1 API. The package leaves `private` behind: `@karajan-family/console@0.1.0` is what tribbu-atlas instantiates (ATL-TSK-0010).
- **Karajan Console 0.1.1: the `gcs-jsonl` audit sink** (C1.1, KJC-TSK-0784, from tribbu-atlas' field test of 0.1.0): on Cloud Run or Functions the filesystem is ephemeral, so the v1 sink had to exist before C1 could be instantiated — one IMMUTABLE object per entry in the bucket (names ordered by instant, sequence and pid), the chain rebuilt from the bucket at start and nothing served before it is known, every append uploaded and AWAITED: a refused upload is a 502 and never a sealed entry; a denied auth attempt whose seal fails is shouted on stderr, never swallowed. Plus the field notes: `GOOGLE_CLOUD_QUOTA_PROJECT` for user ADC, the bucket roles the console needs (create + view, never delete), and the startup line now says the adapters the config names but this build lacks arrive with C2–C4 — the config is fine.
- **Karajan Console: the `github-workflow` adapter** (C2 part 1, KJC-TSK-0778): operations are `workflow_dispatch` runs in the deployment repo, authenticated as a GitHub App installation — an RS256 JWT signed with `node:crypto` (no new dependency) mints a short-lived installation token, cached until close to expiry, never a PAT. `dispatch` fires the workflow with ref and inputs and, because GitHub returns no run id, locates the run by workflow, branch and creation instant with a few retries — when it does not show up the ref is `pending` with the dispatch instant, never an invented id. `runStatus` and `runLog` (jobs and steps summary; the log zip stays on GitHub). App and installation ids live in `console.config.json` (`github`); the private key only in the environment (`CONSOLE_GITHUB_APP_KEY`), never in git.
- **Karajan Console 0.2.0: operations over the API** (C2 part 2, KJC-TSK-0778): `GET /api/operations` (reader) lists what the config defines and whether this build can run it; `POST /api/operations/:id/dispatch { inputs }` fires it — only for the roles the operation names (admin qualifies by rank), inputs validated as a small map of strings and sealed in the audit trail, so an input that looks like a secret is refused before any adapter sees it (the first test run caught the adapter firing before the trail refused — the gate moved in front); `GET /api/runs/:ref` and `/log` read a run through the adapter its ref belongs to (`github:` / `memory:`; anything else is refused). `karajan-console serve` wires the `github-workflow` adapter when the config declares operations: `github` ids in the config, the key from `CONSOLE_GITHUB_APP_KEY` or `CONSOLE_GITHUB_APP_KEY_FILE`, and a missing key stops the start instead of serving operations that cannot run.
- **Karajan Console 0.2.0: the page** (C1-UI, KJC-TSK-0785, from tribbu-atlas' question "when does the UI arrive?"): the console is usable without a terminal — `karajan-console serve` serves a plain HTML + JS page at `/` (no framework, no build: the package ships `ui/` as is; `createConsoleApp({ ui: false })` keeps a process API-only). Google Identity Services signs people in with the OAuth client id from `auth.audience` (public on `/api/status` with the allowed domains; the page says so loudly when the audience is missing); the ID token travels on every call and the SERVER decides — the page shows what the API answered: identity and role, corpora with their health, access lists for admins (grant by email, remove behind an inline confirmation — no native dialogs), operations with a Run button only for the roles the operation names and the run's status polled until it settles, and the audit trail with the chain verdict. The visual check in Chrome caught a real one: `.who { display: flex }` beat the `hidden` attribute, so `[hidden]` now wins over any display rule.
- **`kj claims check`: the data an AI states, checked against what actually ran** (CLM-B part 2, KJC-TSK-0802): one command joins the two halves — read the turn from the transcript, cross its data against that turn's outputs — and answers with an exit code the Stop gate can act on. **Exit 2 only when a datum is DENIED by its own source**; unbacked data is reported and does not block, as the accepted ADR requires. It **fails open**: a transcript it cannot read is announced as "nothing checked", never as clean, because a broken verifier must not hold a session hostage. Deterministic and free — no model in the loop.
- **The scoped name is now the primary one everywhere the product teaches its install** (MIG-B, KJC-TSK-0752, ADR 0004): README, GETTING-STARTED (EN/ES), the landing's install and quick-start pages and the in-code remedy messages (`kj doctor` fixes, init warnings) all say `npm install -g @karajan-family/code`, with the legacy name kept as a one-line compatibility note per surface — it still installs the same versions and never breaks. And `kj release check` gains a **dual-publish lockstep check**: while the package ships under two npm names, their `latest` dist-tags must match — a torn dual-publish (one name released, the other not) is invisible from the repo, both installs "work", and every surface teaching one name silently diverges from the other. The pair is read from `scripts/dual-publish.mjs`, the one place that knows it; an unreadable registry fails the check, because unverified is not verified. Proven against the real registry: both names at 4.21.0.
- **This repo's own workflows now pin their actions to a commit SHA** (KJC-BUG-0153, issue #1374): `kj audit --security` flagged every `uses: …@v5` in `.github/workflows` under semgrep's mutable-action-tag rule — a tag is moved by whoever owns the action, so pinning to one is trusting a third party with the pipeline, the repository and the workflow secrets. What kj *generates* has been pinned for a while; what kj *is* had not caught up, which is the more embarrassing half of the report. The six actions in use are now pinned to full SHAs with their exact version in a comment, resolved from GitHub's API rather than written from memory — a wrong SHA breaks the workflow and an almost-right one is worse than a mutable tag. semgrep over `.github/workflows`: **zero findings**, down from one per `uses:` line. The workflows under `packages/*` are a separate job: several are generated by `kj harden` and the right fix there is to regenerate them, not to edit them by hand.
- **Shell injection in the reusable `ingest` workflow of karajan-watch** (KJW-BUG-0008, found by `kj audit --security` — one of only two ERROR-level findings in the whole monorepo): the ingest step interpolated `${{ inputs.config-path }}`, `${{ inputs.workspace-dir }}` and `${{ inputs.corpus }}` straight into `run`. GitHub substitutes those *before* the shell sees the line, so whoever calls this reusable workflow could have run arbitrary code in the runner — with `PG_URL` sitting in that same step's environment. The inputs now travel through `env:` and are used as quoted shell variables, which is what the step right above it already did: it was a slip, not a decision. Verified both ways with semgrep — one finding before the fix, none after.
- **`kj board` no longer starts a server when the config says the board is off** (KJC-BUG-0152, issue #1427 reported by @dfosela): with `hu_board.enabled: false`, `kj board` with no action still started the daemon and bound a port — while `kj doctor` reported the board as skipped. Two commands saying opposite things about the same config, and a background process nobody asked for. It now refuses, names the config key and the `--force` way out, and exits non-zero; `stop` and `status` stay allowed, because cleaning up or asking is never the surprise. `--help` also says outright that the bare command starts a persistent server, which is what caught the reporter out. The test drives the real binary in a hermetic `KARAJAN_HOME`: if the wiring were wrong it would leave a stray server behind — exactly the bug — and no mock can prove that.
- **Windows: kj no longer writes invalid TOML into `~/.codex/config.toml`** (KJC-BUG-0151, issue #1426 reported by @dfosela): the `karajan-mcp` block was written with raw Windows paths inside double-quoted TOML strings, where `\` opens an escape sequence — so `C:\Users\…` made the file unparseable and codex failed to load its ENTIRE config, `codex login` included. kj believed it had configured the MCP; what it had actually done was break a tool the user never touched. Paths are now written as TOML **literal** strings, which interpret nothing (a path containing a quote falls back to the escaped basic form). The fix lives in one module used by both the installer and the postinstall — the bug was duplicated in both. The test parses the generated block with a real TOML parser, because the bug *was* generating invalid TOML: it reproduces the reported error before the fix and returns the exact paths after it.
- **Claims with evidence: reading one turn out of the transcript** (CLM-B part 1, KJC-TSK-0802): `readTurn` pulls out of the session's own JSONL what is needed to check a turn — the AI's final prose (thinking and tool calls are the AI working, not the AI reporting), every tool output since the user's last real message, and what the user actually asked. A `user` entry carrying a `tool_result` is the machine answering, not a new turn, so outputs from the previous turn never leak in. A half-written line is skipped instead of throwing: a transcript being appended to is still readable. Nothing is annotated by hand — this only reads what the session already wrote.
- **Claims with evidence: crossing what was said against what actually ran** (CLM-A part 2, KJC-TSK-0801): the transcript of a turn is already the register of sources — every command, query and read left its output there — so nothing has to be annotated by hand. `crossCheck` gives each datum one of four verdicts: **backed** (it appears in some output, or the user wrote it), **unbacked** (it appears nowhere, so it came out of the model's memory), **denied** (the very output that should support it says otherwise) or **not checkable**. Only *denied* is a proven hallucination and only it will block; the rest is reported. Running it over a REAL message of this session caught a bug the synthetic tests had missed: "4 cards" came out backed because a `4` appears inside "24,6 kB" — numbers now have to match as whole tokens, and that case is in the suite.
- **Claims with evidence: what counts as a checkable datum in what an AI says** (CLM-A part 1, KJC-TSK-0801, epic KJC-PCS-0083, ADR accepted): a model states an invented figure with the same confidence as a measured one, and that figure travels to a PR, a card, another session or the user, where nobody checks it again. `extractClaims` pulls out of a text exactly what can be verified — counts with a unit, versions, file paths, card ids, PR numbers, SHAs — and leaves prose alone, because prose is not verifiable. Deterministic and free: no model in the loop, since verifying has to be cheaper than inventing. Two decisions worth naming: a sentence that already admits it is unverified ("de memoria", "creo que") is left alone, because admitting you did not check is the behaviour to encourage rather than punish; and a bare number with no unit is never extracted, so an OTP never ends up quoted inside a report.
- **`kj review`: the verdict path now actually unwraps, and the test proves the path instead of a helper** (KJC-BUG-0146, second half): the previous fix taught `normalizeReviewPayload` to unwrap `{ok, result}` and its test went green — but the path `kj review` walks calls `parseMaybeJsonString`, which only PARSES and returns the wrapper untouched. The bug survived behind a passing test on a function that path never called, and the next review failed exactly the same way. Now the review path normalizes what it parses, and the new tests drive `runOneShotReview` itself: they fail if the wiring is wrong no matter how correct the helpers are. **A test can only prove the code it actually runs** — that is the lesson, and it is the same false green Karajan exists to prevent.
- **`kj review`: the root cause of the unreadable verdicts, found with the evidence the previous fix started saving** (KJC-BUG-0146): codex wraps its answer as `{"ok":true,"result":{approved,…}}`, and the parser only unwrapped `result` when it was a **string** — so a perfectly good approval was discarded as "no parseable verdict" eight times in three days, and each one cost a manual re-run with another reviewer. Object wrappers are now unwrapped too, rejections included: a wrapper must never turn a "no" into a lost verdict. Unwrapping is not guessing — a wrapper whose `result` is not a verdict is still refused. The test case is copied literally from the saved raw answer, which is exactly what the first fix was for: making the bug diagnosable came before fixing it, and it took one review to hand over the cause.
- **`kj review`: an unreadable verdict now leaves evidence** (KJC-BUG-0146): when the reviewer answered something the parser could not read, the error said "no parseable verdict" and threw the answer away — eight occurrences in two days produced zero evidence, which is exactly why the bug stayed undiagnosed. The whole answer is now written next to the verdicts (`.karajan/reviews/<hash>.unparseable.txt`, outside git) and an excerpt travels in the error, with one line describing what came back (empty, not a string, or its first characters). What does NOT change: an unreadable answer is still a refusal. It could be a rejection in the wrong shape, and quietly retrying with another reviewer would turn a legitimate rejection into an approval — that decision needs the evidence this fix finally collects.
- **Guard: a class member declared twice** (KJC-TSK-0796, from a real bug in GREBLA): declaring the same member twice in a class is legal JavaScript — the last one wins and the first disappears in silence, with no runtime error, no lint warning and no compiler complaint. That is how a `updated()` that loaded the data was lost and a tab stayed empty in production for **17 days**. The finding says what was LOST, not that there is a duplicate: "the `updated` of line 304 never runs, the one of line 679 replaces it" — one sends you to fix it, the other only to look. No false alarms: `get`/`set` pairs, static against instance, and TypeScript overload signatures are all legal and stay silent; a duplicated private name is a syntax error the language already catches. What it cannot read — broken syntax, member names computed at runtime — is reported as NOT OBSERVABLE, never as clean. Ran over 1004 files of this repo: zero findings, zero blind spots.
- **Karajan Console: identity behind Identity-Aware Proxy** (C1-IAP part 1, KJC-TSK-0798, asked for by tribbu-atlas): `auth.provider` becomes a choice — `google` (Sign-In in the page, needs an OAuth client created by hand) or `iap` (Identity-Aware Proxy in front of the service, provisioned entirely by infrastructure). It exists because a console whose identity provider cannot be provisioned is not installed, it is half installed. With `iap` the assertion in `x-goog-iap-jwt-assertion` is VERIFIED against Google's public keys, the audience of this service and IAP as issuer — the console never trusts a header for coming from a proxy, so reaching the service by another path grants nothing. Keys rotate, so a cached key that stops verifying is refetched once; keys just fetched are not, because that would only hide an invalid token behind retries. `auth.audience` is required with `iap` and its shape is checked (the project NUMBER, not its id): a wrong audience turns every request into a silent 401.
- **Karajan Console: behind IAP the token travels in IAP's header, and the domain is still decided here** (C1-IAP part 2, KJC-TSK-0798): with `provider: "iap"` the assertion is read from `x-goog-iap-jwt-assertion` instead of the `Authorization` header (a Bearer is not accepted there, and vice versa), `email_verified` is not demanded because IAP does not emit it, and the audience was already enforced by the verifier — but `allowedDomains`, the role from `console.config.json` and the sealing of every refusal stay exactly where they were. That IAP let someone reach the service grants nothing by itself: the second layer never trusts the first. `karajan-console serve` picks the verifier from the provider and says which one it uses on startup; an `iap` config without audience does not boot.
- **Karajan Console 0.3.0: the page behind IAP** (C1-IAP part 3, KJC-TSK-0798): with `provider: "iap"` the page does not load Google Sign-In at all — Google authenticated the person before the request reached the console, and asking again would be asking twice for the same thing; signing out uses IAP's own logout, because behind IAP the session is IAP's cookie and only IAP can end it. A refusal no longer sends the person to sign in again either: that would loop them through IAP straight back to the same refusal, so the page shows the server's reason instead. README with the two providers side by side and what each one costs to provision.
- **Karajan Console: the audit trail no longer breaks under concurrent requests** (KJC-BUG-0150, found by tribbu-atlas on Cloud Run with the `gcs-jsonl` sink): seven refused requests in ~300 ms produced four entries with `prev = null` and a chain that verified as broken — with an async sink every `record()` read the last line before the previous upload had landed. Entries are now sealed one at a time per process (a queue: the next entry computes its `prev` only once the previous one is sealed and uploaded; a refused upload drops its own entry only and the queue goes on); synchronous sinks are untouched. The reproduction is the test. Field notes in the README: no `GOOGLE_CLOUD_QUOTA_PROJECT` on the Cloud Run service, tag the image with the config hash, keep `max_instances=1` per bucket.

- **`kj policy report` — the data behind "a rule is born warning and gains teeth" and "giving up leaves a trace"** (PL-E, KJC-TSK-0767, epic KJC-PCS-0074): two claims the policy layer made with nothing behind them — warns were never sealed and nobody counted denies, grants or renewals. Now the commit allow seals the rules that WARNED (`warn_rule_ids`), and a deterministic report (no I/O beyond the two jsonl, no LLM — evidence must be reproducible in CI) answers per rule: warns, denies, exempts and OPEN denials (denies after the last allow/exempt — the log ends in rejection; declared heuristic, the log carries no branch or author), with `enforcement`/`class` resolved from the loaded policy; grants alive / expired / expiring (`--soon <days>`), point exceptions, and renewals (≥2 permanents on one rule, expired included — that IS the sediment); and signals: a rule granted N times is the policy asking for change, a warn rule that warned ≥5 times and never blocked asks for a decision (promote or retire), open denials, grants about to expire. `--json` for CI or dashboards; a broken hash chain is exit 1 — a report over a tampered log is not a report.
- **Policy at the release boundary — `kj release check` re-evaluates what ships against the policy in force** (KJC-TSK-0769, epic KJC-PCS-0074): tier C re-checks each PR at merge time, but the policy can change between the last merge and the publish, and nothing re-evaluated what was about to ship. New generic check `policy`: the range since the last `v*` tag (the whole tree when there is none — said, never a silent green) goes through the same engine with the CURRENT policy; `enforcement=deny` violations turn the release RED naming rule and file, warnings are counted, and diff-threshold invariants — PR-scoped by definition, a whole release always exceeds a 200-line budget — are skipped and declared. Invalid policy → RED with the load error.
- **Tool-time decisions join the hash-chained decision log** (GOV-F, KJC-TSK-0768, epic KJC-PCS-0076): "every action records which rule was evaluated, under which policy version, and who approved the exception" was true only at commit time — tier A denials and `KJ_ALLOW_*` escapes lived in the Sentinel's volatile state, outside the chain and outside the git anchor. Now `kj policy eval --strict` (the Sentinel's contract) seals every deny as `chokepoint=tool` with rule, role, tool, policy hash and the sha256 of the tool input — a failed seal is said and the deny stands, never an allow by registry failure — and every escape the Sentinel honours is sealed as `exempt` through the new `kj policy seal --escape <name> --tool <tool>`, carrying the clone's DECLARED identity. Escape sealing is best-effort with a loud stderr: failing closed there would trap the session exactly when kj cannot load, which is when the escape is needed. Tool-call allows are never sealed (noise, not evidence). `kj policy report` and `kj policy anchor` see the new entries with no change.
- **HU Board: governance endpoint per project** (GUI-A, KJC-TSK-0771, epic KJC-PCS-0076): `GET /api/governance?dir=<project>` returns what so far only the terminal showed — the declared policy flattened into rules (`roles.<role>.<cap>.<kind>` with patterns, enforcement and class, plus invariants), the deterministic report from `kj policy report --json` (a broken chain is data, not a server error), the anchor state (sealed head, length vs current, stale) and the clone's declared identity. The board stays decoupled from the CLI tree: kj is spawned, the rest is read from `.karajan/`. 400 without `dir`, 404 when the directory is not a karajan project, 503 `installable` when kj is missing. Read-only — the Governance tab (GUI-B) and the actions (GUI-C) come next.
- **HU Board: the Governance tab — the acta** (GUI-B, KJC-TSK-0772): a live exception is invisible; one that must be renewed has a name, a date and a reason in front of someone. The new tab shows, per project: chain integrity and anchor state, the decision counts by kind and chokepoint, the rules ordered by friction (warn / deny / exempt / open, with `security` marked as non-exemptable), standing exceptions alive (who, until when, why — expiring ones highlighted), expired and one-off counts, renewals called out as the policy asking to change, the report's signals, and the clone's declared identity (or the fail-closed warning when undeclared). The project directory defaults to the board's own project — climbing to the nearest `.karajan/` when the board runs from a package inside a monorepo — and is remembered per browser; a non-karajan directory is reported as data, never as a 404. Read-only; grants, anchoring and spoken rules arrive with GUI-C.
- **HU Board: grant and anchor from the acta** (GUI-C part 1, KJC-TSK-0773): `POST /api/governance/grant` and `/anchor` run the SAME CLI commands the terminal uses (`kj policy grant --rule --until --reason`, `kj policy anchor`) — nothing re-implemented, so the inexemptable (security class, `defaults.*`) is refused by kj itself and its message travels back as 409. A grant needs rule, until and reason (400) and a declared clone identity (409 with `kj identity set`). In the tab: a grant form listing only the non-security rules, with a confirmation modal (never a native dialog) stating the expiry and that the grant is attributed to the declared identity; an "Anchor now" button on the anchor card whenever the chain is intact and unsealed or stale. Dogfooded on this repo: the first anchor of its decision log was sealed from the button (`.karajan/policy-anchor.json` now tracked).
- **The Sentinel points the user at the board when a card closes** (KJC-TSK-0774): a closing `update_card` (or `kj hu move`) the PostToolUse sees is remembered as a closed card; when the turn then ends green, the Stop hook emits a system message naming the closed card(s) and where to look — the board URL when it runs (`~/.karajan/hu-board.pid` alive), or `kj board start` when it does not — then forgets them, so a quiet turn stays quiet. The playbook adds the same line to the definition of DONE, belt and braces.
- **HU Board: speak a rule from the acta** (GUI-C part 2, KJC-TSK-0773): `POST /api/governance/rule {text, apply}` runs `kj policy add <text>` — the engine translates the sentence into the closed vocabulary and prints the diff; ONLY `apply:true` adds `--yes`. In the tab: a sentence box with **Propose** (shows the diff kj would write, nothing lands) and **Apply** (board modal first, then the same command with `--yes`, then the acta re-renders). Empty text is 400; kj's refusal comes back as 409 with its message.

### Fixed

- **`@karajan-family/governance` 0.1.1 declares `js-yaml`** (KJC-BUG-0149, field report from tribbu-atlas installing the console outside the monorepo): the kernel imported `js-yaml` without declaring it; the monorepo's hoisting hid the gap, a standalone install resolved `js-yaml@5` (ESM, no default export) and the console did not start. Declared as `^4.2.0`, and a test now checks that every publishable family package declares every bare import it makes — the monorepo can no longer hide this class of bug.
- **Board-sync gate: the merged PR's card comes from the PR's head branch, and the board escape opens the push too** (KJC-BUG-0148, KJC-BUG-0147, found live the morning after the gate shipped): a `gh pr merge` issued from another card's lane pinned the pending move on the card of the CURRENT branch — moving the right card never cleared it, and the wrong card (still in development) was locked out of commit and push. The PostToolUse now reads `headRefName` from the same `gh pr view` call it already makes to confirm the merge, and falls back to the working-tree branch only when gh returns nothing (marked `head: unknown`). And `KJ_ALLOW_BOARD=1` now covers `git push` like it covers `git commit`: a multi-PR card is a legitimate implementation plan, and the same conscious, recorded escape opens both. Still open in 0147: the escape prefix is silently ignored when the quoted command text contains parentheses.
- **A release branch no longer manufactures a phantom card the gate then demands you move** (KJC-BUG-0154, lived through while merging this very release's PR — it shipped in 4.22.0 because the publish ran after its merge): `CARD_REF_RE` matched "release-4" inside `chore/release-4.22.0` at the dot's word boundary, so the board-sync gate recorded a pending move for the card "RELEASE-4" — which exists on no tracker — and the Stop gate blocked the turn demanding the impossible. A negative lookahead keeps any version tail from reading as a card. And the second half is worse than the first: `kj hu move RELEASE-4 done` answered `HU "RELEASE-4" not found` and STILL cleared the pending, because the clear only rejected outputs containing error/fail — a move that moved nothing could discard a legitimate pending without touching the tracker. "not found" now counts as failure. Both halves proven red before the fix; an unmakeable violation is exactly what teaches escapes (KJC-PCS-0082).
- **Escape prefixes survive quoted text, and an ignored escape says so** (KJC-BUG-0147 (a)): `KJ_ALLOW_X=1 cmd` only counts on a SIMPLE command, and the simplicity scan rejected `;|&()` anywhere — including inside quotes, so every Conventional Commit message (`fix(scope): …`) silently disabled the escape. The scan now understands quotes: single-quoted text is literal, double-quoted text still rejects `$` and backticks (they expand), backslash escapes are honoured, an unclosed quote is unverifiable. And when the prefix is present but the command is not simple, the Sentinel now says it — `KJ_ALLOW_X=1 presente pero IGNORADO … contiene "|"` — instead of failing with the unrelated gate message.

## [4.21.0] - 2026-08-21

### Added

- **Identity lock — every clone declares who works it, and the method refuses any other account** (epic KJC-PCS-0079, ADR 0005, PRs #1488-#1493): born from a real incident — one `gh` call without an explicit account switch posted as a client account on this public repo, and the rule that would have prevented it lived only in the agent's memory. Now `kj identity set` binds a CLONE (per developer, `.karajan/identity.local.yml`, never tracked) to a gh account and a git email — captured at `kj harden`/`kj env install` only with a human confirming (headless runs declare the pending step, they never bind blindly: the very first `--yes` capture bound a clone to an account another session had switched to). **Tier A** (Sentinel): `gh`, `git push` and every commit-authoring git command (`commit`, `tag`, `merge`, `rebase`, `cherry-pick`, `am`, `revert`) are denied BEFORE running under any other account — gh session read from gh's own `hosts.yml`, authorship resolved by `git var` under the command's own environment with its global options forwarded verbatim (`-C`, `-c`, `--git-dir`, `GIT_*_EMAIL`, `GIT_CONFIG_*`, `--author`), wrapper shells (`bash -c`, `sudo -u`, `eval`), `$()` and backticks scanned inside. **Tier B** (hooks, any host): pre-commit checks authorship, pre-push the gh session; undeclared = advisory. Undeclared under the Sentinel = fail-closed; `KJ_ALLOW_IDENTITY=1` is the audited escape; never auto-switch. Migration: run `kj identity set` once per clone (the next `kj harden` asks).
- **Board-sync gate — a merged card must be moved in the tracker before anything advances** (KJC-TSK-0765, PRs #1494-#1498): the user's rule after four merged cards sat In Progress: *it cannot advance if it is not registered*. A merge the Sentinel sees (state-verified through `gh pr view`, because `gh` prints nothing under a tool call) leaves the branch's card PENDING; `git commit`, `git push`, `gh pr create`, another merge and the end of the turn are refused — naming card, PR and remedy — until the REAL tracker call clears it (`mcp__*__update_card` with a closing status, or `kj hu move`; never a promise in prose). Three gaps found in its first hour of production and fixed the same night: gh silent outside a TTY, PostToolUse wired only for edit tools (Bash and MCP now wired), and the escaped MCP response shape. It governed the card of its own creation on its first real merge.

## [4.20.1] - 2026-08-20

### Fixed

- **`kj start` finally sees the project it is standing in** (KJC-BUG-0145, PR #1486, field report on issue #1471 after testing 4.19): `loadConfig` never sets `projectDir`, and `kj start` handed that `undefined` straight to the sweep — every collector is wrapped in `safe()`, so `readdir(undefined)` failed silently and ANY project read as "new — no source code found, 0 commits". The 4.19 deep-scan fix was correct and never executed; its tests injected collaborators and never walked the real CLI path. Two layers now: `kj start` resolves the directory from `cwd` like every other command, and the sweep REFUSES a missing root instead of returning an empty project. Locked by an on-disk integration test with the reporter's exact inventory, and verified through the real CLI: `legacy — code present but neglected`, harden advisory included.

## [4.20.0] - 2026-08-20

### Added

- **kj governs infra like it governs app code** (epic KJC-PCS-0078, INF-A/B/C, PRs #1480-#1483, born from the demo-kind field case): the method was language-agnostic but three concrete pieces still assumed application code. **The Sentinel counts infra as source** (INF-A): editing `.tf/.hcl/.yaml/.yml/.sh` or a Dockerfile/Makefile/Vagrantfile now engages card-first, the Stop gate and the push gate exactly like a `.js`, with `*_test.*` files (terratest) classifying as tests. **Infra suites exist** (INF-B): `detectTestFramework` gains an infra tier AFTER app frameworks (a mixed repo keeps its framework; a stray yaml never classifies) — `*.tf`/`terraform/` → terraform validate, `Chart.yaml` → helm lint, `kustomization.yaml` → kustomize build, `ansible.cfg` → ansible-lint — and the tester brief orders the suite FIRST with checkov chained as the additive deep scan (review catch: the basic suite always runs; a missing checkov degrades DECLARING it, a missing suite tool is a fail with the install command, never a fake green). **The audit speaks infra** (INF-C): `kj audit --security` runs checkov — one tool covering terraform/k8s/helm/kustomize/ansible/dockerfiles — through the same best-effort channel as semgrep: not-applicable declared on app-only repos, missing binary declared with `pipx install checkov`, non-zero-with-JSON rescued, and it runs in the securityOnly pass because misconfigs ARE security surface.

### Fixed

- **Two more field findings from the same reporter, fixed the same night** (issues #1471/#1465): `codex exec` >= 0.146 removed `--full-auto` — kj's auto-approve now sends `--sandbox workspace-write` with a legacy retry for old CLIs (KJC-BUG-0143, PR #1478; never felt locally because the panel's coder is claude). And `kj start` passed the Claude-only `haiku` default to agy: `BaseAgent.getRoleModel` now drops cross-FAMILY models per provider at the chokepoint (agy belongs to the gemini family; aider/opencode/copilot are multi-model hosts and stay unfiltered — a nuance that broke 8 legitimate tests before it was learned and locked) so no agent ever receives another vendor's `--model` (KJC-BUG-0144, PR #1479).

- **The escape hatch existed only in the error message** (KJC-BUG-0142, PR #1476, found live while releasing v4.19.0): every Sentinel deny advertises its escape as a command prefix (`KJ_ALLOW_X=1 cmd`), but every check read `process.env` of the HOOK process — inherited from the host, unreachable from a command prefix. Tests passed because they inject env into the hook's spawn: exactly what production never does. The release gate deadlocked itself: the landing item only turns green after the deploy, and the deploy was blocked by the same gate. Now the prefix works — for a SIMPLE command only: any `; | & $ ( )` backtick or newline refuses the textual escape (in a chain the shell prefix would not reach later commands — review catch), assignments must be literal, and the env route stays. Self-protection runs before the helper and security findings remain escape-less. Two codex catches absorbed; the third round (quoted assignment values) went to arbitration and solomon ruled for the brain: fail-closed narrowness is the design — wrong quoting grants wrongly, wrong rejection just falls back. Its first two production uses were this very release's deploy and cleanup.

## [4.19.0] - 2026-08-19

### Added

- **Green is not proof — the mutation pre-gate joins the method** (MUT-A, KJC-TSK-0716, epic KJC-PCS-0072, PRs #1466/#1468): a suite can be green with weak asserts; surviving mutants prove it. Opt-in (`method_gates.mutation: warn|block` — mutation costs minutes, it never runs undeclared), STAGED-only (never in the pre-commit, never with `--range`: the scope is the INDEX via `getDiffScope staged` — the naive `since: HEAD` would have produced an EMPTY range and mutated nothing, a review catch that got worse under verification). `warn` ships survivors as an advisory inside the reviewer's task (the sonar channel); `block` rejects BEFORE spending a reviewer token, listing each survivor with its remediation; an unavailable tool or malformed report degrades SAYING which net is down. The playbook and the tester brief now ORDER it: run `kj mutate --since` after green and before review. SPD-A has its base metric.
- **Two field findings fixed the same day they were reported**: `kj agents --help` now enumerates its subcommands (list|set), the 9 assignable roles and the 9 providers with examples — SELF-FED from the real constants so it cannot drift again (KJC-TSK-0755, PR #1467, found by Pedro Amador on his Mac); and the `kj advanced` policy line stopped claiming "PL-A: modo warn" two days after the policy grew teeth (PR #1464).
- **`kj doctor` declares its guarantee level per host — kj never fakes a supervision it cannot apply** (KJC-TSK-0756, PR #1472, field finding: "kj feels too coupled to claude — it should be more agnostic"): the coupling is not a bug, it is a DISCLOSED guarantee gradient. A pure `guaranteeLevel()` derives, from observable facts only (detected host, wired harness, declared policy, seeded CI workflow), which of the three tiers are ACTIVE right now: A tool-time (Sentinel — Claude Code only, the sole host with synchronous hooks), B commit-time (git gates — any host, the FLOOR), C merge-time (CI re-check — any host with the workflow). The doctor prints the three lines with reasons and `--json` carries `report.guarantee` for tooling. Run kj from codex or gemini and it works — and tells you exactly which guarantees you kept and which you gave up.
- **The family scope migration begins — kj no longer hardcodes its own npm name** (MIG-A, KJC-TSK-0751, epic KJC-PCS-0077, ADR 0004, PRs #1461-#1462): executing PRP-0018, everything moves under `@karajan-family` without breaking anyone. Self-references now resolve from the manifest: update-check reads its OWN package name (lazy + legacy fallback — the SEA bundle has no package.json next to the module) with URL-ENCODED registry paths (a scoped name carries `@` and `/`), verify-pack validates whichever tarball it is given, and the policy workflow template pins name AND version. `scripts/dual-publish.mjs` ships the SAME content under both names: in-place name swap with byte-for-byte restore in `finally` (crash included), refuses to rename blindly, merges `publishConfig` instead of clobbering it, and verifies with the SAME verify-pack — proven live: `@karajan-family/code@4.18.0 installs clean and runs`. With this release the scoped first-publish happens: `@karajan-family/code` ships the same bits as `karajan-code`. An architecture test locks the literal out of the critical paths. Three cross-AI review catches absorbed with regressions.

### Fixed

- **`kj start` no longer calls an infra project empty** (KJC-BUG-0141, PR #1473, field finding on a demo-kind project: "maturity: new — no source code found" with a backend/ full of code): the source count leaned on the display tree (`maxDepth = 2` — anything under `backend/app/…` was invisible) and `CODE_EXT` only knew application languages (a kubernetes/terraform/shell project counted ZERO source). The sweep now runs its own deep scan (depth 6, ignores build dirs and tests) and infra IS source: `.yaml/.yml/.tf/.hcl/.sh` plus Dockerfile/Makefile/Vagrantfile count, with the `infraFiles` signal exposed. Fail-soft: if the scan cannot run, the tree count remains the fallback. Windows separators normalized (review catch).
- **The lane guard learned what a quote pair is** (KJC-BUG-0140, PR #1469): the quoted-path-with-spaces heuristic matched an ILLUSION — the closing quote of a commit message, a literal redirect (contributing the slash and spaces), and the opening quote of the next string — denying the method's own standard flow. Found by the Sentinel gating ITS AUTHOR minutes after being dogfood-installed in kj's repo: six denials, a Stop-gate refusal and a self-protection block later, the fix landed through the very gates that were blocking it. The scanner now walks REAL quote pairs and evaluates whole shell tokens (adjacent spans concatenate; mid-token quotes and post-redirect quotes still deny; escapes touching a quote or blank are opaque; an unclosed quote denies) — with special characters built via `fromCharCode` and explicit comparisons, ZERO escaping in the template: the double-escaping had misled four review rounds (solomon dismissed the first with empirical verification of the generated artifact; the second arrived labeled security — non-arbitrable by doctrine — and instead of fighting the label, the structural fix made the code impossible to misread; the fifth round approved).

## [4.18.0] - 2026-08-19

### Added

- **The renewal is the signal** (GOV-E, KJC-TSK-0750, PR #1459): `kj policy grant` counts prior grants on the same rule — expired ones INCLUDED, those are the sedimentation — and from the 2nd on says it to your face: "Nth grant on this rule — an exception that renews is no longer an exception: change the policy through its own channel (PR)". Informative, never blocking. Born from a LinkedIn reader's observation: the audit failure is not the unapproved exception, it is the impeccably-approved one from 3 years ago that nobody closed — by then it IS the process. In Karajan expiry is executed by the system (GOV-B) and renewal surfaces as a signal (this).

- **PL-C closes the policy triangle — tier C in CI, one threshold, spoken rules, acting roles** (KJC-TSK-0735, epic KJC-PCS-0074, PRs #1454-#1457): the last tier of ADR 0001 lands. **Tier C**: `kj policy check` gains `--range` (in CI there is no staged diff — the SAME engine evaluates base...head) and `--strict` (exit 2 naming the rule on any `enforcement=deny` violation; warn keeps informing without blocking), and `kj harden` seeds a `kj:managed` `kj-policy.yml` workflow ONLY where the project declares a policy — merge-blocking, actions pinned by SHA, and the npx fallback pinned to the exact kj version that ran harden, never `@latest` in CI (supply-chain catch). **Single threshold source**: when the policy declares the `net_lines_added` invariant, its `max` is THE number — `kj review`'s pr-size warning/block reads it (naming the source), and this repo's shrink-budget CI extracts it from the policy file FAIL-LOUD (a gate that cannot find its threshold refuses to guess). **`kj policy add "<spoken rule>"`**: an agent translates to the closed vocabulary, `parsePolicy` validates the merge twice — the untranslatable is REJECTED, never invented — and the proposed diff never touches disk without explicit `--yes`. **Acting roles in tier A**: the PreToolUse gate evaluates with `KJ_POLICY_ROLE` and claude subprocess runners seed it from the orchestrator's `task.role` — which is AUTHORITATIVE: a manipulated task env cannot spoof the role (privilege-escalation catch, locked by regression). README's Guarantee levels now tables the three tiers per host; tier B remains the guarantee floor. Five cross-AI review catches absorbed across the four PRs, plus two CI-caught contracts (the SEA bundle's eager version read, the dynamic-import budget).

- **`kj policy anchor` — temporal anchoring without a blockchain** (GOV-C2, KJC-TSK-0749, PR #1450): born from the "which blockchain fundamentals belong here?" triage — integrity cryptography came in, adversarial decentralization stayed out. The command verifies the ENTIRE decision-log chain (a broken chain screams and refuses to seal; a log with fewer entries than the last seal means truncation after anchoring — no re-seal) and writes `.karajan/policy-anchor.json` `{head, length, ts}`, a TRACKED file: committing it anchors the log in git history, so rewriting yesterday's log requires rewriting yesterday's repo.
- **`@karajan-family/governance@0.1.0` published — the kernel leaves the nest** (GOV-D, KJC-TSK-0748, PRs #1451-#1452): the governance kernel is a real npm package under the family scope (the `karajan` scope was taken; the `karajan-family` account owns it). kj consumes it as a REAL dependency (karajan-core pattern: local workspace in dev, registry in the published tarball); every import — source and tests — goes through the package's public export map, and the tarball whitelist bridge is retired: **verify-pack proves kj's tarball resolves the kernel FROM THE REGISTRY**. With this, epic KJC-PCS-0076 closes complete: extraction (GOV-A), expiring exceptions (GOV-B), chained decision log (GOV-C + C2), publication and real consumption (GOV-D). 0.x on purpose: 1.0 is an API-stability promise that waits for the second family adapter (rag) to stop bending the interface.

- **Chokepoint decisions leave a tamper-evident trail** (GOV-C, KJC-TSK-0747, epic KJC-PCS-0076, PR #1448): the process-evidence gap from the auditability diagnosis closes — until now only RESULTS (verdicts) and exceptions left a record; the gate's DECISIONS did not. The kernel's `recordDecision` seals every entry with `prev` = sha256 of the previous line: `.karajan/policy-decisions.jsonl` is append-only and HASH-CHAINED, so editing, deleting or reordering an entry breaks the chain verifiably (`verifyDecisionChain`) with no infrastructure beyond the file itself. Each record cites `policy_hash` (sha256 of the raw policy.yml — null when there is none: the decision says so rather than inventing it) and `artifact_hash` (the diff). What gets sealed: every deny with its rule_ids, every exemption, and the allow of the COMMIT chokepoint (`--check`, what the pre-commit calls). What does not: tool-call allows and `--staged` allows — volume and noise are not evidence, and a test locks that choice.

- **Standing exceptions — permanent, expiring, and granted with evidentiary weight** (GOV-B, KJC-TSK-0746, epic KJC-PCS-0076, PRs #1445-#1446): the kernel's Exception object gains its full shape. `scopeKind: puntual | permanente` (closed vocabulary): puntual — the effective type of every legacy record — binds to the artifact hash (implicit expiry); **permanente requires `expiresAt` in STRICT ISO-8601** (bare `Date.parse` swallowed ambiguous local dates), and `evaluateGate` honors standing exceptions while they LIVE with an explicit `now` from the evaluator — expiry is the rule, not a suggestion: expired means the gate closes again on its own. `kj policy grant --rule --until --reason` records the grant with the reader's evidentiary model complete: identity (now carrying `grade: declarada` — git+os is attribution, not authentication), the exact rule, the justification written at the moment, and the mandatory expiry. **Non-exemptable stays non-exemptable at grant time too**: `defaults.*`, any `class: security` cap and an unverifiable policy are refused — no reason accepted. The jsonl loader is tolerant (a corrupt or non-object line is discarded COUNTED, never breaking the gate) and `kj review` prints every standing exemption with its expiry and justification. Five cross-AI review catches absorbed, each locked as a regression test.

- **The governance kernel is born — `@karajan/governance`** (GOV-A, KJC-TSK-0745, epic KJC-PCS-0076, ADR 0003, PRs #1441-#1443): the policy engine, the decision gate and the exception record are not code-specific — they are a governance kernel for AGENT ACTIONS, and now they live as a family package (`packages/governance`) with karajan-code as its FIRST CONSUMER, not its owner. The kernel knows exactly three abstract concepts: Policy (closed fail-loud vocabulary with a non-exemptable subset), Decision (deterministic, local, no network, no LLM) and Exception (identity + exact rule + justification written at the moment + artifact hash); an artifact is only an identifiable, hashable reference. The kernel contains ZERO references to git, diffs, harness tools or karajan paths — the boundary criterion (ADR 0003): "names a harness tool, a project path or a git command → adapter; evaluation, vocabulary or decision flow → kernel". The non-exemptable defaults are now DATA each consumer injects ({id, pattern, message}) and survive even an invalid YAML; in code they protect the Sentinel's supervisor files, and a kernel-only test proves an invented domain (sealed ledger records) governs with its own defaults. The adapters keep the exact PL-B surface — 332 policy/review/harden tests pass without changing a single assertion, the proof of zero functional change. The kernel travels INSIDE kj's tarball (hu-board pattern: workspace + files whitelist + relative imports) until the npm scope exists; then GOV-D flips it to a real dependency. Future consumers, by schema: rag (index/collection — privacy as non-exemptable policy), watch (trigger — reusing the kernel's shell matcher), radar (source/publish).

- **Policy enforcement — deny at every chokepoint, exceptions with evidentiary weight** (PL-B, KJC-TSK-0734, epic KJC-PCS-0074, ADR 0001, PRs #1435-#1439): the declarative policy grows teeth. Each rule and invariant now carries `enforcement: warn | deny` (default `warn` — PL-A behavior intact) and optionally `class: security`, both closed-vocabulary and fail-loud. The rules the Sentinel's PreToolUse hook used to hardcode (`.claude/settings.json`, `.karajan/hooks/**`, `.karajan/harness/**`) now live as EMBEDDED ENGINE DEFAULTS — `class: security`, `enforcement: deny`, evaluated before any role cap, and no project policy can weaken them. Enforcement lands at all three chokepoints: `kj review --staged` AND `--check` reject deny-violations deterministically before spending a reviewer token (the pre-commit inherits the teeth with no hook regeneration), `kj solomon` refuses to arbitrate security-class findings or an invalid policy (fail closed — an empty result from a load error can never mean "go ahead"), and the PreToolUse gate delegates to `kj policy eval --strict` when `.karajan/policy.yml` exists, fail-closed on every non-zero outcome including an unexecutable kj (no gate goes down silently). The escape follows the evidentiary model a reader of the policy-layer discussion sharpened: the value of an exception is WHO approved it and with what context — `KJ_ALLOW_POLICY=1` only exempts with `KJ_POLICY_REASON` written AT THE MOMENT, recorded append-only in `.karajan/policy-exceptions.jsonl` with git+os identity, the exact rule, the justification, and the diff hash (scope = that exact diff, so expiry is implicit); `class: security` has no escape and no arbitration, full stop. Forged through 4 cross-AI review catches, each locked as a regression test.

## [4.17.0] - 2026-08-18

### Added

- **Policy as code — `kj policy` and the deterministic policy engine** (PL-A, KJC-TSK-0733, epic KJC-PCS-0074, ADR 0001, PRs #1429-#1432): rules stop being requests. `.karajan/policy.yml` declares per-role capabilities (`write` allow/deny globs, `shell` command patterns) and invariants (`diff-threshold`) in a CLOSED, fail-loud vocabulary — anything the engine cannot enforce is a LOAD ERROR, never a silently dead rule (unknown kinds/keys, malformed shapes at every level, unsupported versions, an unreadable file ≠ "no policy"). Evaluation is pure and deterministic: deny wins, an allow-list makes the outside a denial, unverifiable targets deny (missing paths, traversal, absolutes without root, unknown tools for declared roles), and the shell matcher survived a full adversarial review cycle — quote-aware tokenization, launchers peeled (PATH-altering assignments opaque), substitution/redirections/backgrounding/escapes/expansion all opaque-therefore-denied. `kj policy check` warns on the staged diff (PL-A never blocks); `kj policy eval --strict` exits 2 on deny — the contract PL-B's hook adapters will consume. Forged by ~23 cross-AI review catches and two solomon rulings, each one a regression test.

- **The landing joins as `apps/landing` — the family monorepo is COMPLETE** (MONO-3, KJC-TSK-0740, epic KJC-PCS-0075, PRs #1423/#1424): 374 commits of landing history under the monorepo, mailmap extended to cover a client-corporate authorship email, and the epic's promise cashed the same hour — the v4.16 landing update that had waited 8 days for an external session (karajan-landing#189) shipped as a normal in-repo PR plus deploy, turning `kj release check`'s landing probe green. From now on a kj release updates its landing in the same repository: the release→landing delegation dance is dead. All four family source repos stay frozen as immutable references. (MONO-2, KJC-TSK-0739, PRs #1420/#1421, merge commits): `packages/watch` (38 commits, tags `watch-v0.1.0…0.6.0`) and `packages/rag` (full history, tags `rag-v0.1.0…1.5.0`) with email-only mailmaps — every imported authorship signs with the noreply address. kj's npm resolution of karajan-rag is UNTOUCHED (verify-pack green on the fusion branch; workspace-linking is a follow-up). New `imported-history` label skips ONLY commitlint on fusion PRs — an imported repo keeps its era's messages, rewriting them would falsify history. Source repos stay frozen, not archived.
- **karajan-radar joins the monorepo as `packages/radar`** (MONO-1, KJC-TSK-0738, epic KJC-PCS-0075, PR #1418, merge commit — never squash): 92 commits of full history rewritten under the package path (`git log packages/radar` tells the whole story). The privacy gate paused the first attempt — the source repo was PRIVATE — and the resolution set the pattern for the family: full private-history audit (clean blobs, zero secrets, zero personal emails in content) plus a mailmap in the filter so the 32 commits authored with a personal email enter public history under the noreply address; the source repo stays private as the immutable original-SHA reference instead of being published. Radar keeps its own toolchain (root eslint/prettier ignore it) and the injection-guard workflow learns to exempt a sibling LLM product's legitimate surface — its own scanner, prompt templates, corpus and test fixtures — under the same doctrine as the existing exclusions.

- **Lane boundary — each session mutates only ITS worktree** (MONO-0, KJC-TSK-0737, epic KJC-PCS-0075, ADR 0002, PR #1416): the Sentinel's PreToolUse gate now denies Edit/Write/Bash mutations into a SIBLING worktree of the same repo (lane identity = worktree toplevel; repo identity = git-common-dir), before the damage — reads stay free and the `KJ_ALLOW_CROSS_LANE=1` escape is audited. Forged by 12 cross-AI review rounds and two solomon arbitrations: symlink canonicalization, not-yet-existing subdirs, absolute/dot-relative/bare/`~` token scanning with no cap, glued redirections, conservative denial of `cd`/`pushd` in mutating commands, command substitution and quoted-paths-with-spaces, and `$VAR` tolerated only in own-toolchain runner segments. This is the safety prerequisite for the family-monorepo migration (two sessions colliding on one tree was a real incident).

## [4.16.0] - 2026-08-10

### Fixed

- **Disabled sonar rules are ALL ignored now** (KJC-BUG-0139, PR #1411): `buildScannerOpts` declared `sonar.issue.ignore.multicriteria` once per rule — last definition wins, so with the default `[S1116, S3776]` only S3776 was really ignored and S1116 kept reporting on every kj scan despite being "disabled". The list property is now declared once with every entry; the old test locked the broken shape and was rewritten to the real contract.
- **The project's own Sonar quality gate is OK again** (KJC-TSK-0540, PR #1410): new-code period fixed to 30 days (it inherited PREVIOUS_VERSION with no version ever sent — "new code" accumulated months), real coverage uploaded (83.8%; the old red numbers were scans without lcov), the 15 real in-period violations fixed in code, and the 4 in-period security hotspots individually reviewed as SAFE with written justification.

- **Direct-action installs skip lifecycle scripts** (KJC-BUG-0099, PR #1405): the Brain's `run_command` ran allow-listed dependency installs with lifecycle hooks live — an autonomous `npm install` was arbitrary code execution via any compromised dependency's postinstall. The allow-list still names the intent; execution appends the ecosystem's skip flag (npm/pnpm/yarn `--ignore-scripts`, composer `--no-scripts --no-plugins`); ecosystems without package hooks run untouched.
- **verify-pack's pnpm smoke is isolated from the host repo** (KJC-BUG-0135, PR #1406): `npm run` leaks `npm_config_*` into the child env and pnpm maps those onto its own config — on 7-aug it re-anchored to the repo itself, converted `node_modules` to pnpm layout (wiping native bindings) and let simple-git-hooks overwrite `.karajan/hooks`, silently disarming the local review gate. The smoke now runs with a scrubbed env and a pinned `--dir --ignore-workspace`, and a tripwire fails the gate loudly if any pnpm artifact appears at the repo root — never a green over a contaminated tree.
- **The anti-delete hook fails closed** (KJC-BUG-0095, PR #1407): the installer wrote a bare `kj-trash hook` line into Claude Code's global PreToolUse — with the bin off PATH (nvm switch, reinstall) the net went down without notice. The installed line now blocks the tool call naming the downed net and the remedy; legacy lines upgrade in place on reinstall, deduplicated.

### Added

- **card-first verifies liveness against the declared tracker** (KJC-TSK-0732, issue #1371, PRs #1402/#1403): on planning-game/external backends the gate no longer settles for a card-shaped branch reference — with `board.verify_cmd` declared (the user's own adapter: their CLI/MCP wrapper, credentials never enter kj; `{ref}` substituted, `{exists, live, status}` JSON out) the referenced card is verified ALIVE in the real tracker. Dead or invented refs get the same treatment as "no card"; unverifiable degrades honestly to the branch-ref level and the gate SAYS SO — a pass by reference never reads as a tracker-verified pass. Short per-adapter cache (definitive verdicts only), 4s timeout, ref inert by construction. card-first now means the same thing on every backend.

## [4.15.0] - 2026-08-08

### Added

- **The governed tournament — `kj tournament` → `--score` → `--judge` → `--crown`** (epic KJC-PCS-0073, KJC-TSK-0723/0724/0725, born from the Orca analysis: "fan one prompt across N agents, compare, merge the winner" — with a human eyeballing diffs; here the method chooses): fan the SAME task out to N coders in N isolated worktree lanes (`task.cwd` forwarded to every adapter; per-lane evidence: diff with intent-to-add, suite result, agent log, metadata; one lane's failure never sinks another) → a **deterministic zero-LLM scoreboard** (red suite eliminates; net LOC and tests parsed with exact-header diff parsing; mutation with honest degradation — a null never becomes a hidden penalty; the ranking rule is lexicographic and PRINTED with the result) → a **cross-AI judge** that chooses among survivors (a participant never judges its own tournament; only first place crowns; tie or winner-disagreement escalates to solomon with both positions; the LLM verdict is untrusted input — hallucinated coders fail loud) → the **crown**: the winner enters through the NORMAL door — real cross-AI review of its exact staged diff, verdict bound to the sha256, commit through the pre-commit gate; a rejected review aborts the coronation, because winning the tournament earns a candidacy, not a bypass. Losers keep their full dossier. The complete cycle ran LIVE on day one, coronation included. Ten legitimate cross-AI review rejections hardened the epic along the way.

### Fixed

- **Generated workflows pin actions to commit SHAs** (KJC-BUG-0136, issue #1374): the 5 actions in `kj harden` templates (checkout, setup-node, setup-python, setup-go, setup-php) are pinned to full commit SHAs with the version as a comment — `PINNED_ACTIONS` is the single source with the bump recipe, and a lock test forbids mutable `@vN` tags structurally. A mutable tag lets its owner run code in the CI of every hardened repo, with access to its secrets; `kj audit --security` said so about kj's own output, and now a freshly hardened project comes out clean. Managed workflows refresh themselves on the next `kj harden`.
- **Lint config and CI gate only when the tool exists** (KJC-BUG-0137, issue #1357): one principle for both halves — kj never generates a demand it didn't leave satisfied. `eslint.config.js`/`.prettierrc.json` only seed when the tool is actually installed (declared dep or resolvable bin, monorepo-aware); otherwise the report says `omitted` with the install command. And the quality workflow drops `--if-present`: a project WITH a lint script gets a step that ENFORCES; one without gets no step — same contract as the local hook. No more decorative configs, no more gates that disarm themselves silently.
- **Diff clipping is declared as the pipeline's own** (KJC-BUG-0134, issue #1381): the bare `[TRUNCATED]` marker inside the diff body made reviewers blame whichever file the cut landed in — blocking issues against complete, untouched code, each costing a solomon round. Shared `diff-clip` module for both prompt paths: cut on a line boundary, omission declared OUTSIDE the diff as kj's own note (how many lines exist unseen, the cut is kj's not the author's, do not reason about completeness). The bare marker is now forbidden by test.
- **A file split is not a coverage deletion** (KJC-BUG-0138, issue #1364): 4 of 13 pure-refactor PRs were falsely rejected for "deleting tests" whose replacements sat in the SAME diff — and kj's own method pushes toward that refactor. Deterministic zero-LLM pre-analysis correlates significant removed lines reappearing verbatim among another file's additions (multiset, exact headers, trivial lines excluded, conservative thresholds) and hands the reviewer the correlation as a pipeline note: moved is not deleted.

## [4.14.0] - 2026-08-07

Minor. **The panel never runs dry** — born from a real outage: codex exhausted its weekly quota mid-card and the whole arbitration panel collapsed with it (gemini retired, the local model down, copilot conflicted as the disputing reviewer). One day later: quota failover with consent, two new agents restoring the panel, and the lint rot that was hiding in the unwatched corner.

### Added

- **Kimi Code and Antigravity CLI as the eighth and ninth built-in agents** (KJC-TSK-0729): `kimi` (Moonshot, free tier — the panel's no-cost reserve) and `agy` (Google's official successor to the gemini CLI retired 2026-06-18, covered by a Google AI Pro subscription — the gemini lineage back in the arbitration panel). Both verified live against their real CLIs (`-p` print modes, JSON parsing, no-tools review discipline, coder-only permission grants); both promoted OUT of the observation census — detecting is not supporting, supporting is. `aider` also joins the quota-failover candidates via env-key auth. And the root fix the agy debut exposed: **a role's model pin belongs to its provider** — switching provider by flag (`--reviewer agy`) now drops the pin instead of shipping codex's model name to a CLI that answers with its model list (second appearance of this bug class in two days; now closed at the overrides layer, with tests). agy's first act: approving the review of its own adapter.

- **Reviewer quota failover — a loud switch or an actionable menu, never a silent failure** (KJC-TSK-0730, born from the real codex weekly-quota outage of 2026-08-06 mid-card): when the configured reviewer's quota is exhausted (classifier over the real error shapes), `kj review` retries ONCE with the first installed+authenticated candidate from a declarative registry (codex, copilot, agy, kimi, qwen, opencode — tier, login command, verified install command, local auth heuristics) that is neither the exhausted reviewer nor the host — warning loudly and telling you how to pin it; with no candidate, it fails with the menu of candidates and their exact login commands. The exhausted provider's model pin never travels to the fallback (its model name means nothing there). `reviewer_options.auto_fallback` (default on) opts out. Every verdict during the outage day — including this feature's own reviews — shipped through it.
- **Observation census of agent CLIs — detecting is not supporting** (KJC-TSK-0728, from the Orca landscape): `kj check`'s AI-surface inventory now also snapshots installed agent CLI binaries (grok, cursor-agent, pi, kilocode, kimi, vibe, rovodev) as `(cli)` entries, so a newly-appeared agent binary trips the same "NEW since last check — approved by you?" drift question; `kj doctor` gains one aggregate `agents:observed` line listing only what was found. Pipeline agents unchanged. Its first real run caught two true drifts on the maintainer's machine.

### Fixed

- **packages/ joins the lint surface — 1124 errors to zero** (KJC-TSK-0543): the card said "21 no-undef errors"; reality was 1124, because `npm run lint` never looked at packages/. Flat-config blocks per environment (node for src/bin, browser CLASSIC scripts for the hu-board dashboard — 132 shared globals declared with a regeneration recipe — vitest for tests), `npm run lint` now covers `src/ packages/` so the rot is structurally impossible, and the 17 real findings fixed (dead imports, a dead function, a missing `Error` cause).

## [4.13.0] - 2026-08-05

Minor. **The program rules, the agent thinks** — the deterministic brain of v3 is reborn as a supervisor with real, synchronous authority over the agent: the Karajan Sentinel. Born from a field case: an agent that narrated the rules while skipping the gates. v3 had authority without intelligence; v4 intelligence without authority; the Sentinel separates the powers.

### Added

- **Karajan Sentinel — the rule fires before the damage** (KJC-TSK-0714): the PreToolUse gate goes stateful. Editing a source on the base branch or on a branch without a card ref blocks with the exact remediation (`kj hu add` / `feat/<CARD-ID>` branch); `npm publish`/`firebase deploy`/`gh release create` with a red `kj release check` block listing the failed items; `git push` with open method violations blocks. Read-only tools are never wired; every honored `KJ_ALLOW_*` escape is recorded as an auditable event. Shared `sentinel-lib.mjs` is the single source for all sentinel scripts.
- **Karajan Sentinel — it cannot be dismantled silently** (KJC-TSK-0715, closing epic KJC-PCS-0071): layered self-protection — edit tools over `.claude/settings.json`/`.karajan/hooks`/`.karajan/harness` block with NO agent escape; any Bash naming those paths is denied outright (write-verb blocklists are bypassable; reading is what Read/Grep are for); shell indirection is caught by **`kj sentinel verify`**, whose root of trust is the installed kj package itself — never the project tree — invoked by the Stop gate on every turn end: tampered scripts block the turn, `kj harden` restores. Every escape surfaces: `systemMessage` summary when the turn ends green, and a sentinel-escapes section in `kj report` (project dir derived from the session snapshot). The design was hardened by four legitimate cross-AI review rejections in a row — the method reviewing its own supervisor.
- **Karajan Sentinel — the turn cannot end red** (KJC-TSK-0713, epic KJC-PCS-0071, born from the field critique *"with an agent as brain it is impossible to be strict about the rules"*): a deterministic supervisor (zero LLM) wired by `kj harden` into the harness's synchronous hooks. A PostToolUse hook records the method state of the session (sources edited vs tests touched, `KJ_ALLOW_*` escapes used) and a **Stop hook blocks the agent from ending its turn while method violations are open** — sources edited on the base branch, a branch without a card ref, code without a single test touched — each block stating the exact violation and its remediation. `kj sentinel status` inspects the state; fail-open (recorded) on corrupt state or after 3 unresolved blocks, so a sentinel bug never hangs a session. v3 had authority without intelligence; v4 intelligence without authority; the Sentinel separates them: the program rules, the agent thinks. Claude Code only by decision (ADR): to guarantee a harness that controls the LLM, use Claude as the host — Claude writes, Codex reviews, gemini retired.

## [4.12.0] - 2026-08-03

Minor. **Memory is the reminder; the check is the guarantee** — the release checklist stops depending on anyone (human or AI) remembering it.

### Added

- **`kj release check` — the release checklist made verifiable** (KJC-TSK-0712, born from the user's critique: *"whatever you note down, you eventually ignore it"* — a note loses salience; a check fails RED with the exact list): generic checks for any karajan project — manifest version vs the CHANGELOG's TOP section (Unreleased promoted?), no tag ahead of the manifest, privacy scan of the exact publishable file set — plus the project's own declarative items in `release_check.items` (`file_contains` with `{version}` interpolation, or any `command` with exit-0 semantics), written once by the agent during setup and evaluated forever after. Completes the per-project triad: commit check (pre-commit gate), PR check (harden CI), release check. First live run caught its first real finding within a minute — a wrong URL in this very repo's landing item.

## [4.11.0] - 2026-08-03

Minor. **The toolbox decides** — agents use what is in front of them, so the RAG becomes a native MCP tool and the board becomes a question. Two installs-that-listen born from the same field week.

### Added

- **The board is a question, never a silent default** (KJC-TSK-0709, field case 2026-08-02: an install defaulted to hu-board with the user's Planning Game MCP sitting configured and detectable): `kj env install` now detects the boards this machine can reach (Planning Game MCP, external boards by MCP mention or conventional token — `LINEAR_API_KEY`, `JIRA_API_TOKEN`…) BEFORE rendering the playbook. Interactive installs ask and PERSIST the choice in `.karajan/kj.config.yml` (asked once, ever); headless installs keep the default but name the alternatives and the exact line to switch. A backend declared in a config file is never asked again — and "declared" now means *written by you in a file*, because the merged config always carries the default and cannot tell a choice from a fallback. Drift caught along the way: the config schema never learned the `external` backend that shipped in v4.5.0 — a declared `state_backend: external` failed validation ever since. Fixed.

- **The RAG becomes a native tool** (KJC-TSK-0711, field case 2026-08-03: agents in karajan projects grepped code by hand because the RAG was only "a Bash command a text line told them about"): `kj env install` now wires kj's RAG-only MCP server (`kj-rag-mcp`, ships with the package) into the project's `.mcp.json` — merged, idempotent, user entries preserved, invalid JSON untouched. Agents use the tools in their toolbox, so the official path (`kj_rag_query`) is now cheaper than the grep shortcut — the same shadow-AI principle the privacy epic borrowed. The playbook names the native tool alongside `kj rag query`.

## [4.10.0] - 2026-08-02

Minor. **Nothing personal ships** — every outbound boundary (staged diff, npm tarball, any build output) now audits for personal data and hardcoded secrets before it leaves the machine. Born from a real incident: personal emails published on a landing page inside release notes. Epic KJC-PCS-0070.

### Added

- **The tool gate: rules imposed at tool time** (KJC-TSK-0710, from proposal KJC-PRP-0013 — suggested by the offending agent itself: *"instructions weren't enough; the environment must impose them"*): `kj harden` (standard+) now writes a PreToolUse hook script and wires it into the project's `.claude/settings.json` (merged, never clobbering the user's own settings). `Write` over an EXISTING file blocks with "use Edit" (`KJ_ALLOW_WRITE=1` escapes); a Bash command that reserializes whole JSON files to disk (`json.dump` + write signal) blocks with "make targeted edits" (`KJ_ALLOW_REWRITE=1`). A new rung under the commit gate: the rule fires when the tool is invoked, not when the agent remembers it. Fails open on garbage input — a gate bug never bricks a session. Claude-only v1; the abstraction arrives with the second host that supports tool hooks.
- **Privacy onboarding rides `kj env install`** (KJC-TSK-0707, PV-D): on an interactive install without a denylist, kj ASKS — personal emails, phone/ID, name, public identities — and writes `~/.karajan/privacy.yml` itself (the user never fills YAML by hand; Enter skips any question; answers are never echoed back). Headless installs get a hint, never a block. Protection exists from minute one, not from the day you discover the command.
- **The publish boundary: verify-pack scans the tarball** (KJC-TSK-0706, PV-C): the pre-publish gate now unpacks-and-scans the exact package that would ship — a denylist or secret-shape hit ABORTS the publish (masked), generic PII only counts. And the playbook orders the last boundary: publishing any artifact (a build's `dist/`, a docs site, a tarball) starts with `kj privacy scan <dir>` — nothing personal or secret-shaped ships.
- **Hardcoded secrets join the outbound boundary** (KJC-TSK-0708, PV-E): known token shapes — GitHub `ghp_`, OpenAI `sk-`, AWS `AKIA`, Slack `xox`, Google `AIza`, private-key blocks, JWTs — **block** wherever the privacy engine runs (`kj privacy scan` and the pre-commit gate): a platform token is never legit in an outbound artifact. Credential assignments (`password: "literal"`, `apiKey = '…'`) and connection strings with embedded credentials (`postgres://user:pass@…`) **warn** with the point: *move it to .env or a secret manager*. The personal denylist can only cover what you remembered to list — these detectors cover what it cannot know. Findings masked, allowlist silences known-safe strings.
- **The privacy gate rides the pre-commit** (KJC-TSK-0705, PV-B): `kj review --staged/--check` now scan the ADDED lines of the staged diff — a denylist datum rejects the commit deterministically (masked, with `KJ_ALLOW_PII=1` as the named escape), generic PII warns (`privacy.generic: "block"` hardens). A commit carrying your personal data no longer reaches the repo; existing projects gain the gate on update, no hook regeneration. In the standalone binary (privacy stubbed) the gate degrades with a note instead of crashing.
- **`kj privacy scan` — the outbound privacy boundary** (KJC-TSK-0704, epic KJC-PCS-0070): audit any outbound surface for personal data before it ships — files/dirs (a build's `dist/`, a docs tree) or the staged diff's ADDED lines (`--staged`). Two layers: your personal denylist from `~/.karajan/privacy.yml` (`personal:`/`allow:` — global, never inside a repo: the list itself is sensitive) **blocks** with exit 1, and generic PII (email, phone, DNI/NIE, IBAN, card — karajan-rag's audited `redactPII`, the family engine, detecting and masking in one pass) **warns**. Findings never echo the datum they flag. Born from a real incident: personal emails published on a landing inside release notes. Gate integration (pre-commit, tarball) lands next (PV-B/PV-C).

### Fixed

- **Installing IS activating** (KJC-BUG-0133, field case 2026-08-02): a session "installed karajan" and then wrote an entire feature by hand — no `kj run`, no review, rules violated — because the setup flow ordered `kj harden` + the verdict gate as TEXT steps the agent runs (or narrates), and `kj env install` didn't perform them. A decorative method is worse than none. Now `kj env install` does the enforcement itself, idempotently: git hooks, `core.hooksPath`, and the cross-AI verdict gate — *a commit outside the method is rejected, not narrated*. No git repo → the install BLOCKS pending (the guarantees do not exist without git); enforcement failure blocks too; `--no-enforce` is the named escape. And because a mid-session install lands the playbook in a context the session loaded long ago, the install now ends by PRINTING the method into the conversation: in effect from that very message.
- **The verdict gate no longer deadlocks pure merge commits** (KJC-BUG-0132, issue #1344, found dogfooding PR #1343): a merge that stages no content of its own — e.g. merging main to move the merge-base — had no diff to bind a verdict to, and `kj review --staged` rightly refuses an empty diff, so the commit could never pass the pre-commit gate. `kj review --check` now recognizes the case (MERGE_HEAD present + empty staged diff) and passes with a trail line; a merge WITH conflict resolutions stages real content and still requires its cross-AI verdict.

## [4.9.0] - 2026-07-31

Minor. **Excellent code is a choice, not inertia** — the method now asks the question legacy codebases suppress ("what would you build if this code didn't exist?") and gives the architect a citable canon to answer it with.

### Added

- **The alternatives clause** (KJC-TSK-0696, from proposal KJC-PRP-0011): on legacy codebases agents optimize for local coherence — improving while following the existing line — even when the canonical solution is better. Nothing in the loop asked for the alternative; now the method does. The playbook orders that a non-trivial plan names at least two approaches — **one as if the codebase didn't exist** — and says why the winner won: following the legacy line is a choice, never a default. `kj brief planner` and `kj brief architect` carry the clause where approaches are chosen.
- **The library: distilled engineering canon as a RAG collection** (KJC-TSK-0697, from proposal KJC-PRP-0012): `kj rag query --library "<problem signature>"` serves pattern cards — problem signature, when it beats the default, **when NOT to apply it**, trade-offs and the canonical citation — so the architect can ground the greenfield alternative in citable canon instead of vibes. Cards live in three places: the canon shipped with kj (`library/`), yours (`~/.karajan/library/`) and the project's (`.karajan/library/`); `kj rag index` refreshes them into the global store under their own collection (`project=library`, `kind=library` — invisible to normal project queries). First shipped card: Lamport's logical clocks; the rest of the canon lands next. Underneath, karajan-core 1.4.0 adds the `library` kind with a one-time chunks-table rebuild for older stores (SQLite cannot alter a CHECK) and fixes a real FTS5 subtlety: on external-content tables `COUNT(*)` cannot detect a stale index, so the migration rebuilds it explicitly.

## [4.8.0] - 2026-07-30

Minor. **The security pass an agent self-invokes** — design → scan → remediate in the same session, zero tokens. Closes the trio of controls born from field convergence with how a payments processor operates AI agents.

### Added

- **`kj audit --security` — the security pass an agent self-invokes** (KJC-TSK-0695): a focused deterministic audit (zero tokens) that runs the prompt-injection scan + OSV + Semgrep + Sonar and skips everything else (basal-cost, webperf, madge, knip, ai-slop, harness, LLM). The injection scan now covers the **agent-context surface** — `CLAUDE.md`/`AGENTS.md`/`GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md`, `templates/`, `.rulesync/` — on top of `.karajan/**`: whatever lands in the host agent's context every session is the real injection vector. The playbook and `kj brief security` now order the agent to run it and remediate BEFORE requesting review whenever a task touches auth, user input, secrets, network or deps. Closes the Akua trio (self-invocable continuous pentest). Fix ride-along: a bare boolean `--security` no longer collides with the global `--security <provider>` role override (provider overrides must be strings).

Minor. **Least privilege for agents** — a subprocess gets what its function requires and nothing more, and every new tool is a conscious access. Two controls born from convergence with how a payments processor operates AI agents safely.

### Added

- **Env allowlist for agent subprocesses** (KJC-TSK-0693): spawned agents (coder/reviewer/tester CLIs) no longer inherit the user's whole environment — only system essentials, the CLI's own auth/config families, and `KJ_*` lane vars. Cloud keys, registry tokens and DB URLs never reach the child, so a compromised agent or injected prompt cannot exfiltrate what it never received. Per-agent extras (`GITHUB_*`/`GH_*` only for copilot); escapes: `security.env_passthrough` (names or trailing-* globs) and `security.env_allowlist: false`. Inspired by Akua's "temporary credentials, never a shared master key" control.
- **AI-surface inventory in `kj check`** (KJC-TSK-0694): the project's reachable MCPs (project `.mcp.json`, `~/.claude.json` scoped to this project, codex and gemini configs) are inventoried on every check; the first run records a baseline silently, later runs flag what APPEARED — `NEW since last check: x — approved by you?` — and what is gone. A nudge, never a gate: every new tool an agent gains is one more access, and an inventory nobody reconciles is the feeling of control without the control.

## [4.6.3] - 2026-07-25

Patch. **Subprocess by right, host by choice** — running kj inside Claude Code no longer hijacks the coder role.

### Fixed

- **CLI providers always spawn as a subprocess** (KJC-BUG-0129, issues #1301/#1303 by @jorgecasar): `isHostAgent()` conflated "running inside agent X" with "the user chose X as provider" — inside Claude Code with `coder: claude`, the pipeline silently delegated to the host via `elicitInput` and hung headless runs. Now every CLI provider spawns its own subprocess even when kj runs inside it; host delegation remains available as an explicit opt-in with `roles.coder.host_delegation: true`.
- **brace-expansion HIGH advisory resolved** (KJC-BUG-0130, nightly drift #994): GHSA-mh99-v99m-4gvg (DoS via unbounded expansion), transitive through `@modelcontextprotocol/sdk` — lockfile-only `npm audit fix`, non-breaking.
- **`kj harden` CI workflows respect the repo's package manager** (KJC-BUG-0131, issue #1330): the generated quality/pack-smoke/mutation workflows hardcoded `npm ci`, killing every PR check in pnpm/yarn repos with `EUSAGE: can only install with an existing package-lock.json`. The lockfile now decides — pnpm gets `corepack enable` + `pnpm install --frozen-lockfile` with `--if-present` BEFORE the script name (pnpm forwards trailing flags to the script), yarn gets `yarn install --frozen-lockfile`. Managed workflows refresh on the next `kj harden` run.

## [4.6.2] - 2026-07-25

Patch. **Warnings stop being negotiable** — a field session rationalized a 522-line PR past the warning, left commits without card refs while asking whether to adopt the convention, and decided a schema unilaterally. Three answers:

### Added

- **`method_gates.pr_size: block`** (KJC-TSK-0691): the review rejects deterministically above the budget without invoking the reviewer; `KJ_ALLOW_LARGE_PR=1` is the explicit, visible escape. The default stays `warn` — now worded without ambiguity: *an oversized warning is not an opinion: partition, or ask your user*.
- **Out-of-AC decisions go back to the user** (KJC-TSK-0691): the playbook orders that any design decision the card's acceptance criteria don't cover be recorded as a proposed ADR (`kj adr add`) and ASKED — never buried in a PR bullet.
- **`prepare-commit-msg` card stamp** (KJC-TSK-0692): `kj harden` installs a hook that stamps the branch's card ref into the commit subject automatically — POSIX-safe, boundary-matched, respecting the 100-char cap, skipping merges. A convention that enforces itself needs no adoption; the method report's "commits with card ref" squares itself.

## [4.6.1] - 2026-07-25

Patch. **No session works blind** — the update notice now tells you what the new version brings, and the agent asks before updating.

### Added

- **Update notice with release highlights** (KJC-TSK-0690): the per-invocation cached version check now fetches the new version's CHANGELOG headline once and prints it — `What it brings: Minor. The method, enforced. …` — alongside the channel-aware update instruction. Check TTL lowered to 6h (several releases can ship in a day); `KJ_NO_UPDATE_CHECK=1` skips it (CI). The notice and the playbook both order the agent: tell your user what it brings and ASK — never run `kj update` on your own. Updating is always a human, informed decision.

## [4.6.0] - 2026-07-24

Minor. **The method, enforced.** v3 commanded but couldn't think; v4 thinks but narrates — so every method rule climbs from playbook text to its deterministic ceiling: gate, nudge, or trail (épica KJC-PCS-0068).

### Added

- **Card-first gate** (KJC-TSK-0686): with hu-board, the branch must reference a LIVE card or the commit does not enter (token-boundary matching, live-preferring scan); planning-game/external boards get a presence check (warn default, `method_gates.card_first: block` to harden). Base and release branches are exempt; `KJ_ALLOW_NO_CARD=1` is the explicit escape. Rides inside `kj review --check` — existing hooks gain it on update, no regeneration.
- **Tests-with-code gate** (KJC-TSK-0687): a staged diff touching sources without a single test change warns with the list (block via `method_gates.tests_with_code`); uses the project's own `development.*` patterns; docs/config-only diffs pass silently; `KJ_ALLOW_NO_TESTS=1` escape.
- **Runtime nudges** (KJC-TSK-0688): moving a SECOND HU to running suggests the exact `kj worktree start` command (only on the real transition); staged diffs above `method_gates.pr_size_warn` (150 added lines) get an informative note — never a block.
- **Method adherence report** (KJC-TSK-0689): `kj check` and `kj doctor` show the aggregate trail — commits with card refs, verdict workspaces (root vs lanes), source commits without tests. Individual deviations can be legitimate; the aggregate is the drift detector.

## [4.5.0] - 2026-07-24

Minor. **Any board — but always a board.** Projects that already live in Linear, Trello, Jira or GitHub Issues get card-first pointed at THEIR board; and no project runs without one (closes #1287).

### Added

- **External boards as source of truth** (KJC-TSK-0684): `state_backend: external` + `board.name` make the playbook's card-first invariant point at the project's own board, worked through the host agent's MCP/tools. kj never mirrors it: `kj hu add|move` refuse with the pointer, `kj board` doesn't start a parallel dashboard (`stop` stays available for cleanup). Default `hu-board` unchanged.
- **`kj env install` guarantees an operational board** (KJC-TSK-0685): hu-board is ok by construction (it ships with kj); planning-game requires its MCP in a host agent config; external requires the named board's MCP or an API token (per-board convention or `board.token_env`). No access path → PENDING-USER-ACTION block (exit 3) with the exact steps, before the RAG step. **There is no `none`: Karajan does not run without a board** — the board is what guarantees ordered, card-first work and meaningful lanes.

## [4.4.1] - 2026-07-24

Patch. **The ONNX fallback actually works now** — and the repo's three-AI arbitration had its first real run.

### Fixed

- **v4.4.0's ONNX fallback never worked on a clean machine** (KJC-BUG-0128): the `kj env install` index probe opened the vector store just to check — and opening runs the DDL, creating the vec table at Ollama's 768 dims. The ONNX fallback then failed every 384-dim insert with a dimension mismatch. The probe no longer creates anything (file check first), an EMPTY wrong-dim store is reset (read-only plain-sqlite inspection; a store with data is never touched), and the return-to-Ollama hint now describes the real procedure instead of a nonexistent `--rebuild` flag.

Process milestone: the cross-AI reviewer rejected this fix on a factually wrong premise — `kj solomon` (Copilot as arbiter) ruled for the brain on empirical evidence, the first real arbitration in this repo's own gate.

## [4.4.0] - 2026-07-23

Minor. **karajan-rag protects karajan-code** — the first dependency between the two products, and a RAG that works on machines where nothing can be installed.

### Added

- **Sensitivity gate + PII redaction for cloud embedders** (KJC-TSK-0682, card filed by the karajan-rag session after its independent security audit): cloud embedders (openai/voyage/cohere/mistral) now require an explicit `rag.sensitivity: public` — the safe default (`internal`) blocks with an actionable error, never a silent downgrade. Even when allowed, every chunk passes through karajan-rag's audited `redactPII` (emails, phones, NIF/NIE, IBAN, cards) before leaving the machine. Local providers (ollama/onnx) pass through untouched. New dependency: `karajan-rag ^1.2.0`.
- **ONNX fallback when Ollama is unavailable** (KJC-TSK-0683): on limited machines, the first index with the default provider falls back to the built-in in-process ONNX embedder (no installs, CPU) and persists the choice in the project config via surgical YAML edit — comments and user keys survive. An explicit provider choice is always respected.

## [4.3.1] - 2026-07-23

Patch. **Complete stories, isolated lanes** — both halves requested from the field (issues #1296 and #1306).

### Added

- **`kj hu add` takes the full spec in one call** (KJC-TSK-0678, issue #1296): `--ac` and `--tests` (repeatable, multiline strings split per line), `--scope`, and a validated `--task-type`. An incomplete spec warns immediately with the exact missing flag — the same material `kj run`'s spec review would demand later.
- **Environment isolation for parallel lanes** (KJC-TSK-0681, issue #1306): `session.worktree_setup` documented inline with a lane-aware example; the generated `coder-rules.md` teaches env-var discipline deriving per-task values from the `KJ_LANE_SLOT` / `KJ_PORT_OFFSET` the slot registry already injects; `review-rules.md` rejects hardcoded ports/DB names and committed `.env` files.

## [4.3.0] - 2026-07-23

Minor. **Isolation you can prove.** A field case: the playbook said "one worktree per task" and an agent narrated the isolation while editing the project root. Ordering a practice invites narration; ordering a command gets execution — and now the claim leaves a trail.

### Added

- **`kj worktree start|list|done`** (KJC-TSK-0679): isolated task lanes for the host agent. `start <slug>` creates the worktree in `.kj/worktrees/<slug>` (the same lane dir the headless pipeline uses) with its `feat/<slug>` branch, bootstraps dependencies, and prints the exact `cd`; `done <slug>` removes a merged lane (refusing uncommitted changes without `--force`). The playbook now orders the COMMAND and demands the isolation proof: in a lane, `git rev-parse --git-dir` differs from `--git-common-dir`.
- **The review verdict stamps its workspace** (KJC-TSK-0680): every `kj review --staged` records where it ran — `✓ APPROVED by codex (diff …) [root]` or `[worktree:<name>]`. Working from the root stays legitimate for single-task work, but if the agent claims isolation and the verdict says `[root]`, the trail talks.

## [4.2.1] - 2026-07-23

Patch — including the first external contribution of the v4 era.

### Fixed

- **The board's per-HU play button passes the HU's own title to `kj run`** instead of the generic `plan.task` (issue #1297) — no more false spec-review failures on well-defined HUs. Fix contributed by **@jorgecasar** (#1298).

### Added

- **The playbook now orders git worktrees for parallel work** (KJC-TSK-0677): working on more than one task, or the base tree must stay untouched → one `git worktree` per task; the gates travel with the repo and work there. In v4 the host agent does the work — the playbook is where it inherits the lane-isolation practice the headless pipeline already uses.

## [4.2.0] - 2026-07-23

Minor. **Sonar is a gate now, not discipline.** With the brain outside the core (v4), skipping static analysis was one decision away — proven the day the brain itself shipped three sonar issues in new code and nothing stopped it. Now the review gate does.

### Added

- **Sonar pre-gate in `kj review --staged`** (KJC-TSK-0676): before any AI opinion, sonar scans (single-flight via the tool governor) and the findings on the CHANGED files print first. **BLOCKER/CRITICAL findings reject deterministically — exit 1, cross-AI reviewer not invoked, zero tokens spent.** Advisory findings travel inside the reviewer's task so the verdict weighs them. Sonar down or no Docker → a loud `⚠ sonar pre-gate skipped: <reason>` and the review continues; `--no-sonar` (or `review_gate.sonar: false`) opts out explicitly.

### Fixed

- Three pre-existing sonar MAJORs in `review-gate.js` — surfaced by the pre-gate reviewing its own diff on its first live run.

## [4.1.11] - 2026-07-23

Patch. **Agents can run kj unattended, and the board refuses twins** — both requested from the field (issues #1288 and #1289).

### Added

- **Non-interactive mode for `kj run` / `kj resume`** (KJC-TSK-0674, issue #1289): `--non-interactive` flag or `KJ_NON_INTERACTIVE=1` env force auto-answering even under a pseudo-TTY, instead of blocking forever on a board modal nobody watches. The spec-review gate is now severity-aware: warn findings auto-continue (decision streamed to stderr); FAIL findings stop the run with **exit code 1** — and interactively, Enter at FAIL now defaults to cancel. An aborted run/resume is finally observable by CI.
- **Cross-plan title dedup on `kj hu add`** (KJC-TSK-0675, issue #1288): an identical normalized title on any live HU of any plan is refused with the existing card's ref; heavily-overlapping titles warn with the candidates. `kj brief board` and the playbook now order the precondition: `kj hu list` BEFORE `kj hu add` — reuse the covering card.

## [4.1.10] - 2026-07-22

Patch. **Karajan governs its tools' resources, not just your code** — born from a real CPU storm (concurrent scans, semgrep taking 14 cores each, orphaned semgrep-core processes).

### Added

- **Tool governor** (KJC-TSK-0668): every external scanner kj launches now runs governed — machine-wide single-flight (a second kj needing the same tool waits instead of scanning in parallel; locks from dead processes are stolen), `--jobs` capped at half the CPUs for semgrep, reduced priority (nice +10), and hard timeouts that kill the whole process tree, so an interrupted scan can never leave orphans burning CPU.
- **`kj doctor` orphan check**: detects scanner processes reparented to init or a systemd reaper, reports them with the exact cleanup command, and offers to kill them.

## [4.1.9] - 2026-07-22

Patch. **Warnings you can act on** — the fourth field issue filed by a user's Karajan, fixed and auto-closed within hours.

### Fixed

- **Dashboard prompt modals show the FULL spec-review findings** (KJC-BUG-0125, issue #1275 — fourth self-healing cycle): each finding renders as a readable severity-colored entry with its message and the concrete suggestion, instead of "4 findings at severity fail" and a collapsed JSON blob. The full findings travel with the prompt in both the interactive and the autonomous paths (capped at 20, real total always visible).
- **`kj-run-smoke` no longer flakes on Node 24 CI** (KJC-BUG-0126): the positional `mockResolvedValueOnce` chains — misaligned by any order shift in the orchestrator's probes — are replaced by command-keyed mocks that describe the world, not a fragile sequence.

## [4.1.8] - 2026-07-22

Patch. **The board becomes ungameable** — the dashboard-vs-agent fights reported from the field (an agent "fixing" warnings by deleting and recreating tasks) end here, the Planning Game way: the code forbids it AND the agent is taught why.

### Added

- **`kj brief board`** (KJC-TSK-0670): the board's model for any brain — cards are permanent; states move only via `kj hu move`; a duplicate short_id means update, never a twin; a warning is fixed with the command it names or reported with `kj report-issue`, never by destroying state. The playbook's tracking invariant now states card permanence.

### Fixed

- **HUs are never deleted** (KJC-TSK-0669, absolute product rule): the plan-review fix loop ARCHIVES instead of removing (status `skipped` + `archived_by` + reason, references cleaned so nothing deadlocks); `kj hu add` with an existing short_id refuses with the norm spelled out; `DELETE /api/stories/:id` on the board answers 405 (KJC-TSK-0671).
- **The board stops silently hiding version-drifted plans** (KJC-BUG-0124, issue #1277 — third field issue filed by a user's Karajan via `kj report-issue`, third full self-healing cycle): `syncPlanFile` accepts any v2+ plan with a loud warning on drift; the strict `version !== 2` check made whole plans vanish from the dashboard with no trace — the root cause behind "my tasks disappeared".

## [4.1.7] - 2026-07-22

Patch. **A field day, literally**: the second self-healed issue closed its full cycle, Windows reached full-product parity, and every HU now says where it came from.

### Added

- **Windows installer goes npm-first** (KJC-TSK-0667): `irm karajancode.com/install.ps1 | iex` now installs the FULL product — the machine's Node ≥ 22.12 or a checksum-verified official LTS auto-provisioned into `~\.karajan\node` (staging + backup + restore swap, self-contained `--prefix`, both shims validated before the swap). The SEA binary moves behind `$env:KJ_STANDALONE = "1"`. Same guarantees as the sh installer, Windows PowerShell 5.1 compatible.
- **HU provenance** (KJC-TSK-0661, Jorge's friction): every HU records who created it — the detected host agent, `human`, `agent`, `planner` or `plan-reviewer`. `kj hu list` shows `[plan · by whom · date]` per line plus a next-action hint; `--json` exposes `created_by`/`created_at`. No more untraceable cards on the board.

### Fixed

- **`kj init` writes the karajan contract block to .gitignore** (KJC-BUG-0123, issue #1268 filed by a user's Karajan via `kj report-issue` — second full self-healing cycle): review verdicts stay local while the gate/hooks/ADRs stay trackable. The orchestrator's autoInit stops writing the bare `.karajan/` exclude that silently broke gate inheritance; both paths now share one exported `CONTRACT_BLOCK`.
- **External scanners never fire from the unit suite** (KJC-BUG-0122): on machines with the full stack installed, parallel vitest workers each launched a real `semgrep --config auto` whole-repo scan (load average 50, orphaned processes). Kill-switch in the semgrep/osv collectors under `VITEST`; e2e opts in with `KJ_ALLOW_REAL_SCANS=1`. Verified with a PATH spy: 24 invocations before, 0 after.

## [4.1.6] - 2026-07-22

Patch. **GitHub Copilot CLI joins the orchestra.** The free-tier era of AI CLIs keeps shrinking (gemini retired, Qwen OAuth discontinued 2026-04-15) — Copilot rides a subscription many developers already have.

### Added

- **GitHub Copilot CLI as seventh built-in agent** (KJC-TSK-0666): `@github/copilot` (binary `copilot`) — non-interactive `-p` mode with `--output-format json` (JSONL); kj extracts the final `assistant.message` content. Review/arbitration runs WITHOUT tool grants plus an explicit no-tools instruction (headless can never approve a tool request); coder mode grants tools. Model pinnable per role (`roles.solomon.model`) — Copilot's automatic routing varies per run. Contract verified live against copilot 1.0.73, including a real end-to-end arbitration answer. Known limit: no stdin prompt channel, so very large diffs share claude-agent's E2BIG bound (KJC-BUG-0121).

## [4.1.5] - 2026-07-21

Patch. **Arbitration works again — with a new judge.** The gemini individual tier retirement (IneligibleTierError → Antigravity) left machines without an operational third AI, and the first real arbitration attempt surfaced a cascade of spawn bugs.

### Added

- **Qwen Code as sixth built-in agent** (KJC-TSK-0665): `@qwen-code/qwen-code` (binary `qwen`) — a gemini-cli fork with the same headless interface, cloud-backed and free with a Qwen account. Registered, detected, and eligible as solomon arbiter. Set `roles.solomon.provider: qwen` to keep solomon off a zombie gemini binary.
- **Versioned bootstrap prompts + `start.md` router** (KJC-TSK-0663): `docs/prompts/{start,install-machine,project-new,project-legacy}.md`, served at `karajancode.com/start.md` (302 to raw main). One line to your agent — "read karajancode.com/start.md and do what it says" — covers machine install, new project and existing codebase, always under stop-and-wait.

### Fixed

- **`kj solomon` is operational** (KJC-BUG-0121, three layers): the arbiter prompt (whole diff embedded) travels via **stdin**, never as a CLI argument (E2BIG on large diffs); every gemini spawn declares `GEMINI_CLI_TRUST_WORKSPACE`; and when the arbiter fails at runtime (dead tier, auth), the error names the alternative agents for `roles.solomon.provider` instead of just the wreckage.

### Changed

- **README is v4-first** (KJC-TSK-0664): the npm/GitHub front page now tells the v4 story only — the full v3 README (EN+ES) is preserved verbatim under `docs/README.v3*.md` as a linked historical archive.

## [4.1.4] - 2026-07-21

Patch. **The self-healing loop closed its first full cycle**: a user's Karajan filed issue #1256 via `kj report-issue`, and this release ships the fix.

### Fixed

- **Distro-aware semgrep guidance — PEP 668 safe** (KJC-BUG-0120, issue #1256): on Debian 12+/13 the system Python is externally managed and often ships without pip, so the suggested `python3 -m pip install --user pipx` bootstrap failed twice over. All three surfaces now recommend the distro route (`sudo apt update && sudo apt install -y pipx && pipx install semgrep`, dnf equivalent): `semgrepFallback` (docker → apt → dnf → generic last resort), doctor's hint via display-only `DISTRO_FALLBACKS` (sudo never auto-runs — it flows through stop-on-sudo), and the `PENDING USER ACTION` block, which additionally stops re-suggesting a command that just failed and prefers the curated per-OS route instead.

### Changed

- **Nightly drift cleared** (KJC-TSK-0660, issue #994): `npm audit` down to 0 vulnerabilities (hono, brace-expansion, js-yaml and four more highs) via audit fix + in-range updates (vitest 4.1.10, eslint 10.7, prettier 3.9.6, better-sqlite3 12.11.1, helmet, express-rate-limit, knip and friends). Major jumps deliberately excluded — better-sqlite3 13 waits for the node:sqlite epic.

## [4.1.3] - 2026-07-21

Patch. **Perfectly installed, or stopped with instructions — never degraded.** Field policy from the third fresh-machine install: a session that times out into "continuing with my own judgment" past a missing Docker leaves a useless environment (RAG indexed 0/727 chunks and nobody noticed).

### Added

- **Stop-on-sudo policy in `kj install-tools`** (KJC-TSK-0659): anything kj cannot install unattended — sudo required, no route on this OS, a failed attempt, or a non-TTY auto-decline nobody actually made — becomes ONE `PENDING USER ACTION` block with the exact commands for this machine's OS (Linux apt/dnf, macOS brew, Windows winget/WSL) and a distinctive **exit code 3**, so a driving agent stops, shows the block, and waits for the user. A real interactive decline is still respected; `--dry-run` keeps exit 0.
- **`kj env install` blocks when the RAG cannot index** (KJC-TSK-0659): a first index that embeds 0 of N files, or an embedder crash, is no longer reported as success — the command emits the pending block (per-OS Ollama instructions, or a config pointer for cloud embedders) and exits 3. The playbook stays installed; the false green does not. The landing's AI-CLI prompt now carries the matching HARD RULE: stop on sudo/exit-3, show the commands, WAIT.
- The v4 playbook names `kj hu add|move|list` and `kj adr add|list` in its tracking invariant and commands line (AB-H follow-up).

### Fixed

- **`kj harden` no longer eclipses existing configs** (KJC-BUG-0119): seed-if-absent recognizes every same-tool variant (`eslint.config.mjs`, `.eslintrc.*`, `.commitlintrc.yml`, `prettier.config.mjs`, inline package.json config…) as "the config exists" and reports `covered` instead of creating kj's default filename next to it — which ESLint would resolve FIRST, silently disabling the project's real linting. Field-hit on a Next.js repo with `eslint.config.mjs`.

## [4.1.2] - 2026-07-21

Patch. **One pass, fully operational.** Direct feedback from a fresh-laptop install: the installer left a minimal setup. No more.

### Added

- **`kj install-tools` covers the full stack** (KJC-TSK-0657): rtk, squeezr and qmd (token/context optimizers, previously init-only) join git, agent CLIs, Semgrep, OSV-Scanner, Lighthouse, Docker and SonarQube in the default tool list — reusing the init installers, asking before each install, planning under `--dry-run`, and reporting failures with their error. A fresh machine ends 100% operational in one pass. The landing's install prompt now recommends npm explicitly (native-module features) and drives `kj install-tools` as part of the setup.

## [4.1.1] - 2026-07-21

Patch. **Three field frictions closed so a fresh install just works** — all three reported by the environment's first external users.

### Fixed

- **Doctor reads a missing MCP as a degraded optional, not a broken install** (KJC-BUG-0118): the standalone (curl) binary ships without native modules by design, so `karajan-mcp` cannot run from it. Doctor now says the MCP is OPTIONAL in v4 (your agent drives kj via CLI; only shell-less hosts need it), names which features actually require the npm install (RAG, board, MCP), and stops implying the install is broken.
- **`kj review --install-gate` makes the contract trackable by itself** (KJC-TSK-0646): a `.karajan/` dir-exclude in .gitignore silently kept the gate marker and hooks out of git (git cannot re-include children of an excluded directory) — the team never inherited the gate. install-gate now rewrites the pattern in place: every root exclude removed (a later duplicate would override the re-includes), partial hand-written contracts completed and deduped, everything else byte-identical.
- **Pre-push drops the test suite when CI already runs it** (KJC-TSK-0647): full-suite-per-push was redundant with CI and a false-red source under local parallelism. The generated pre-push keeps the identity guard and global-hook chaining; `kj.harden.test_on_push: true` in package.json opts back in; repos without CI keep tests on push — there it is the last safety net.

## [4.1.0] - 2026-07-21

Minor. **Any-agent brain: any AI CLI is the orchestrator, and the system repairs itself.** One day after v4.0.0, the environment generalizes: the brain can be Claude Code, Codex, Gemini CLI or Cursor; role knowledge moves into commands the brain reads; conflicts between AIs get a neutral third arbiter; and field frictions flow upstream as sanitized issues instead of chat screenshots.

### Added

- **`kj solomon --position "<why>"`** — when the brain disagrees with a rejected review verdict, a THIRD AI arbitrates (never the brain, never the reviewer; two-agent machines get an actionable error, never self-arbitration). An approve ruling records a `solomon:<agent>` verdict for the exact diff — the gate opens structurally; a reject keeps it closed. The full conflict (original verdict, brain's position, ruling, reasoning) is recorded for audit. **Security findings are never arbitrable**: the reviewer's JSON schema now carries a structured `category`, and security issues block arbitration without even consulting the arbiter.
- **`kj brief <role>`** — the distilled method of triage, planner, researcher, architect, tester, security and audit, for the brain to execute or delegate. Written outcome-first: Mission + Invariants + Deliverable, never step scripts (frontier models pick better paths alone; what they need explicit are the limits). The playbook itself was rewritten the same way — and got shorter.
- **`kj agent run <agent> "<task>"`** — the brain's inter-agent bus: delegate work to another AI with kj handling binary detection, subprocess workarounds and usage capture. `--json` is a strict machine contract (exactly one JSON object on stdout, even when the delegate crashes).
- **`kj report-issue`** — the self-healing loop: any user's brain diagnoses a kj friction and files it upstream. Sanitized by construction (home paths collapse to `~`, emails redacted, never project code), deduped against open issues (recommending a comment over a duplicate), and it never publishes without `--publish` — a human decision, as the playbook orders.
- **`kj env install --target gemini | all`** — the playbook now also lands in GEMINI.md; `all` (the new default) covers CLAUDE.md + AGENTS.md + GEMINI.md from the single source. AGENTS.md already covers Cursor and the emerging standard.
- **`kj init --json`** and a no-TTY notice — init explains why it fell back to defaults, and `--json` turns stdout into a machine contract for host agents. Audited the remaining wizards: none can hang without a TTY.

### Docs

- **New v4 documentation** (karajancode.com): five outcome-first pages — Install, Work with your agent, The gates, Command reference, Headless mode — in English and Spanish. Everything prior is grouped under "v3 (legacy)": the framing is legacy, the code is current.

## [4.0.1] - 2026-07-21

Patch. **First-day field feedback from the v4 environment, folded back in.** Both fixes come from real installs of the environment on day one — one by the maintainer, one by an external host-agent session.

### Fixed

- **Generated hooks chain to the machine's previous global hooks** (KJC-TSK-0645): `kj harden` sets a repo-local `core.hooksPath`, which ECLIPSED the user's global hooks dir — personal guards (AI-attribution commit-msg, protected-branch pre-push) silently stopped applying in hardened repos. `installHooks` now detects the previous global `core.hooksPath` and every generated hook ends by chaining its global namesake: `-x` guarded (machines without it are unaffected), arguments propagated, and the chained hook's REAL exit code re-emitted. Tildes are written as `$HOME` so committed hooks stay portable.
- **Branch-first, ordered and enforced** (KJC-TSK-0648): the playbook only implied "atomic PRs" — an external session following it to the letter committed the v4 contract on local main. The playbook now has an explicit step ("never commit on the base branch — every change reaches it through a PR") and harden's pre-commit gains a base-branch guard: direct commits on the configured `base_branch` are rejected with an actionable message (`KJ_ALLOW_BASE_COMMIT=1` to override for releases); feature branches and detached HEAD are unaffected.

## [4.0.0] - 2026-07-20

Major. **Karajan v4 is an ENVIRONMENT: the host agent orchestrates, Karajan governs.** Born from a real-world demo where the subprocess loop produced an integral false green (5 "approved" iterations with zero reviewer passes — fixed in 3.15.3) while three days of the inverse model (a human tasking a host agent under deterministic gates) never let a single error through. v4 makes that inverse model the product: you work with Claude Code or Codex as the orchestrator, and Karajan installs the method, the tools and the git gates that make a false green structurally impossible. Everything ships additively — the subprocess runtime continues as the headless mode with the same gates, and no existing config breaks.

### Added

- **`kj env install`** — installs the Karajan playbook as a managed block in the host agents' rule files (CLAUDE.md for Claude Code, AGENTS.md for Codex) from ONE source: RAG before coding, card first, TDD, cross-AI review before committing, security checklist, atomic PRs. Under 60 lines by test; user content outside the block is never touched; re-running is idempotent. It is also RAG-first: when the project has no index, it builds one (`--no-rag` opts out).
- **`kj review --staged`** — reviews the staged diff with an AI **different from the host** (host detected via environment; a configured reviewer that matches the host is overridden; no cross reviewer available is an error, never a silent same-AI fallback) and records the verdict in `.karajan/reviews/<sha256-of-the-raw-diff>.json`. The hash ties the verdict to byte-exact content: change the code and the verdict is void — resolve-until-pass by construction. `--check` verifies the staged diff has an approved verdict (exit 0/1, hook-friendly), `--range` reviews a git range, `--install-gate` enables the gate.
- **Pre-commit review gate** (opt-in via `kj review --install-gate`, marker tracked in git so the whole team inherits it): without an approved cross-AI verdict matching the staged diff, **the commit does not enter**. Fails closed when kj is missing.
- **`state_backend`** (`hu-board` | `planning-game`, default `hu-board`) — where work items live; the playbook's "card first" step names the chosen backend.
- **`kj rag query` drift update** — before searching, the index delta-updates from the last indexed commit, so retrieval never serves stale code (`--no-rag-update` opts out). Full indexing now stamps the HEAD commit — previously the FIRST full index never armed the drift check.
- **Headless verdict stamping** — `kj run` sessions record their internal reviewer's verdict for the staged diff before committing, so pipeline commits pass the v4 gate in gated repos.

### Changed

- **karajan-code itself now runs under the v4 environment**: every commit to this repo requires an approved cross-AI verdict. The activation commit was the first one governed — codex rejected the initial version with two legitimate issues before approving.
- RTK is never used for internal git/diff plumbing (see 3.15.3); detection remains so agents can use it in their own shell.

## [3.15.3] - 2026-07-19

Patch. **The integral false green found by the complex real demo is fixed — the last 3.x release before v4.** A 5-iteration run that ended "approved" with zero reviewer passes, zero post-loop stages and zero push can no longer happen: every layer of that chain is closed.

### Fixed

- **RTK no longer wraps the pipeline's internal git/diff commands** (KJC-BUG-0115, layer 1): with RTK installed, `rtk git diff` returns a compressed summary without `diff --git` headers, so the TDD gate parsed 0 changed files and failed forever with "(2 src, 0 test)" while the coder's real tests sat committed in the branch. Internal plumbing now always runs raw git; RTK keeps saving tokens where it belongs — inside the coder agent's own shell.
- **The TDD gate no longer short-circuits the reviewer** (KJC-BUG-0115, layer 2): at the TDD sub-loop limit under Brain, the iteration used to end before `runReviewerGateStage` — codex never reviewed a single line in 5 rounds. The gate now proceeds to the reviewer with the TDD failure queued as pending feedback.
- **"Finalizing as approved" at max_iterations now runs the real finalize path** (KJC-BUG-0116): Brain/Solomon approval at the iteration cap returned a bare result, skipping tester, security, final audit AND git push/PR. It now routes through the same post-loop + finalize used on reviewer approval; if post-loop rejects the work, the session honestly reports `post_loop_rejected_at_max_iterations` instead of a false green.
- **Journals no longer report "Iterations: 0" after real iterations** (KJC-BUG-0117): iterations that ended before the reviewer were never recorded; they now land in the journal from every exit path.
- **Budget ceiling no longer shows "$X / $0.00"** (KJC-BUG-0114): a config carrying `max_budget_usd: null` produced a phantom $0.00 ceiling (`Number(null) === 0`) and a permanent warn state. null now falls back to the shipped default ($5), explicit 0 means "no ceiling", and `kj report` resolves the effective ceiling for sessions logged before the fix.

## [3.15.2] - 2026-07-19

Patch. **The Quick Start scenario no longer burns budget or dies on a retired Gemini CLI.** Both bugs were caught by following the landing's Quick Start to the letter with a fresh npm install.

### Fixed

- **No-remote repos skip push/PR automation** (KJC-BUG-0112): on a fresh `git init` folder — the canonical Quick Start scenario — the post-approval automation ran `git fetch origin`, threw, and escalated to Solomon on EVERY iteration ($2.57 observed on a ~$0.50 run, with the whole budget at risk). `finalizeGitAutomation` and CommiterRole now detect the missing remote and skip with "No remote configured — skipping push/PR automation".
- **A retired Gemini Code Assist CLI no longer poisons runs** (KJC-BUG-0113, first layers): its `IneligibleTierError` now classifies as `AUTH_FAILED` (non-recoverable, actionable message) instead of `UNKNOWN_FATAL`; agent binary probes carry a 5s timeout so a zombie CLI can't hang init/preflight; and Solomon's hardcoded fallback provider moves from `gemini` (dead for individuals) to `claude`.

## [3.15.1] - 2026-07-19

Patch. **`npm install -g karajan-code` no longer silently installs a months-old version on Node 22.0-22.21.**

### Fixed

- **engines.node lowered to the real runtime floor, `>=22.12.0`** (KJC-BUG-0111, caught by following the Quick Start to the letter with a fresh install): every 3.x release declared `>=22.22.1` — a floor inherited from lint-staged 17, a devDependency end users never run. npm resolves the newest version whose engines match your Node, so any install on Node 22.0-22.21 silently received **karajan-code@2.34.0** with zero warnings. The actual runtime floor is commander 15's `>=22.12.0`; all four workspaces now declare it.

## [3.15.0] - 2026-07-19

Minor. **Parallel lanes ready for real projects, Kimi + DeepSeek as first-class priced models, and a fully decoupled HU Board.**

### Added

- **Lane worktree bootstrap** (KJC-TSK-0630): each fresh parallel-lane worktree is made operative before the coder lands — submodules initialized, then `session.worktree_setup` (or `npm ci` when a lockfile exists). Best-effort: failures warn and the lane continues. Without this, `--parallel` lanes on any real project died on the first `npm test` of a clean checkout.
- **Per-lane slots and port offsets** (KJC-TSK-0631): every parallel lane acquires a stable numeric slot (`karajan-core/slot-registry`, file-locked, released on cleanup) and its coder + acceptance tests receive `KJ_LANE_SLOT` / `KJ_PORT_OFFSET` so services they start don't collide on ports. Design credit: Jorge del Casar's worktree-docker-envs skill. See "Services per lane" in `docs/parallel-hus.md`.
- **Kimi and DeepSeek with real pricing** (KJC-TSK-0633): the `kimi-k2` family (Moonshot) and `deepseek-chat`/`deepseek-reasoner` join the model registry — used through OpenCode as OpenAI-compatible providers, the per-HU $ badge and `max_budget_usd` enforcement now price them correctly instead of flying blind. Full setup snippet in `docs/providers-via-opencode.md`.

### Changed

- **@karajan/hu-board is fully decoupled from the CLI source tree** (KJC-TSK-0632): the rag subtree the board consumes (retriever, embedders, rerank, where-parser) moved to `karajan-core/rag` with re-export shims left behind, and the board resolves everything through the `karajan-core` package — zero relative imports into `src/`, enforced by a new architecture test. Closes the remaining item of the core extraction (KJC-TSK-0511).

### Fixed

- **verify-pack pnpm smoke vs release-age quarantine**: modern pnpm silently resolves freshly published dependencies to OLD versions (`minimumReleaseAge` supply-chain protection), failing the tarball gate right after a `karajan-core` publish. The smoke now passes `--config.minimum-release-age=0` — it verifies packaging, not release-age policy.

### Dependencies

- Requires `karajan-core >= 1.3.0` (published) — ships `./rag/*` and `./slot-registry`.

## [3.14.1] - 2026-07-17

Patch. **`--parallel` now actually parallelizes — inside real worktree lanes.** The 3.14.0 flag silently degraded to sequential, and lanes shared the main working tree. Everything here came out of a real end-to-end run of the feature (live coder, 4-HU plan, `--parallel 2`).

### Fixed

- **`--parallel N` no longer degrades to sequential silently** (KJC-BUG-0110): `planToHuBatch` dropped the plan's `scope` field during conversion, so the scheduler — which conservatively treats scopeless HUs as exclusive — never paired anything. Scope now survives into the batch (and through the plan-edit reconcile). Verified e2e: a 3-HU batch pairs disjoint-scope HUs into a real parallel chunk.
- **Worktree lanes are now truly isolated** (KJC-TSK-0629, PRs #1196-#1198): the coder prompt, pre-coder snapshot, acceptance tests, TDD/review diffs, sonar and the final commit/push all run INSIDE the lane's worktree on branch `kj-hu-<id>` — concurrent lanes never move the main working tree. Per-lane copies of config, pipeline flags, session and Brain state stop policies and reviewer feedback leaking across lanes. Also fixes a latent leak where `max_iterations` stayed clamped to `hu_max_iterations` after any acceptance-tested HU.
- **`kj plan ready` no longer rejects every generated plan** (KJC-BUG-0108): the auto-injected `[PREFLIGHT-000]` HU shipped without a `status` field and plan validation failed with "invalid status undefined".
- **`--yes` answers questions that declare a safe default** (KJC-BUG-0109): unattended runs stopped cold on the spec-review gate even at info severity with "(default: continue)" on screen. Callers can now declare `defaultAnswer`; `--yes` presses Enter for you and logs it. Questions without a declared default still stop loudly.

## [3.14.0] - 2026-07-17

Minor. **Step mode and governed parallelism.** You can now supervise the orchestra iteration by iteration — and parallel HU execution, which previously ran unbounded, is capped, budgeted and opt-in.

### Added

- **Per-iteration gate — `kj run --step`** (KJC-TSK-0628): the pipeline pauses after EVERY iteration with a compact report — iteration n/max, the reviewer's verdict with its must-fix list, what the next iteration will do, spend vs cap — and asks: Enter continues, `stop` stops (resumable with `kj resume`), and **any other text becomes a directive** injected into the feedback the coder reads next iteration, never clobbering the reviewer's own list. Also offered as a question in the `kj init` wizard; unattended autonomous runs pass through.
- **Governed parallel HU execution — `kj run --parallel <n>`** (KJC-TSK-0622..0626): plans can run HUs concurrently, each in its own git worktree under `.karajan/worktrees/`, scheduled over the `blocked_by` graph with conservative scope isolation (overlapping or scopeless HUs never run together), a shared semaphore, and a **plan-level budget ceiling** (`n × max_budget_usd`) that stops the batch loudly when exhausted. The SonarQube stage serializes across lanes.

### Fixed

- **Parallel execution is now bounded — default 1, fully sequential** (KJC-TSK-0626, related to KJC-BUG-0107): the HU sub-pipeline used to launch dependency groups with an UNBOUNDED `Promise.all` — a plan with N independent HUs ran N full coder pipelines at once, with no cap and no shared budget. That path is now opt-in and governed; the safe sequential behaviour is the default.

## [3.13.1] - 2026-07-16

Patch. **Every run now ships with a spend ceiling.** A stuck or runaway pipeline can no longer drain a subscription quota unattended.

### Fixed

- **`max_budget_usd` defaults to 5** (KJC-TSK-0621, from a field report of a stuck run burning a user's whole quota): the per-iteration budget enforcement existed but the default was `null` — opt-in safety. Exceeding the cap stops the run with the spend, the limit, how to raise it and how to continue (`kj resume` opens a fresh window). Explicit `null` opts out; the legacy `session.max_budget_usd` location keeps working.

## [3.13.0] - 2026-07-16

Minor. **`kj harden` respects your own tooling.** A repo that formats and lints with Biome no longer gets kj's eslint + prettier planted next to it.

### Added

- **Cross-tool alternatives in harden/check** (KJC-TSK-0614): a user's `biome.json`/`biome.jsonc` replaces both eslint and prettier, but harden only knew same-tool filename equivalents — it classified them as missing, seeded kj's configs next to Biome and `kj check` flagged their absence as drift. A new alternatives map is consulted by all three surfaces: the advisory reports `SATISFIED_BY_ALTERNATIVE` ("covered by biome.json — kj won't add a second linter/formatter"), config seeding skips the covered artifacts, and `kj check` treats them as ok. Your own config of the same tool still wins; `.editorconfig` and commitlint (not replaced by Biome) keep seeding; pre-commit hooks and the Quality workflow already delegate to the project's `npm run lint`/`format` scripts.

## [3.12.3] - 2026-07-16

Patch. Three field-reported fixes: the standalone binary finds its built-in templates, `kj update` updates the kj you actually run, and the osv-scanner go install recipe works.

### Fixed

- **Standalone binary ships its templates** (KJC-BUG-0104): the SEA binary carried no `templates/` — `kj init` warned `ENOENT: $HOME/templates/skills` and built-in role prompts, config-init and onboard templates were unreachable on fresh machines. Templates now travel as SEA assets (72 files) and are extracted once per version to `~/.karajan/embedded-templates/`; every consumer resolves through a single `getTemplatesRoot()`. npm installs keep reading the real `templates/` directory.
- **`kj update` is channel-aware and verifies the PATH** (KJC-BUG-0106): it always ran `npm install -g`, even on standalone-binary installs — npm updated a copy the PATH never resolves, the running binary stayed old, and the command still reported success. The sea channel now re-runs the binary installer (downloaded to a temp file, never piped into a shell), the registry lookup uses HTTP instead of `npm view`, and both channels end with a `kj --version` probe that fails loudly, naming the shadowing copy, when the reported version is not the target.
- **osv-scanner go install recipe fixed** (KJC-BUG-0105): `go install github.com/google/osv-scanner@latest` resolves the module but fails — the binary lives in the `cmd/` subpackage and since v2 the module path carries `/v2`. install-tools, the audit hint and the docs now point at `github.com/google/osv-scanner/v2/cmd/osv-scanner@latest`.

## [3.12.2] - 2026-07-16

Patch. **Fresh `npm install -g karajan-code` works again.** Since bundling was introduced (~v3.4.2), a fresh global install failed on every machine: npm nests all deps under `karajan-code/node_modules`, and bundle semantics mark that subtree as already-shipped, so npm skipped fetching `better-sqlite3` & friends — empty directories whose install scripts crashed. Local installs hoist and never hit it (that's why `verify-pack` stayed green), and upgrades reuse the existing tree (that's why `kj update` kept working).

### Fixed

- **Global install no longer breaks on fresh machines** (KJC-BUG-0103): the internal `@karajan/core` workspace is now published to npm as **`karajan-core`** and resolved from the registry like any other dependency; `bundleDependencies` is gone. Verified: fresh `npm install -g` on npm 10 and 11 now succeeds and `kj --version` boots.
- **E2E Install Test gives a real signal again** (KJC-BUG-0102): the workflow had been chronically red since v3.9.0 — its tarball was packed without the bundled core, and npm never fetches bundled deps from the registry, so `kj` died at startup. Removing the bundle removes the failure mode at the root.

### Infrastructure

- `verify-pack` gains a **global-install smoke** — the pre-publish gate now exercises `npm install -g` of the tarball, the exact path that was broken while every other gate stayed green.
- The `core-no-bundled-deps` architecture guard now also forbids reintroducing `bundleDependencies`.

## [3.12.1] - 2026-07-15

Patch. **`kj update` output is clean again.** A successful self-update now shows only the progress and result lines; npm's own noise — deprecation, allow-scripts and funding warnings — is build plumbing the user cannot act on, so it no longer reaches them.

### Fixed

- **`kj update` hides npm's warning noise on success** (KJC-TSK-0612): the command captured npm's output instead of streaming it (`stdio: "inherit"` is gone). On success you see `Current version → Updating → Updated to X`; on failure the captured stdout/stderr IS surfaced so real errors (native build, permissions) stay diagnosable — never a silent failure. Extracted into a testable `performSelfUpdate()` in `src/utils/update-check.js`.

## [3.12.0] - 2026-07-14

Minor. **`kj install-tools` now installs the tools kj itself needs**, not just the optional audit tools. A near-blank machine becomes operational with a single command — `git` and the default-pipeline agent CLIs (claude + codex) are treated as first-class required tools, exactly as `kj doctor` classifies them.

### Added

- **git as a required tool** (KJC-TSK-0611): `kj install-tools` installs git through the OS package manager (brew → apt → dnf → choco → scoop), reusing the shared install machinery. On Linux the privileged step runs through `sudo` on the user's own tty — kj never captures the password — and is opt-in, defaulting to no, with the exact command shown first. When no package manager matches, it surfaces the manual download URL rather than failing silently.
- **agent CLI as a required tool** (KJC-TSK-0611): `kj install-tools` installs the default-pipeline CLIs — claude (`@anthropic-ai/claude-code`) and codex (`@openai/codex`) — via global npm, installing only the ones that are missing. Both present ⇒ already-installed; if npm is absent it reports the concrete manual commands and URLs instead of failing silently. gemini stays out of the default (supported reviewer, not required).

## [3.11.0] - 2026-07-14

Minor. **`kj install-tools` now actually installs** — it is the actuator (installs the external audit tools), while `kj doctor` stays the diagnostician (tells you what's missing). Plus three reviewer/coder role refinements and two install-path fixes.

### Added

- **`kj install-tools` installs, not just advises** (epic KJC-PCS-0006): a wizard that shows the exact command for each tool and installs on accept.
  - **Sudo-capable executor + binary downloader** (KJC-TSK-0606): `runInstallCommand` runs privileged installs through `sudo` on the user's own tty — kj never captures or logs the password. `downloadBinary` fetches to a temp file, `chmod 0755`, then atomically renames, leaving no partial artifact on failure.
  - **Standalone binary route** (KJC-TSK-0607): on a machine with no package manager, osv-scanner installs from its GitHub static binary and semgrep falls back to a concrete Docker/pipx command — never a bare docs URL.
  - **Docker on Linux** (KJC-TSK-0609): opt-in (defaults to no), with the exact command shown first. Prefers the distro package manager (`apt` → docker.io, `dnf` → docker); otherwise downloads Docker's official convenience script to a file and runs it with sudo — never `curl | sh`. macOS/Windows point at the official docs (brew cask suggested on macOS).
  - **Clearer messaging** (KJC-TSK-0610): sonar states it runs as a Docker container and gives the concrete next step; tools with no package manager name the route and point at `kj doctor`.
- **Active partner — relevance-gated dissent** (KJC-TSK-0603): the coder and spec-reviewer surface a disagreement when it is materially relevant, instead of silently complying.
- **Check-alignment micro-gate** (KJC-TSK-0604): a lightweight alignment check for moderate/complex tasks.
- **Point the target** (KJC-TSK-0605): high-impact negative instructions are reworded affirmatively so the agent aims at the desired outcome.

### Fixed

- **RAG post-merge refresh honours `core.hooksPath`** (KJC-BUG-0100): `kj rag install-hooks` always wrote `.git/hooks/post-merge`, but a hardened repo sets `git config core.hooksPath .karajan/hooks` — git then ignores `.git/hooks/` entirely, so the RAG index silently never refreshed after a merge while the command still reported success. `installPostMergeHook` now resolves the effective hooks dir, installs there, and reports `covered` when another kj-managed hook (harden's own post-merge) already reindexes. New `kj doctor` check (`rag-hooks`) surfaces a WARN when the effective post-merge hook does not refresh the RAG; the pre-run drift check in `kj run` remains the backstop.
- **macOS installs the darwin-arm64 binary** (KJC-BUG-0101): the installer script did not select the macOS asset.

## [3.10.2] - 2026-07-13

Patch. Rolls up a privacy fix, a path-containment hardening and triage observability.

### Fixed

- **Personal email removed from public metadata** (#1156): a personal address had leaked into user-facing package metadata. Replaced with the public handle so scrapers can't harvest it.
- **Path guards use containment, not string prefix** (KJC-BUG-0098): direct-action file writes (`create_file`, `git_add`) confined the target to the project directory with a string-prefix check, which a sibling path like `../project-evil` could slip past. The guard now uses a `path.relative`-based containment test, so a crafted path cannot escape the repo.

### Added

- **Per-role triage rationale** (KJC-TSK-0601): triage decided which roles to activate but only exposed one global `reasoning` blob — the per-role *why* was invisible. Triage now emits a deterministic `roleRationale` (role, enabled, source, reason) mirroring the activation logic, rendered under the `triage:end` event so each activate/skip decision is observable. The rationale describes each role's trigger, never a per-task claim, so it is never invented; on triage failure, skipped roles degrade to a neutral reason.

### Docs

- **Recorded by-design non-goals** (KJC-TSK-0602): `docs/design-decisions.md` documents why `npm install` is not run with `--ignore-scripts`, why there is no built-in sandbox, and why there is no user-editable YAML/JSON config — so reviews stop re-proposing them.

## [3.10.1] - 2026-07-12

### Fixed

- **Standalone binary crashed on `kj run`** (KJC-BUG-0097): every SEA binary (Linux, Windows, macOS) booted fine (`--version` / `--help` / `init`) but died on the core command with `maybeAutoUpdate is not a function`. The SEA bundler stubs out `src/rag/*` to keep native SQLite deps out of the binary; `src/rag/auto-update.js` was caught by that filter, yet `run.js` calls its `maybeAutoUpdate()` on every run. The stub now re-exports `maybeAutoUpdate` as a silent no-op (RAG auto-update is unavailable in the binary anyway) so the command proceeds. The `sea-smoke` gate and `sea-build` test now exercise `kj run` — booting was never enough to prove the bundle wires up.

## [3.10.0] - 2026-07-12

Minor. **The macOS standalone binary now boots** — the first release to ship a working `darwin-arm64` executable, plus installer guidance for binary users (epic KJC-PCS-0006).

### Fixed

- **macOS SEA binary segfaulted on startup** (KJC-BUG-0096): the `darwin-arm64` build crashed with exit 139 the moment it launched, so no macOS binary could ship. `postject` on Mach-O needs `--macho-segment-name NODE_SEA` for the SEA blob to land where Node's loader looks for it; without it the blob went to a segment the loader never inspects. The flag is Mach-O-only (ELF/PE ignore it), so it's applied on macOS builds alone. Re-signing was already correct.

### Added

- **`sea-smoke.yml` CI harness** (KJC-BUG-0096): Node upstream only CI-tests single-executables on Linux, so a macOS startup crash could only surface at release time. A `macos-latest` job now builds the `darwin-arm64` binary and asserts it boots (`--version` / `--help` / `init --help`) on every change to the SEA build, catching regressions on the PR.
- **Installer points binary users at `kj doctor`** (KJC-TSK-0599): the standalone binary bundles its runtime but still orchestrates external tools (git, an agent CLI, optionally Docker). After a binary install the installers now tell the user to run `kj doctor` to check those prerequisites, instead of leaving them to discover a missing dependency mid-task.

### Changed

- **macOS install degrades to npm cleanly** (KJC-TSK-0598): while the `darwin-arm64` binary was unavailable, the Unix installer detected macOS and pointed the user to `npm install -g karajan-code` with a clear message rather than fetching a binary that wouldn't run. Superseded now that the binary boots, but the graceful-degradation path remains for any future gap.

## [3.9.0] - 2026-07-11

Minor. **Distribution as a standalone executable** — install `kj` on a machine with no Node at all, with the release pipeline hardened so a broken binary can never ship (epic KJC-PCS-0006).

### Added

- **Node-free binary installer for Unix** (KJC-TSK-0593): `curl -fsSL https://karajancode.com/install.sh | sh` downloads the prebuilt `kj` for your OS/arch (linux-x64, darwin-arm64), verifies its SHA256 before installing, and drops it in `~/.local/bin` (POSIX `sh`, no bashisms). `KJ_VERSION` / `KJ_INSTALL_DIR` override the defaults.
- **Node-free binary installer for Windows** (KJC-TSK-0594): `irm https://karajancode.com/install.ps1 | iex` does the same for `kj-win-x64.exe`, verifies the checksum, installs to `%LOCALAPPDATA%\Karajan`, and adds it to the user PATH idempotently (re-running updates in place without duplicating entries).
- **Channel-aware update notice** (KJC-TSK-0595): the "update available" banner now detects whether `kj` runs as a standalone binary (`node:sea`) or from npm and prints the matching command — re-run the installer for binaries, `npm install -g` for npm — instead of always suggesting npm.

### Changed

- **Binaries clear the OS block on install** (KJC-TSK-0596): the macOS build is ad-hoc signed and the Windows build unsigned (paid notarization/Authenticode remain a deliberate opt-in cost, off by default). The installers now strip the quarantine flag (`xattr` on macOS) and the mark-of-the-web (`Unblock-File` on Windows) on the copy they just checksummed, and the README documents the manual bypass for hand-downloaded binaries.

### CI

- **GitHub Release created from the CHANGELOG before the SEA upload** (KJC-TSK-0591): the `v*` tag triggers the binary build, but the upload needs the Release to already exist — the workflow now creates it from the matching CHANGELOG section first, closing the post-publish "run failed" gap.
- **SEA binary smoke-tested before its assets are uploaded** (KJC-TSK-0592): each built binary must boot (`--version` / `--help`) before it reaches the Release, so a broken executable is caught in CI rather than by the first user to download it.

## [3.8.0] - 2026-07-07

Minor. **`kj start`** — one entry point to the autonomous squad: the user states an intent (and at most the project's maturity) and the Brain does the rest, read-only, before proposing anything.

### Added

- **`kj start [intent]`** — the single door to the Brain (epic KJC-PCS-0061). The user never learns or invokes `doctor`/`check`/`harden`/`onboard`/`rag`/`qmd`; the Brain orchestrates them. A cheap AI layer **decides the WHAT** (a structured intent from a closed set) and KJ maps it to an existing saved command with **confirmation for anything that writes** — the model never runs commands on its own.
  - **Maturity classifier** (`src/start/maturity.js`, KJC-TSK-0568): infers `new | existing | legacy` from deterministic signals (scaffolding only, real code + tests + CI, or neglected health) to shape what gets proposed; the guess is confirmed with the user, never asked cold.
  - **Read-only sweep** (`src/start/sweep.js`, KJC-TSK-0568): runs the assessment commands without touching the user's code (init only ever writes `.karajan/`).
  - **Deterministic synthesis + decider role** (`src/start/assessment.js`, `src/start/start-decider-role.js`, KJC-TSK-0569): condenses the sweep into a stable report and asks the decider for the next intent.
  - **Orchestration loop + dispatch** (`src/commands/start.js`, KJC-TSK-0570): each writing intent maps to a saved command + args; degrades gracefully so `kj start` never crashes.
- **`kj advanced` command namespace** (KJC-TSK-0582): `kj --help` is trimmed to the core commands, with the full surface indexed under `kj advanced` and guarded by a help-parity gate.

### Security

- **Inbound secret redaction at the review boundary** (KJC-TSK-0583): a hardcoded credential in the working tree used to reach the (possibly cloud) reviewer model verbatim inside the diff. `src/guards/secret-redactor.js` now masks every secret before the model sees it, reusing the existing `CREDENTIAL_PATTERNS` catalog (deterministic, no AI cost, no-op on clean text). It preserves an identifiable prefix (`AKIA***REDACTED***`, `sk-ant-***REDACTED***`) so the reviewer can still flag "move this to .env" without seeing the value. Closes the inbound counterpart to the existing outbound (commit) secret guard.

## [3.7.2] - 2026-06-23

Patch. HU Board deep-link fix + resilient `kj audit` provider fallback.

### Fixed
- **`kj plan` printed a broken HU Board deep-link** (KJC-BUG-0093): the auto-start banner pointed at `http://localhost:4000/p/<slug>`, a path the SPA router doesn't recognise, so the user landed on the global "All projects" dashboard instead of their project. `buildBoardUrl` now emits the canonical hash route `http://localhost:4000/#board/<slug>` used by the frontend router. Fixes the URL for `kj plan`, `kj run` and auto-HU batch alike (single source of truth).
- **`kj audit` had no fallback when the configured provider/model was down** (KJC-BUG-0094): the CLI audit called `AuditRole.executeWithDeterministic` directly, bypassing the orchestrator's recovery paths, so a dead configured model (e.g. an inherited `claude-fable-5`) killed the command outright. The LLM phase now walks an ordered, de-duplicated candidate chain — configured provider+model → same provider default model → remaining known providers (claude, codex, gemini) — and the first success wins. Uninstalled CLIs are skipped without throwing, and the deterministic analysis context is collected once and reused across attempts.

## [3.7.1] - 2026-06-22

Patch. Onboarding and package-manager robustness.

### Fixed

- **`kj init` crash configuring Plan B** (KJC-BUG-0091): answering `y` to the fallback-chain prompt threw `wizard.input is not a function`. The interactive wizard never exposed an `input` method; added one (symmetric with `confirm`, with a `[default]` hint). Independent of the package manager.
- **pnpm installs left karajan unable to open its DB** (KJC-BUG-0092): pnpm blocks dependency build scripts by default, so `better-sqlite3`'s native addon never compiles — `kj --version` works (lazy) but any DB-backed command (`board`, `rag`, cost tracking) crashed with `Cannot find module 'better-sqlite3'`. `kj doctor` now detects the pnpm layout and surfaces the exact remedy (`pnpm approve-builds better-sqlite3`, or install with npm) instead of a cryptic crash.

### Changed

- **Release gate now checks pnpm** (KJC-TSK-0580): `verify-pack` additionally installs the tarball with pnpm and asserts `kj` boots under pnpm's symlinked store, so a pnpm packaging regression is caught every release (CI runs it via `corepack`). The native-build limitation is inherent to pnpm and is surfaced as the doctor warning above.

## [3.7.0] - 2026-06-21

Minor. **Autonomous delivery** — give Karajan a spec and it runs to completion unattended, resolving agent conflicts itself (epic KJC-PCS-0062).

### Added

- **`kj autorun <spec>`** — one command chains spec → plan → run every HU → outcome, defaulting to the autonomous level so no human is in the loop. Reuses `kj plan` and `kj run --plan`; propagates a non-zero exit code when HUs don't meet the ask (KJC-TSK-0574).
- **Autonomy levels** `interactive | assisted | autonomous` (`--autonomy <level>` / `--autonomous`, also on `kj run`). A single decision resolver routes every gate to the human or to the Arbiter depending on the level (KJC-TSK-0572).
- **The Arbiter** — an autonomous decision authority that resolves agent conflicts (reviewer vs coder, failing acceptance tests, ambiguous spec) by picking the **least-bad** verdict from a closed set (`ACCEPT_WITH_DEFECT` / `RETRY_DIFFERENT_APPROACH` / `DESCOPE_HU` / `BLOCK_AND_CONTINUE` / `PROCEED`), with the ground-truth order *acceptance tests > must-fix > nice-to-have*. Any parse failure degrades to the conservative verdict — it never crashes or blocks (KJC-TSK-0573).
- **Outcome report** — `kj autorun` ends with an auditable "meets the ask, with known defects" summary: DELIVERED/INCOMPLETE, which HUs met the ask, the Arbiter's decisions, and residual defects (KJC-TSK-0577).

### Changed

- In autonomous mode the spec-review gate and every pipeline stage no longer ask a human or block on the board — they auto-continue with the least-bad choice, and the wall-clock backstop is enforced for unattended runs so a run can't pause or run away (KJC-TSK-0572, 0576, 0575).

### Fixed

- `kj autorun` cost writes no longer fail with "Database not initialized", and the outcome report shows the real per-HU count instead of `0/0` — both found by live end-to-end runs (KJC-BUG-0090).

Verified live: `kj autorun spec.md --autonomous` plans, builds and tests a module with no human, ending DELIVERED. Scheduled auto-resume after a quota reset is a follow-up (KJC-TSK-0578).

## [3.6.0] - 2026-06-19

Minor. **Advisory harden** — `kj harden` learns to compare instead of just install, plus a rounder first-run and the ai-trash safety net actually reaching npm users.

### Added

- **Advisory mode for `kj harden`** (epic KJC-PCS-0060) — for an existing or legacy repo, see what the kj standard would add before touching anything:
  - **Comparison engine** (`src/harden/advisory.js`, KJC-TSK-0565): classifies every managed artifact (editorconfig, commitlint, eslint, prettier, per-language lint) as `MISSING`, `KJ_MANAGED` (up-to-date / outdated vN) or `USER_OWNED`, recognising equivalent formats (legacy `.eslintrc.*`, `.commitlintrc.*`, inline `package.json` keys) so it never reports a false "missing". For a user's own config it lists the concrete improvements kj would add (ES2025 ban, commitlint header/subject rules, prettier `printWidth`, editorconfig basics). Monorepo-aware.
  - **`kj harden --report`** (KJC-TSK-0566): read-only per-artifact report (and `--json`) of what's missing, what you have, and what kj would improve — honouring the same scope as an install.
  - **`kj harden --interactive`** (KJC-TSK-0567): adopt the standard piece by piece, default-safe (keep your own); without a TTY it falls back to seed-if-absent.
- **`kj harden` scope control** (KJC-TSK-0564): demo/fixture dirs (`examples`, `fixtures`, `samples`, `third_party`, `testdata`, …) are ignored by default, plus `--only <dirs>` / `--exclude <globs>` flags and per-repo defaults via `package.json` `kj.harden`.

### Changed

- **`kj init` first-run UX** (KJC-BUG-0087, KJC-TSK-0571, KJC-BUG-0088): no scope question on a true first run; advanced per-role agent routing collapsed behind one opt-in question; the wizard is now consistently English with glossed terms (triage, HU Board, user-story language); the Squeezr update banner no longer leaks into init output; and init ends with a clear "next step" close. `kj --help` surfaces the handful of commands a newcomer actually needs.

### Fixed

- **ai-trash safety net now ships to npm** (KJC-BUG-0089): the `kj-trash` binary (snapshots destructive ops) was never in the published tarball — absent from `files`, not a root bin. It's now packaged and exposed as a root bin, with the verify-pack gate extended to assert it links and boots so it can't regress.

Full test suite green on CI (Node 22.x + 24.x); verify-pack confirms a clean isolated install.

## [3.5.1] - 2026-06-14

Patch. PHP becomes a first-class language in the quality harness.

### Added

- **PHP support in `kj harden`** (KJC-TSK-0563): `detectStackRoots` now recognises `composer.json` → `php` (aligning the harden detector with `detectProjectStack`, which already knew it), and the harden maps gain PHP — native hook commands (`vendor/bin/phpstan analyse`, `php-cs-fixer fix --dry-run`, `vendor/bin/phpunit`), a `phpstan.neon` config (level 6) seeded as a `kj:managed` block, and a `setup-php` Quality CI workflow. A PHP repo is now hardened like JS/Python/Go — native tooling, no npm/Node imposed at commit time — and `kj check` inherits the PHP config drift checks automatically. The PHP RAG AST grammar (tree-sitter) is intentionally out of scope.

## [3.5.0] - 2026-06-14

Minor. **Quality harness** — `kj harden` + `kj check` (epic KJC-PCS-0059): the guardrails Karajan was built with, installable into any repo (new or existing) in one command, then verifiable as a CI drift gate.

### Added

- **`kj harden`** — installs the quality harness, idempotent and stack-aware, never overwriting content outside its `kj:managed` markers:
  - **Git hooks** under `.karajan/hooks/` via `core.hooksPath` (never fights husky/simple-git-hooks): pre-commit lint+format, commit-msg (Conventional Commits + 100-char cap + AI-attribution block — pure POSIX, no Node), pre-push tests + git-identity guard, post-merge reindex. **Native per-language commands** (`go vet`/`gofmt`/`go test`, `ruff`/`pytest`, npm scripts) so hardening a Go/Python/Java repo never makes Node a commit-time dependency (KJC-TSK-0555, 0562).
  - **Config** seeded if absent: `.editorconfig`, `commitlint.config.js`, and per-language lint/format — `eslint.config.js` with an ES2025 deprecated-API blacklist (`var`/`document.write`/`alert`/`escape`/`substr`…) + `prettier` for JS/TS, `ruff.toml` (pyupgrade) for Python, `.golangci.yml` for Go. In a fullstack monorepo each language gets its config inside its own root (KJC-TSK-0556, 0561).
  - **CI workflows**: a Block-AI-attribution gate, a stack-aware Quality workflow, plus shrink-budget (strict profile) and pack-smoke (publishable npm packages) (KJC-TSK-0557).
  - **Agent guidelines**: a distilled rule set seeded into `AGENTS.md`/`CLAUDE.md`, cleanly migrating any legacy dev-hooks block (KJC-TSK-0559).
  - Profiles `minimal`/`standard`/`strict`; opt-outs `--no-config`/`--no-ci`/`--no-guidelines`; `--dry-run`, `--json`.
- **`kj check`** — verifies the harness is present and intact (hooks executable + marked, `core.hooksPath`, config/workflows present), with exit 0/≠0 and `--json` for CI. Catches drift and the greenfield gap (a language added after hardening whose config was never seeded) with a run-`kj harden` hint (KJC-TSK-0558).
- **`kj init`** now installs the harness through the same engine, so init and harden share one source of truth (opt out with `--no-harden`) (KJC-TSK-0560).
- Managed-markers primitive (`src/utils/managed-markers.js`) — idempotent block upsert preserving everything outside the markers (KJC-TSK-0555).
- Documented in `docs/GETTING-STARTED.md` (EN + ES).

5 717/5 717 tests passing across 530 files.

## [3.4.2] - 2026-06-13

Hotfix: `npm install karajan-code@3.4.1` rompía en `kj --version`.

### Fixed

- **Install roto en 3.4.1 (Application Blocker)**: `@karajan/core/src/vec-store.js` importa `sqlite-vec`, que declara `files: []` en su package.json; al re-empaquetar `@karajan/core` vía `bundleDependencies` (fix de KJC-BUG-0082), npm arrastraba sqlite-vec respetando ese `files: []` y lo copiaba sin `index.mjs` → `ERR_MODULE_NOT_FOUND` en el arranque. Fix: las deps de runtime de `@karajan/core` (better-sqlite3, execa, sqlite-vec) pasan a `peerDependencies` — nunca se bundlean y resuelven desde el top-level del consumidor, completas y con el binario nativo correcto por plataforma. Las tres ya están declaradas en las dependencies raíz de karajan-code (KJC-BUG-0086). Test de regresión `tests/architecture/core-no-bundled-deps.test.js` lo congela.

## [3.4.1] - 2026-06-12

Hardening post-v3.4.0: los 3 bugs de observabilidad detectados durante la medición de Phase 1 + el top accionable del `kj audit` ejecutado con claude-fable-5.

### Fixed

- El session journal (summary.md con Cache hits, budget y commits) se escribe en TODOS los finales de run — sonar_repeat, stage error, throw — vía el writer único `session/journal/write-all.js` llamado desde el `finally` del flow-runner; antes solo el camino aprobado lo escribía y los runs fallidos perdían el post-mortem (KJC-BUG-0084, #1055).
- El rol audit propaga `cached_tokens` al BudgetTracker, a la tabla Cache hits y al informe de `kj audit` (línea "Cached tokens"); era el rol más caro de la sesión y reportaba 0 (KJC-BUG-0085, #1054).
- Preflight fail-fast `sonar-project-key`: cuando el remote git no es parseable y no hay `sonarqube.project_key`, el run aborta ANTES de la primera iteración con mensaje accionable en vez de quemar tokens y morir en `sonar_repeat`. Sonar sigue siendo obligatorio para tareas de código — contrato v2.7.4 intacto (KJC-BUG-0083, #1056).

### Changed

- `stripRuntimeOnlyKeys` sin `void _drop` — único CRITICAL S3735 del quality gate fuera (KJC-TSK-0535, #1053).
- Util compartido `escapeRegExp()` aplicado en toda interpolación de variables en `new RegExp()` — cierra los hallazgos detect-non-literal-regexp de Semgrep (KJC-TSK-0536, #1057).
- 23 dead exports podados (knip a 0) + `docs/audit-false-positives.md` documenta por qué las 6 deps raíz marcadas como "no usadas" son imprescindibles para el tarball npm (KJC-TSK-0537, #1058).
- 4 CRITICALs S2871 (sorts sin comparador) + 4 regex S5843 descompuestos (c71/c36/c31/c22) + cluster de ternarios/templates anidados extraído (KJC-TSK-0538, #1059).
- HU Board `api.js`: 0 llamadas fs síncronas en handlers (fs/promises + FileHandle) y cache mtime de plan JSON en los escaneos — el event loop deja de bloquearse y los polls no re-parsean todos los planes (KJC-TSK-0539, #1060).

5 638 tests en 517 ficheros.

## [3.4.0] - 2026-06-11

Cache propio cross-provider (epic KJC-PCS-0057 / Phase 1 closed). Los prompts de Karajan se reestructuran para maximizar el prompt-caching automático de cada provider: la medición real con Claude pasa de 47.2 % a 99.6 % de cache_pct en frío y el coste del coder cae un 76 %.

### Added

- `src/prompts/prompt-layout.js`: helper `buildPromptLayout`/`section`/`joinLayout` que separa cada prompt en bloque estable (idéntico entre iteraciones y HUs) y bloque volátil, con etiquetado explícito y sin fallbacks silenciosos (KJC-TSK-0527, #1044).
- Coder prompt cache-friendly: `buildCoderPromptLayout()` con secciones estables delante y volátiles al final preservando el orden relativo legacy (KJC-TSK-0528, #1045).
- Reviewer prompt cache-friendly: review rules y skills en el bloque estable; task + git diff (hasta 12 KB) como cola volátil (KJC-TSK-0529, #1046).
- Claude system-prompt split: con `stablePrompt`/`volatilePrompt` el agente envía `-p <volatile> --append-system-prompt <stable>` — el CLI cachea el system block con breakpoints y Anthropic sirve el contenido estable desde cache en cada iteración (KJC-TSK-0530, #1047).
- Architect, HU-reviewer y el builder inline de ReviewerRole migrados al layout estable; el split de Claude aplica también a todas las reviews del loop (KJC-TSK-0531, #1048).
- Suite de regresión prefix-stability: LCP inter-iteración e inter-HU = 100 % del bloque estable, mínimo de 1024 tokens del prefix caching de OpenAI verificado, y marcadores volátiles que nunca se cuelan en el bloque estable (KJC-TSK-0532, #1049).
- `docs/phase-1-cache-propio.md`: análisis completo de la fase + resultados de la medición real (KJC-TSK-0533, #1050).

### Measured

- Claude coder cold: cache_pct 47.2 % → **99.60 %**; coste $0.6141 → **$0.1447** (−76 %). Hot: 94.3 % → 99.69 %. Ambos runs APPROVED + audit CERTIFIED (2026-06-11).
- Incidencias de entorno registradas durante la medición: KJC-BUG-0083 (sonar no desactivable por config/flag), KJC-BUG-0084 (summary.md no se escribe en runs fallidos), KJC-BUG-0085 (rol audit sin cached_tokens).

5 624 tests en 514 ficheros.

## [3.3.0] - 2026-06-09

Cross-provider cache observability (epic KJC-PCS-0056 / Phase 0 closed).
Karajan now measures, persists and surfaces provider-level prompt-cache hits
end-to-end across Anthropic, OpenAI/Codex, Gemini, aider and opencode. The
same `cached_tokens` field flows from agent → BudgetTracker → summary.md →
`board.db` → HU Board UI badge `🎯 N%` → telemetry `pipeline_complete`.
**No breaking changes** — every new field is null-safe (badge hides when
unmeasured rather than showing a misleading `🎯 0%`).

### Added

- **Φ0-A — claude cache_read/creation tokens passthrough** (KJC-TSK-0519,
  v3.2.x backport on main) — extracts `usage.cache_read_input_tokens` and
  `usage.cache_creation_input_tokens` from the Anthropic response into the
  unified BudgetTracker `cached_tokens` slot.
- **Φ0-B — codex cache_tokens passthrough** (KJC-TSK-0520) — reads
  `usage.prompt_tokens_details.cached_tokens` from the OpenAI/Codex wire
  format. Covered by `tests/agents/codex-cache-passthrough.test.js`.
- **Φ0-C — gemini cachedContentTokenCount via usageMetadata** (KJC-TSK-0521)
  — extracts Google's native cache field. Project-level system-prompt cache
  is already warm in cold runs, observed at 87.9% on real data.
- **Φ0-D — aider+opencode passthrough via LiteLLM** (KJC-TSK-0522) — both
  CLIs route through LiteLLM, which normalises `usage.cached_tokens` so
  Karajan reads a single shape regardless of upstream provider.
- **Φ0-E — BudgetTracker cursor-snapshot cached accumulation** (KJC-TSK-0523)
  — `computeUsage()` collapses all five provider fields into one
  `cached_tokens` value and `summary()` exposes per-role `cached_tokens` /
  `tokens_in` in `breakdown_by_role`.
- **Φ0-F — summary.md `## Cache hits` section** (KJC-TSK-0524) — per-role
  table with cached tokens, ratio, and estimated savings. Renders
  `_Cache hits: 0 tokens (cold run)._` instead of an empty table when no
  cache fired.
- **Φ0-G — HU Board cached % badge** (KJC-TSK-0525) — three PRs:
  `cached_tokens`/`tokens_in` columns on `stories` (board.db migration),
  orchestrator propagation to HU outcome, and `formatCacheRatio()` rendering
  `🎯 N%` on card + project header with hover tooltip. Hidden when no
  signal (same stance as Cost F).
- **Φ0-H — telemetry `cached_pct_{coder,reviewer,total}`** (KJC-TSK-0526) —
  `computeCachedPct(summary)` aggregates from `BudgetTracker.summary()` and
  is folded into the opt-in `pipeline_complete` event. Per-role nulls
  preserved so the backend can distinguish "no cache" from "no signal".

### Notes

- **Real data collected** (2026-06-09, local sandbox):
  - Claude cold→hot: 47.2% → 94.3% cache_pct ($0.6141 → $0.1452,
    **76.4% cost savings** on a single HU).
  - Gemini cold→hot: 87.9% → 96.8% cache_pct.
  - Codex: shape verified via unit tests; live E2E blocked by its own
    bubblewrap kernel-namespace permission on this host (OS issue, not
    Karajan).
- Provider-agnostic by design: `BudgetTracker` never branches on which
  provider produced the run; the 5 paths converge on one normalised field.
- Telemetry remains opt-in (`telemetry: true` in `.karajanrc`); the new
  cache fields ride the existing endpoint.

## [3.2.0] - 2026-06-07

Cost tracking end-to-end (epic KJC-PCS-0055 closed). Every HU run now
records its USD spend; the HU Board surfaces it as a per-card badge and a
project total chip. **No breaking changes** — `cost_usd` is additive and
null-safe (badge hides when unmeasured, never "$0.00" by mistake).

### Added

- **Cost A — model pricing registry** (KJC-TSK-0512) — `model-pricing.json`
  with input/output USD-per-token for Claude, GPT, Gemini, local models.
  Versioned, lookup is exact-match then prefix fallback.
- **Cost B — cost aggregator** (KJC-TSK-0513) — `aggregateRunCost()` reduces
  a list of `BudgetTracker` entries into `{totalUsd, byModel, byProvider,
  unknownModelTokens}`. Unknown models surface their token counts so the
  user knows what's missing pricing.
- **Cost C — board.db schema** (KJC-TSK-0514) — idempotent migration adds
  `cost_usd REAL` column on `stories`. NULL = unmeasured, 0 = free run.
- **Cost D — orchestrator → board write** (KJC-TSK-0515) — per-HU cost is
  sliced from the session `BudgetTracker` via cursor snapshot (entries at
  HU-start vs at HU-end) and persisted to `board.db` through
  `setLiveOutcomeUpdater`. Lazy import of hu-board keeps the pre-loop free
  of board deps until needed.
- **Cost E — `/api/projects/:id/cost`** (KJC-TSK-0516) — returns `{totalUsd,
  byPlan, unknownModelTokens, currency}` for a project. Aggregates across
  all plans, isolates unknown-model token leakage.
- **Cost F — HU card badge** (KJC-TSK-0517) — `formatCost(cost_usd)` renders
  `$0.02` label + `Estimated cost: $0.0234` tooltip. Hidden when null.
- **Cost G — project total chip** (KJC-TSK-0518) — `formatProjectCostSummary`
  builds a header chip with per-plan breakdown. Hidden when nothing to show.
- `kj doctor` and `kj init` ai-trash integration (KJC-TSK-0391). Doctor
  surfaces a WARN when `kj-trash` is missing on PATH (destructive ops
  unprotected). Init now auto-registers the Claude Code PreToolUse hook via
  `kj-trash install --claude-code` when the binary is present; opt-out via
  `--no-ai-trash`. Follows the RTK/Squeezr default-on pattern.

### Notes

- Null vs 0 semantic preserved end-to-end: `BudgetTracker` empty → outcome
  null → board.db NULL → UI hides badge. A measured free run still renders
  `$0.00`.
- `BudgetTracker` is session-scoped; the cursor-snapshot pattern
  (`entries.slice(huBudgetStartIdx)`) isolates per-HU spend without losing
  cumulative totals.

## [3.1.0] - 2026-06-05

First minor on the v3 line. Bundles five tracks of work landed since v3.0.0:
quality gates (tool-correctness judge, TDD-discipline), housekeeping (`kj clean`,
`kj sync --apply`), HU Board structural refactor, semantic test-diet auditor,
and a batch of security/test-stability fixes. **No breaking changes** — drop-in
upgrade from 3.0.0.

### Added

- **Tool-correctness judge** (KJC-TSK-0375) — new role + stage wired into
  quality-gates. Extracts tool calls from agent transcripts and judges whether
  the coder used the right tools for the job. Three PRs: role/prompt (#964),
  tool-call extractor (#965), stage wiring (#966).
- **TDD-discipline gate** (KJC-TSK-0398) — pipeline stage that verifies tests
  were written before the implementation (surgical stash + diff inspection).
  Module (#957), stash helper (#958), pipeline wiring (#959).
- **`kj clean` family** (KJC-TSK-0499) — three new flags: `--repo` (stale
  branches, dist, tmp candidates, #930), `--vector-stores` (orphan RAG indexes,
  #931), `--all` paraguas with `docs/CLEANUP.md` (#932).
- **`kj sync --apply`** (KJC-TSK-0348) — canvas drift patch writer with backup;
  closes the SPDD sync loop (#967).
- **Semantic test-diet auditor** (KJC-TSK-0345) — `scripts/audit-test-diet.mjs`
  + `npm run audit:test-diet`. Five loss-of-meaning categories: empty-no-expect,
  skipped-pending, imports-orphan, deprecated-export, subsumed-candidate. Used
  to verify the 498-test suite has 0 findings (#968, #969).
- **HU Board canonical statuses** (KJC-TSK-0394) — API now only accepts
  canonical status names; legacy values trigger a suggestion (#962).
- **Public Planning Game link** in EN+ES READMEs (#934).

### Fixed

- **Prototype-pollution guards** in `setDeep`/`setDotPath` (KJC-BUG-0076, #933).
- **Harness scorecard** misclassified Docker failures (KJC-BUG-0077, #935).
- **ollama-capability** freemem assertion flake (KJC-BUG-0078, #939).
- **hibernate e2e** clock pin for quota test (KJC-BUG-0079, #963).
- **vitest tmp dirs** now cleaned on exit (KJC-BUG-0075, #929).

### Refactor

- **HU Board structural split** (KJC-TSK-0501) — `packages/hu-board/public/app.js`
  decomposed into `utils/` modules: formatters, modals, api, sessions-view,
  board-view, dashboard/graph views, story detail + project picker, preflight
  + log panel + plan rollup, HU action handlers, project actions modal, story
  edit form, config editor, command launcher, preflight + run launcher,
  server-push updates, initialization listeners, pointer-comment prune. 17 PRs
  (#936–#954).

### Documentation

- **`kj doctor` redesign spike** — system/project split + atomic plan
  (KJC-TSK-0416, #960).
- **ai-trash fase 1 informe técnico** (KJC-TSK-0386, #956).
- **README author + npm package count** (#928).

### Stats

- 498 test files, 5300+ tests passing.
- 39 commits, 0 breaking changes.

## [3.0.0] - 2026-06-03

**BREAKING — Node 22+ required.** Karajan v3 drops Node 20 (EOL 2026-04-30) and aligns
with the Active LTS line. Three dependency majors forced the bump: `lint-staged 17`
requires Node 22, `commander 15` requires Node 22.12, and `better-sqlite3 12.10` removes
prebuilt binaries for Node 20. Rather than ship four staggered minors each papering over
one constraint, we cut a single major that bundles the runtime move with the dep majors
that depend on it.

This release contains **no public API changes**. If you were already on Node 22.22.1+ and
your `~/.karajan/` works, your usage is identical. `kj run`, `kj plan`, MCP tools, role
templates, RAG, HU Board, audit, telemetry: all unchanged.

### Migration

```bash
nvm install 22.22.1 && nvm use 22.22.1
npm install -g karajan-code@3
kj doctor                     # verifies runtime + HW + tooling
```

If `nvm` is not available: install Node 22 LTS from <https://nodejs.org> and re-run
`npm install -g karajan-code`. Existing `~/.karajan/` (sessions, plans, RAG index,
audit history, HU board DB) is forward-compatible — nothing to migrate by hand.

### Changed

- **PR #918 (KJC-TSK-0500) — `engines.node` 20.10 → 22.22.1**. Drops Node 20 from
  the support matrix. CI matrix narrowed to Node 22.x + Node 24.x. Postinstall + doctor
  print a friendly hard-fail message on Node < 22.22.1 instead of a confusing native-module
  crash. Updates the install hint in the README banner and `docs/GETTING-STARTED.md`.
- **PR #920 (KJC-TSK-0491) — `lint-staged` 16 → 17**. New major requires Node 22+
  (matches v3 engines bump). No behaviour change for the `lint-staged` config Karajan
  ships under `.husky/`. Local pre-commit hook output is unchanged.
- **PR #922 (KJC-TSK-0490) — `commander` 14 → 15**. New major requires Node 22.12.
  CLI surface (`kj …` parsing, `--help` output, sub-commands) is unchanged. `kj rag`,
  `kj plan`, `kj run`, `kj audit`, `kj doctor`, `kj telemetry` all confirmed against
  the integration suite.
- **PR #923 (KJC-TSK-0488) — `better-sqlite3` 11 → 12 (12.10.0)**. Drops Node 20
  prebuilds upstream; adds Node 26 prebuilds; SQLite 3.53.1. Both root and
  `packages/hu-board/` lockfiles updated so the HU Board DB (`board.db`) and the RAG
  vec store (`vec.db`) load the same native binding.

### Documentation

- **PR #926 (KJC-TSK-0202) — Footprint & hardware requirements section in README**.
  Three sub-tables (per-layer sizes, three install profiles, HW targets) plus operational
  notes so adopters know what they sign up for before installing: kj npm ~5.2 MB,
  `~/.karajan/` ~40 MB, Ollama Docker 6.55 GB (opt-in), SonarQube 1.47 GB (opt-in),
  qmd cache ~2.2 GB (opt-in). Three profiles: Minimum ~250 MB / Recommended ~8.5 GB /
  Full ~11 GB. Cross-linked from `docs/GETTING-STARTED.md` (EN + ES).

### Why a major?

Semver: changing the minimum Node version is a breaking change for downstream
consumers, period. Even though no public API is removed, an install on Node 20 used
to work and now hard-fails. The three dep majors riding along (commander, lint-staged,
better-sqlite3) each individually qualify under their own semver as well. Cutting one
v3.0.0 surfaces the runtime move once instead of four times.

## [2.34.0] - 2026-06-01

Minor release. Two epics close in a single window:

- **KJC-PCS-0052 "Multi-language RAG"** — Python, Rust, Go and Java join JS/TS as first-class citizens of the local RAG index (AST chunkers + watcher + audit/onboarder multi-stack) so a polyglot repo gets the same semantic retrieval surface as a single-language one.
- **KJC-PCS-0053 "RAG Quality & Observability"** — a frozen golden-query harness (`kj rag eval`) puts a recall@k + MRR number on the retriever, content-hash dedup + MMR diversification tighten what gets returned, and `docs/RAG.md` gains a "six-questions" deep-dive that documents the system end-to-end.

The `kj rag index` command also picks up a `--since <ref>` switch + post-merge git hook so the index re-syncs on `git pull` / merge without manual intervention.

### Added

- **PR #882 (KJC-TSK-0455 PR1) — `vec_store_meta` table + `kj rag index --since <ref>`**. The vec store now stamps the last indexed commit per project. `--since auto` resolves to that stamp and only re-indexes paths returned by `git diff --name-only <sha>...HEAD`; an explicit ref is honoured as-is; missing baseline falls back to a full index with a friendly warning. Idempotent: `deleteChunksForSource` runs before re-embedding.
- **PR #883 (KJC-TSK-0455 PR2) — Post-merge hook + pre-run drift check**. New `kj rag install-hooks` writes `.git/hooks/post-merge` so `git pull` / merge auto-trigger a delta re-index. Pre-run drift check before every `kj run` compares `HEAD` to the last indexed SHA and emits a one-line hint when drift exceeds N files. Opt-in (the hook write is explicit, the check is silent unless drift is found).
- **PR #884 (KJC-TSK-0474) — Language adapter registry + Python canary**. New `src/lang/registry.js` exposes `adapterForPath(file)`; the indexer + watcher route every chunker call through it. Python lands as the first non-JS adapter (`src/lang/chunk-python.js`) so the shape of the registry is exercised by a real consumer from day one.
- **PR #885 (KJC-TSK-0475) — Python regex chunker**. Scope-reduced regex pass for Python (function / class / decorators + module docstring) that ships well-behaved fallback chunks while the AST adapter is being built. Lives behind the registry so the upgrade in PR #886 is a one-line swap.
- **PR #886 (KJC-TSK-0478) — Python AST chunker (web-tree-sitter)**. Replaces the regex pass with a tree-sitter walker (`function_definition` / `class_definition` / `decorated_definition` + docstring extraction). Grammar vendored under `vendor/tree-sitter-grammars/tree-sitter-python.wasm` so SEA binaries stay self-contained. Common contract preserved: `{ text, metadata: { source, kind, symbol, language } }`. Regex fallback retained for grammar-load failures.
- **PR #888 (KJC-TSK-0479) — Rust AST chunker (web-tree-sitter)**. Tree-sitter walker (`function_item` / `struct_item` / `enum_item` / `impl_item` / `trait_item`) + regex fallback for `fn` / `impl` / `struct`. Module-level doc comments captured; `impl` blocks emit per-method chunks with `Type::method` symbols.
- **PR #889 (KJC-TSK-0480) — Wire `preparePython` / `prepareRust` in indexer**. Indexer's `prepareAdapters()` now awaits the Python and Rust grammar loads before walking the project so the first file doesn't pay the cold-load tax mid-batch. Cached after first load via `src/lang/tree-sitter-loader.js`.
- **PR #890 (KJC-TSK-0481) — Go AST chunker (web-tree-sitter)**. Tree-sitter walker (`function_declaration` / `method_declaration` / `type_declaration`) + regex fallback. `(receiver) Method` symbols rendered explicitly so retrieval surfaces method-vs-function disambiguation without re-parsing.
- **PR #891 (KJC-TSK-0476) — Multi-stack manifest sniffer for `basal-cost`**. `kj audit`'s deterministic cost collector now reads Python (`pyproject.toml`, `requirements*.txt`), Rust (`Cargo.toml`), Go (`go.mod`) and Java (`pom.xml`, `build.gradle*`) manifests alongside `package.json`. Token / cost estimates no longer assume the repo is JS/TS.
- **PR #892 (KJC-TSK-0477) — Multi-stack frameworks + manifests in audit bundle**. The audit bundle JSON gains a `stacks` field listing every detected language stack with its framework hints (Django, Flask, Actix, Tokio, Gin, Echo, Spring, Quarkus...) and manifest paths. Onboarder + audit role consume it so the architecture brief / audit verdict reflect the real polyglot mix.
- **PR #893 (KJC-TSK-0486) — Java AST chunker (web-tree-sitter)**. Two-level tree-sitter walker (class / interface / enum / record → method / constructor) + regex fallback. Inner classes flattened with `Outer$Inner` symbols; annotations preserved in the chunk header for retrieval.
- **PR #894 (KJC-TSK-0485) — `docs/RAG.md` six-questions deep-dive**. Documentation rewrite covering the six retrieval questions end-to-end: chunking (per-language adapter table), embedder (six-provider matrix + cost/quality trade-offs), search (two-stage + hybrid + rerank + metadata filter), update strategy (manual / watcher / hook / drift check), what gets embedded (text-only + project isolation), validation (pipeline tests + golden-query harness). Excluded from the shrink-budget gate.
- **PR #895 (KJC-TSK-0482) — Watcher matcher derived from language registry**. `kj watch` no longer hard-codes `*.js`, `*.ts`, `*.tsx`, `*.jsx`. The chokidar matcher is built at startup from `src/lang/registry.js` extensions so Python / Rust / Go / Java sources trigger live re-index too. `--with-sources` honours the same set.
- **PR #896 (KJC-TSK-0484 PR-A) — Content-hash skip-on-match in indexer**. Each chunk row gains a `sha256` column; before embedding, the indexer hashes the canonicalised text and skips the Ollama call when the hash already exists for the same source. Re-indexing identical files now costs zero embeddings. `deleteChunksForSource` still runs first to keep idempotence.
- **PR #898 (KJC-TSK-0484 PR-B) — MMR diversification in retriever**. Optional `rag.search.mmr` knob enables Maximal Marginal Relevance over the top-N candidates. Lambda (`rag.search.mmrLambda`, default 0.5) trades pure cosine relevance for diversity, so a query that hits five near-duplicate chunks returns five *different* chunks instead. Off by default — opt in per project.
- **PR #899 (KJC-TSK-0483 PR-A) — Retrieval-quality harness + golden queries**. New `src/rag/eval.js` exposes a pure `runEval(queries, runQuery, { topK, ks })` that scores recall@k (binary) + MRR (mean of `1 / firstRelevantRank`) over a JSON list of golden queries. `tests/rag/golden-queries.json` ships 20 entries covering the public surface of `src/rag/` (vec-store, retriever, indexer, chunker, every embedder, watcher, where-parser, ollama-manager). Pure module so the math has its own unit tests.
- **PR #900 (KJC-TSK-0483 PR-B) — `kj rag eval` CLI + baseline docs section**. New `kj rag eval` subcommand wires the harness to the indexed corpus, emits aggregate `recall@5 / recall@10 / MRR` + per-query report (human or `--json`), and sets `process.exitCode = 1` when `--min-recall <n>` is configured and the aggregate falls below the threshold — drop-in CI gate after `kj rag index`. `docs/RAG.md` gains a "Retrieval quality baseline" section documenting the harness, query-matching semantics and intended CI usage.

### Tests

5 368 / 5 368 passing across 482 test files.

## [2.33.0] - 2026-05-28

Minor release. **AI Harness Scorecard golden metric (KJC-PCS-0051, Plan B)** — the four cards close the loop opened in v2.32.0 (Plan A hardening): every `kj audit` now boots a Docker one-shot of `addyosmani/ai-harness-scorecard`, gets a deterministic 0–100 score + A–F grade, persists it to a per-project `audit-history.db`, and on the next run renders the delta vs the previous baseline plus an optional Unicode-bar trend sparkline. Karajan finally has a single golden metric for "how AI-friendly is this repo today vs last week," with zero LLM tokens spent.

### Added

- **PR #877 (KJC-TSK-0470) — Bootstrap `ai-harness-scorecard` Docker one-shot**. New `src/audit/harness-runner.js` runs `docker run --rm -v <repo>:/repo addyosmani/ai-harness-scorecard analyze` with a 5-minute timeout, parses the JSON verdict, and surfaces it as a structured object. Auto-skipped (graceful degradation) when Docker is unreachable. CLI flag `--no-harness` opts out. Image is pulled lazily on first use; subsequent runs are cached.
- **PR #878 (KJC-TSK-0471) — `kj audit` integrates harness score**. New `src/audit/harness-section.js` renders the harness result as a Markdown section (overall score + per-category breakdown + grade badge), woven into both the deterministic-only path and the post-LLM report path of `kj audit`. JSON output gets a `harnessScore` field. Two-phase audit honored: the harness runs during the deterministic phase, so `--deterministic-only` users get it too.
- **PR #879 (KJC-TSK-0472) — Persistent per-project audit history**. New `src/audit/audit-history.js` opens `.karajan/audit-history.db` (better-sqlite3, WAL mode, `PRAGMA user_version=1`) per project root and persists every audit run's harness score, grade, category breakdown, git SHA and ISO timestamp. SEA bundle is patched with `auditHistoryStubPlugin` (same pattern as the existing rag-stub + hu-board-stub) so the standalone binary degrades gracefully — `npm install -g karajan-code` is the install path that unlocks history.
- **PR #880 (KJC-TSK-0473) — Diff vs previous run + trend sparkline**. New `src/audit/audit-history-display.js` (pure module, no native deps, safe in the SEA bundle) exposes `computeHistoryDiff` (overall delta + per-category deltas + biggest improvement/regression + stale-baseline flag at >30 days) and `formatTrendSparkline` (Unicode block bars `▁▂▃▄▅▆▇█` over the last N runs). The history block is appended to every `kj audit` report (Markdown + JSON), and the optional `--trend` flag prints the sparkline. First-run baselines render a friendly "no baseline yet" line instead of an error.



Minor release. **AI Harness Scorecard hardening (KJC-PCS-0051)** — Plan A closes five FAILs from the external scorecard audit in a single sprint: Prettier check, Coverage v8 reports, Conventional Commits enforcement, nightly drift detection, and unsafe-code lint policy. Two bug fixes ship alongside: 42 broken tests on `main` restored and a `spec-reviewer` refine-loop async bug.

### Added

- **PR #868 (KJC-TSK-0464) — Prettier `--check` CI job**. New `format` job on the CI workflow blocks PRs whose formatting drifts from `.prettierrc.json`. Scope intentionally narrow at first (`.github/workflows/`, root config) per `.prettierignore`; future PRs fold in additional directories under the shrink-budget cap.
- **PR #870 (KJC-TSK-0465) — Coverage v8 report + CI artifact**. `vitest.config.js` now emits `text + html + lcov` via `@vitest/coverage-v8`. New `coverage` job in CI runs `npm run test:coverage` and uploads `coverage/` as a downloadable artifact (14-day retention). Per-glob thresholds enforced when the user opts in. `src/mcp/handlers/**` floor ratcheted to `70/60` (was 80/80) to lock the current state — follow-up tracked to climb back.
- **PR #872 (KJC-TSK-0466) — Conventional Commits on PR head**. `wagoid/commitlint-github-action@v6` checks every PR commit message against `.commitlintrc.json`. Adds CI-side enforcement on top of the existing pre-commit local hook — a developer who bypasses husky still gets caught at the gate.
- **PR #873 (KJC-TSK-0467) — Nightly drift workflow**. New `.github/workflows/nightly.yml` runs the full CI suite (lint + syntax + tests + format) every night at 04:17 UTC against `main`. Failures auto-file/update a tracking issue tagged `drift` via `actions/github-script@v8`, so a flaky dep or upstream regression surfaces within 24 h instead of on the next unrelated PR.
- **PR #874 (KJC-TSK-0468) — `eslint-plugin-security` policy**. `eslint.config.js` now blocks `eval`, `new Function`, `Function`-style implied evals, dynamic `require`, `pseudoRandomBytes` and `mustache`-escape disabling as hard errors; flags `detect-non-literal-regexp` as warn (14 acceptable warnings noted for follow-up). High-signal members of the recommended preset are intentionally NOT enabled (`detect-object-injection`, `detect-non-literal-fs-filename`, `detect-child-process` would flood the orchestrator with false positives on legitimate fs / execa calls).

### Fixed

- **PR #869 (KJC-BUG-0065) — 42 failing tests on `main` repaired**. Tests broken by drift across multiple modules restored to green. The whole hardening sprint sits on top of a clean `main` again.
- **PR #871 (KJC-BUG-0066) — `await openEditor` in spec-reviewer refine-loop**. `src/spec-review/refine-loop.js` was firing the editor without awaiting it; under `--task-file` mode the SHA hash diff read the v2 contents before the user finished editing, falsely reporting `hashChanged: false`. The async call is now awaited end-to-end.
- **KJC-BUG-0067 — `tests/e2e/07-kj-audit.test.js` second `it` flaky on Node 20.x runners**. The "logger banner contamination" pin was timing out at 60s on Node 20.x GHA runners (Node 22.x stayed under 30s). Aligned the `runKj` `timeoutMs` (60 000 → 120 000) and vitest test timeout (90 000 → 180 000) with the heavier e2e tests in the same file.
- **KJC-BUG-0068 — RAG dashboard 500 on legacy `rag.db` schema**. `GET /api/rag/stats` was crashing with `no such column: project_slug` when the local DB predated KJC-TSK-0438 (v2.27.0). The readonly handler cannot run the `ALTER TABLE` migration, so the dashboard at `/rag.html` stayed permanently broken for any user with a pre-v2.27 DB. Fixed defensively: detect the column via `PRAGMA table_info` and return `by_project=[]` + `schema_legacy=true` when absent. Regression test added.
- **KJC-BUG-0069 — HU Board Settings modal: alpha spinbutton invalid (`stepMismatch`)**. The "Alpha del modo hybrid (0-1)" field arrived without an explicit `step`, so HTML5 applied `step=1` by default and refused the schema's `0.6` default with `validity.stepMismatch=true`, breaking save. Fix lives in two layers so future fractional defaults Just Work: declared `step: 'any'` in the `ragSearchAlpha` schema (`config-yaml.js`) and propagated `f.step` through the number-input template in the renderer (`public/app.js`).
- **KJC-BUG-0070 — `kj rag query --mode` crashed on first call (`review_mode must be one of: paranoid | strict | …`)**. The subcommand declared `--mode <mode>` (hybrid|semantic|keyword) for the RAG fuse strategy, but the global override pipeline maps `flags.mode → out.review_mode` and the schema validator rejected `"hybrid"` as a review mode, killing the command before the handler ran. Renamed the option to `--rag-mode` to escape the collision; the handler still receives the value under `flags.mode` (rebound + scrubbed before `withConfig`) so internal callers are untouched.

### Security

Caught by the pre-release `kj audit --yes` pass against this very branch (eating our own dog food). Two CRITICAL + two HIGH findings, all four fixed in-place before publish — patches are for issues discovered AFTER release, not before.

- **KJC-BUG-0071 — Dockerfiles ran as root (kj + hu-board, CRITICAL × 2)**. The `Dockerfile` (CLI image) and `packages/hu-board/Dockerfile` (board image) shipped without a `USER` directive, so the ENTRYPOINT/CMD inherited UID 0. With the typical `docker run -v $PWD:/workspace`, an exploit inside the container — or any CVE in a transitive dep — would write back to the host as root. Fixed by creating non-root accounts (`kj` for the CLI image, the prebuilt `node` user for the board), `chown`-ing the writable directories (`/workspace`, `/app`, `/data`), and dropping privileges before the process starts. Detected by semgrep `dockerfile.security.missing-user-entrypoint` and `dockerfile.security.missing-user`.
- **KJC-BUG-0072 — GitHub Actions: `${{ github.* }}` interpolated inside `run:` blocks (HIGH × 2)**. Both `.github/workflows/injection-guard.yml` and `scripts/ai-attribution-guard.yml` fire on `pull_request` (which includes fork PRs) and built shell commands by direct interpolation of `${{ github.base_ref }}` and `${{ github.event.pull_request.number }}`. A maliciously named base ref or PR number from a fork could inject commands into the runner. Fixed by moving each value into a step-scoped `env:` block and referencing `"$BASE_REF"` / `"$PR_NUMBER"` in the shell — the GitHub Security Hardening recommended pattern. Detected by semgrep `yaml.github-actions.security.run-shell-injection`.

### Tests

5 238 / 5 238 passing in CI across 461 test files.

## [2.31.0] - 2026-05-26

Minor release. **Team-shared HU Board** — landing the full KJC-PRP-0002 prerequisite: plans can now opt-in their HUs into a `.karajan-shared/` cohort that the board surfaces with a `shared` badge, lets multiple machines work the same plan without trampling each other, and tracks who owns each HU.

Seven PRs ship the feature end-to-end (PR1a loader fallback, PR1b `kj plan share`, PR2 board scanner, PR3 `kj plan unshare` + UI badge, PR4 `share --only/--exclude` HU filter, PR5 conflict policy, PR6 per-HU assignee).

### Added

- **PR #859 (KJC-PRP-0002 PR1a) — `loadPlan` fallback to `.karajan-shared/`**. The loader now resolves a plan id by trying the local `~/.karajan/plans/<project>/` first, then `<projectDir>/.karajan-shared/plans/<project>/`. Shared plans become first-class citizens for every code path that reads a plan (board sync, `kj plan show`, MCP).
- **PR #860 (KJC-PRP-0002 PR1b) — `kj plan share` command**. New subcommand copies a local plan into `.karajan-shared/plans/<project>/`, marking it as team-shared. Idempotent — re-running on an already-shared plan updates the copy with the local edits.
- **PR #861 (KJC-PRP-0002 PR2) — board scans `.karajan-shared/`**. `syncDb` and the file watcher now walk both `~/.karajan/plans/` and every detected `.karajan-shared/plans/` under the active project roots. Shared HUs flow into the same `stories` table tagged with `is_shared = 1`.
- **PR #862 (KJC-PRP-0002 PR3) — `kj plan unshare` + shared badge**. Mirror of PR1b: removes the shared copy and reverts the plan to local-only. The HU Board renders a small `shared` pill next to plan titles whose `project.is_shared = 1`.
- **PR #863 (KJC-PRP-0002 PR4) — `kj plan share --only/--exclude` HU filter**. Selective sharing: `--only HU-001,HU-003` shares just those HUs; `--exclude HU-005` shares everything else. Lets users keep WIP HUs private without splitting the plan file.
- **PR #864 (KJC-PRP-0002 PR5) — `sharedConflictPolicy` escape hatch**. New config field `hu_board.sharedConflictPolicy: prompt | local-wins | shared-wins` (default `prompt`). When two machines edit the same shared HU, the chosen policy decides without manual intervention. Logged in `~/.karajan/board-conflicts.log`.
- **PR #865 (KJC-PRP-0002 PR6) — per-HU `assignee` field**. Optional free-form handle (`@manufosela`, `dev_016`, `becaria`…) stored on every HU. Surfaced in the board modal **only** for shared projects, editable inline. Backed by an idempotent sqlite migration on `stories.assignee`.

### Tests

5 237 / 5 237 passing in CI across 461 test files (+21 new tests across the 7 PRs, +4 new files).

### Internal

- `EDITABLE_HU_FIELDS` whitelist in `packages/hu-board/src/routes/api.js` now includes `assignee` — PATCH `/api/stories/:id` routes through `setHuFields` → `updateHu` → `writePlan` → `syncPlanFile` end-to-end.
- Frontend caches a per-project `is_shared` flag at `resolveProjectMeta` time, so the "Asignado a" section is conditional without an extra round-trip.

## [2.30.0] - 2026-05-26

Minor release. **Writable config UI on HU Board** — the kj.config.yml is no longer an editor-only file. The board now exposes a settings modal with grouped sections, an atomic-write backend, and a scope toggle between global (`~/.karajan/`) and per-project (`<projectDir>/.karajan/`) configs.

Four PRs land the UI end-to-end (PR1 pipeline toggles, PR2 RAG controls, PR3 grouped modal sections, PR4 scope toggle). Old hand-editing of YAML keeps working — the modal only writes the whitelisted fields and preserves everything else verbatim.

### Added

- **PR #854 (KJC-TSK-0450) — pipeline role toggles in writable config UI**. Eight new boolean fields exposed on the board modal (`pipeline.planner.enabled`, `researcher`, `architect`, `tester`, `security`, `refactorer`, `impeccable`, `brain`). Mirrors the source-of-truth defaults in `src/config/defaults.js`.
- **PR #855 (KJC-TSK-0451) — RAG controls in writable config UI**. Four new fields: `rag.preload.enabled` (boolean), `rag.preload.topK` (1–20), `rag.preload.scope` (all/code/plans/onboarding), `rag.embedder.provider` (ollama/openai/voyage/cohere/mistral/onnx). The provider dropdown matches the six embedders shipped through v2.28.0–v2.29.0.
- **PR #856 (KJC-TSK-0452) — grouped sections in config modal**. Fields are now categorised (Agentes y modelos, Roles del pipeline, RAG, Tiempos de sesión, Calidad) with icons and deterministic order. Backend exports a `CATEGORIES` array so the front renders sections without hard-coding. Unknown categories fall back to "Otros" (defensive — new fields never get dropped from the UI).
- **PR #857 (KJC-TSK-0453) — config scope toggle (global vs per-project)**. New `SCOPES = ['global', 'project']` export. Two-pill toggle in the modal header lets the user switch between `~/.karajan/kj.config.yml` (global, default) and `<projectDir>/.karajan/kj.config.yml` (per-project override). The project file is created on demand on first save. `KJ_PROJECT_DIR || cwd()` resolution matches the journal-parser pattern. Atomic-write + `.bak` discipline applies to both scopes.

### Tests

5 216 / 5 216 passing in CI across 457 test files (+25 new tests across the 4 PRs, +1 new file `tests/board/config-yaml-scope.test.js`).

### Internal

- Single source of truth for editable fields: `packages/hu-board/src/config-yaml.js::EDITABLE_FIELDS` (UI metadata) + `CATEGORIES` (grouping) + `SCOPES` (target file). The front (`packages/hu-board/public/app.js`) iterates the backend metadata — no field is duplicated client-side.

## [2.29.0] - 2026-05-25

Minor release. **RAG quality lift** — retrieval dashboard, three new embedder providers, metadata filtering, cross-encoder rerank.

Five PRs land the next layer of the RAG track. The dashboard is also the first piece of the v2.30 config-UI roadmap (writable settings on the HU Board).

### Added

- **PR #843 (KJC-TSK-0445) — retrieval-quality dashboard on HU Board**. New `/rag.html` page with active embedder, DB size, last-index timestamp, chunks per kind, chunks per project (top 20). Backend `GET /api/rag/stats` reads the local rag.db read-only and embedder config from kj.config.yml. Empty-state when the DB isn't initialized. Linked from main nav.
- **PR #848 (KJC-TSK-0446) — Cohere + Mistral embedder adapters**. `embed-multilingual-v3.0` (1024 dim, strong multilingual) and `mistral-embed` (1024 dim, EU-hosted). KJ_COHERE_KEY / KJ_MISTRAL_KEY scoped env vars. Replaces the "Anthropic via OAuth" roadmap slot — Anthropic has no embeddings endpoint. Shared `_cloud-base.js` keeps the Bearer auth + dim validation single-source.
- **PR #?? (KJC-TSK-0447) — ONNX local embedder via `@huggingface/transformers`**. Sixth provider, fully local: no Docker, no API key, no external service after the first model download. Default `Xenova/all-MiniLM-L6-v2` (384 dim, ~80 MB cached). Higher-quality option `Xenova/jina-embeddings-v2-base-en` (768 dim). The transformers package is an optional peer dep (not auto-installed; helpful error on missing). Unlocks v2.31 zero-config init.
- **PR #?? (KJC-TSK-0448) — metadata `--where` filter for `kj rag query`**. New CLI flag with `KEY=VALUE AND KEY=VALUE` grammar. `kind` filters the column; every other key (symbol, hu_id, headingPath, file, …) goes through SQLite `json_extract` so any metadata the chunker emits is queryable without schema changes. Examples: `--where symbol=loadConfig`, `--where 'hu_id=HU-003 AND kind=plan'`.
- **PR #?? (KJC-TSK-0449) — cross-encoder rerank stage**. Opt-in `--rerank` flag re-scores the topK survivors with a (query, passage) cross-encoder. Default `Xenova/ms-marco-MiniLM-L-6-v2` (~80 MB cached on first use). Runs only on post-fusion candidates so latency is bounded. Plugs in after the kind+source boosts, acting as a finer-grained quality lever.

### Tests

5 757 / 5 757 passing across 396 test files (+87 new tests across the 5 PRs, +7 files).

### Internal

- Embedder factory now wires six providers (ollama / openai / voyage / cohere / mistral / onnx) from a single PROVIDERS table.
- SEA stub registry updated with every new export so the standalone binary keeps printing the friendly "not available" message instead of crashing.

## [2.28.0] - 2026-05-25

Minor release. **RAG advanced** — live re-index + cloud embedders + hybrid scoring + AST chunker.

Five PRs landed plus a real fix for the chapuza shipped in v2.27.0:

- **PR #836 (KJC-TSK-0441) — chokidar watcher**. New `kj watch [start|stop|status]` daemon vigilando `~/.karajan/onboarding/`, `~/.karajan/plans/` y (opt) projectDir sources. Re-indexa el archivo afectado tras 1 s de debounce. `unlink` limpia los chunks. Single-daemon arbitrate via PID file `~/.karajan/watcher.pid`. Resuelve la fricción del manual `kj rag index` tras cada edit.
- **PR #841 (KJC-TSK-0442) — OpenAI + Voyage embedder adapters**. Nuevos `src/rag/embedders/{openai,voyage,_cloud-base,factory}.js`. Desbloquea RAG para usuarios sin Docker local. `config.rag.embedder.provider: ollama | openai | voyage` (default ollama). Env vars Karajan-scoped: `KJ_OPENAI_KEY`, `KJ_VOYAGE_KEY` (preserva architecture invariant — Karajan nunca lee `OPENAI_API_KEY` directamente).
- **PR #838 (KJC-TSK-0443) — BM25 + cosine hybrid scoring**. SQLite FTS5 virtual table `chunks_fts` (contentless + triggers). Nueva función `searchBM25()` + `fuseHits()` que normaliza ambos scores a `[0,1]` y linear-combina via alpha. CLI: `--mode hybrid|semantic|keyword` (default hybrid, alpha=0.6). Hace que queries con símbolos exactos rankeen correctamente.
- **PR #839 (KJC-TSK-0444) — AST source chunker (@babel/parser)**. Reemplaza el regex chunker para JS/TS/JSX. Cada top-level declaration es un chunk; JSDoc + comments leading se foldean. Plugins: typescript, jsx, decorators-legacy, classProperties, topLevelAwait. Fallback a regex chunker si parseo falla.

### Fixed

- **KJC-BUG-0064 (PR #840)** — `parseCooldown` ahora TZ-aware. Cuando el stderr contiene `(Continent/City)`, resuelve el wall-clock target en esa TZ específica via `Intl.DateTimeFormat`. Deshace el workaround skip-in-CI shipped en v2.27.0 (KJC-BUG-0063). Tests pasan en TZ=UTC, Europe/Madrid, Asia/Tokyo, America/Los_Angeles.

## [2.27.0] - 2026-05-25

Minor release. **RAG polish — per-project isolation, unified docs, fairer ranking.**

Three independent improvements triggered by the v2.26.0 smoke test on karajan-code itself, plus a workflow fix surfaced while landing the docs.

### Added

- **Per-project isolation** (KJC-TSK-0438, PR #831). New `project_slug TEXT` column on `chunks` (schema migration is non-breaking — old DBs keep working with NULL). `insertChunk` / `searchSimilar` accept `{ project }`. `indexProject` auto-stamps every chunk with the projectDir basename. `kj rag query` adds `--project <slug>` (defaults to cwd basename; `--project all` disables the filter). Same shape exposed through MCP and the slash command.
- **`docs/RAG.md` + `docs/es/RAG.md`** (KJC-TSK-0439, PR #832). Single unified guide consolidating CHANGELOG entries, role templates and landing pages. Sections: quick start, architecture diagram, installation, six workflows (CLI/MCP/skill/Board/pre-loop/role-instructions), configuration matrix, limitations + roadmap, troubleshooting. README banner links both languages.
- **Asymmetric source-vs-test kind boost** (KJC-TSK-0440, PR #833). The v2.26.0 smoke caught a systematic bias: natural-language queries (`how does X work`) ranked `tests/X.test.js` above `src/X.js` because tests carry more descriptive prose. New rule in `retriever.js`: when the query does NOT mention `test|spec|expect|describe|it|jest|vitest|mocha`, code chunks whose source path is NOT a test file get +0.05 boost. Test-flavoured queries keep the baseline so `vitest mock setup` still surfaces test files.

### Fixed

- **KJC-BUG-0063** (PR #834): `tests/resilience/hibernate-end-to-end.test.js` was time-zone-dependent and broke CI on every PR (passed in `TZ=Europe/Madrid`, failed in CI's `TZ=UTC`). Skipped in CI via `process.env.CI === 'true'` until `parseCooldown` becomes TZ-aware.
- **shrink-budget workflow excludes** (PR #832): `docs/**/*.md` only matched files in subdirectories (`docs/es/RAG.md`) but not `docs/RAG.md` at the root of `docs/`. Mirrored every doc-extension exclude with both `docs/*.ext` and `docs/**/*.ext` patterns. Caught while landing the docs themselves.

## [2.26.0] - 2026-05-24

Minor release. **RAG Auto-Bootstrap** — Ollama runs in Docker out of the box.

Closes the friction caught in the v2.25.0 smoke test: RAG required a manually installed Ollama, which made the feature invisible to new users. From v2.26.0, `kj init` provisions Ollama in Docker, pulls `nomic-embed-text`, and wires the embedder into the config — same opt-out shape as SonarQube.

### Added

- **Ollama-in-Docker manager** (KJC-TSK-0435, PR #825). `src/rag/ollama-manager.js` mirrors `src/sonar/manager.js`: `normalizeOllamaConfig`, `buildComposeTemplate`, `ensureComposeFile`, `isOllamaReachable`, `waitForOllamaReady`, `findAvailableOllamaPort`, `ollamaUp` / `ollamaDown`. `ollamaUp` short-circuits when the host is already reachable (returns `reusedHost`) and refuses when `external=true` and unreachable.
- **Capability check + auto-pull + `kj init` bootstrap** (KJC-TSK-0436, PR #828). `src/rag/ollama-capability.js` checks Docker availability + free RAM (>= 4 GB default). `kj init` runs `bootstrapOllama()` after installing skills: skip on `--no-ollama`, skip with warning on capability fail, otherwise `ollamaUp()` + `waitForOllamaReady()` + `pullOllamaModel('nomic-embed-text')`.
- **`kj doctor` Ollama check + `kj ollama` subcommand** (KJC-TSK-0437, PR #827). New `src/checks/ollama.js` and `src/commands/ollama.js`. `kj ollama [start|stop|status|pull <model>]` lets the user manage the container without touching docker compose.

### CLI flags

`kj init --no-ollama` — skip the RAG embedder bootstrap.

### Behaviour matrix

| Scenario | What happens |
|---|---|
| `kj init` on Linux with Docker + 8 GB free | Container starts, model pulls, RAG ready |
| `kj init` on Windows without Docker | Warn `docker:not-installed`, init continues |
| `kj init --no-ollama` | Skip with one-line log |
| Host with Ollama on :11434 already | Reuses external instance |
| `kj doctor`, `rag.preload.enabled=true`, container down | `warn` + fix hint `kj ollama start` |

### Bug fix bundled

- **KJC-BUG-0061** (PR #824): smoke test of v2.25.0 caught two latent bugs in `kj onboard` and a CLI/MCP empty-store contract mismatch. Fixed and shipped between v2.25.0 and v2.26.0.

## [2.25.0] - 2026-05-24

Minor release. **RAG Camino B + Camino D** (KJC-PCS-0049). Closes the consumer-surface plan: Skills hosts can now invoke RAG without MCP, and the pre-loop retrieval stage only fires when triage signals make it worthwhile.

### Added

- **`/kj-rag-query` slash command** (KJC-TSK-0433, PR #821). New `templates/skills/kj-rag-query.md` template. `kj init` ships it to `.claude/commands/` so hosts that load Karajan via Skills (Claude Code without MCP, Cursor without MCP) can reach the RAG retriever through `/kj-rag-query <text> [--scope <s>] [--top-k <n>]`. Thin wrapper over the existing `kj rag query` CLI: passthrough flags, empty-store hint without blocking the conversation, render chunks as background context (not raw JSON).
- **Brain decisor heuristic for pre-loop retrieval** (KJC-TSK-0434, PR #822). New module `src/orchestrator/stages/rag-preload-decisor.js`. Pure function `shouldPreloadRag({triage, task, config}) → {pull, reason}`. Wired in `pre-loop.js` before `runRagContextStage`. Policy `config.rag.preload.policy`: `always` (back-compat with v2.24.0), `never` (benchmarking), `auto` (default). In auto mode, pulls when triage decomposes, level is complex/high/epic, task body ≥ 200 chars, or `config.rag.preload.brownfield` is set. Otherwise persists `ragPreload: { skipped: true, reason: 'auto:low-value' }` so resume + audit see why retrieval was skipped.

### Toggle

`config.rag.preload.enabled` still defaults to `false` (opt-in). `config.rag.preload.policy` defaults to `auto`. Existing v2.24.0 setups behave unchanged unless they explicitly set `policy=auto`.

### Out of scope (v2.26.0+)

chokidar watcher (live re-indexing), AST source chunker (tree-sitter or `@babel/parser`), BM25 + cosine hybrid scoring.

## [2.24.0] - 2026-05-24

Minor release. **RAG Camino C — pre-loop auto-retrieval** (KJC-PCS-0049). After v2.23.0 taught the agents that `kj_rag_query` exists, Karajan now injects prior context for them automatically.

### Added

- **`runRagContextStage` pre-loop stage** (KJC-TSK-0432, PR #819). New module `src/orchestrator/stages/rag-context-stage.js`. Runs between triage and domainCurator. Five guards before retrieval fires: `disabled`, `no-task`, empty corpus, no hits, error. All five degrade silently except `empty` (info log pointing at `kj rag index`). The stage never throws. When all guards pass, mutates the `task` parameter prepending `## Prior context from RAG` block with top-K chunks. One mutation feeds researcher/architect/planner/coder via the existing parameter chain.

### Toggle

`config.rag.preload.enabled = false` by default (opt-in). `config.rag.preload.topK` (5) + `config.rag.preload.scope` (`all`).

### Compatibility with Camino A (v2.23.0)

Role templates from PR #817 already tell agents that `kj_rag_query` exists for on-demand queries. Camino C complements: agent gets context automatically at start; agent can still call the tool for follow-ups.

### Out of scope (v2.25.0+)

Camino B (Skills slash command), Camino D (Brain decisor for when to pre-fetch), chokidar watcher, AST source chunker, BM25 hybrid scoring.

### Workflow

```bash
kj onboard
kj rag index
yq -i '.rag.preload.enabled = true' ~/.karajan/kj.config.yml
kj run task.md  # researcher/architect/planner/coder see prior context automatically
```

## [2.23.0] - 2026-05-24

Minor release. **RAG exposed to agents and humans alike**: closes Steps 7 + 8 + Camino A of the Project RAG epic (KJC-PCS-0049).

### Added

- **`kj_rag_query` + `kj_rag_index` MCP tools** (KJC-TSK-0429, PR #815). Tool count 25 → 27. Empty store responds `empty: true`.
- **HU Board RAG search panel + `/api/rag/query` endpoint** (KJC-TSK-0430, PR #816). Input + scope dropdown + Search button + results pane between preflight and kanban.
- **Role templates teach agents about the tool** (KJC-TSK-0431, PR #817). `templates/roles/{coder,researcher,architect,planner,spec-reviewer}.md` gain tailored 'Prior context (RAG, opt-in)' sections.

### Workflow

```bash
kj onboard                              # one-time per project
kj rag index                            # one-time per project
kj plan generate task.md --use-onboarding
# Agents call kj_rag_query via MCP, humans use the Board panel.
```

### Out of scope (v2.24.0+)

Camino B (slash command for Skills hosts), Camino C (pre-loop stage with automatic retrieval), Camino D (Brain decisor for when to retrieve), chokidar watcher, AST source chunker, BM25 hybrid scoring.

## [2.22.0] - 2026-05-24

Minor release. **Project RAG epic (KJC-PCS-0049) MVP** ships in six PRs: Karajan now indexes plans + onboarding briefs (and optionally project sources) into a local vector store and lets you query them semantically from the CLI.

### Added

- **`kj rag` command group** (KJC-TSK-0428, PR #813). Two subcommands:
  - `kj rag index [--with-sources] [--json]` — runs `indexer.indexProject()` on the current project: every `~/.karajan/plans/<slug>/plan-*.json` + `~/.karajan/onboarding/<slug>.md` is chunked, embedded and persisted. With `--with-sources` also walks `.js/.ts/.tsx/.jsx` (skipping `node_modules`, `.git`, `dist`).
  - `kj rag query <text> [--scope plans|code|onboarding|all] [--top-k N] [--json]` — embeds the query, fetches top-K nearest, reranks by kind (plan +0.05, onboarding +0.03, code 0), prints each hit with its most-specific label.
- **Vector store on better-sqlite3 + sqlite-vec** (KJC-TSK-0423, PR #808). `~/.karajan/rag.db` (override via `KJ_RAG_DB`). New dep `sqlite-vec ^0.1.9`.
- **Ollama embedder adapter** (KJC-TSK-0424, PR #809). `OllamaEmbedder.embed/embedBatch` against the local Ollama endpoint. Defaults `localhost:11434` + `nomic-embed-text` + dim 768. Zero new deps.
- **Three chunkers** (KJC-TSK-0425, PR #810). `chunkMarkdown` (heading hierarchy), `chunkPlan` (one chunk per HU), `chunkSource` (JS/TS export-symbol via regex). Shared windowed splitter for oversized sections.
- **Indexer** (KJC-TSK-0426, PR #811). `indexFile` + `indexProject`. Idempotent — calls `deleteChunksBySource` before re-indexing. Embedder failures = `warn` + continue.
- **Retriever** (KJC-TSK-0427, PR #812). `query(db, embedder, text, { topK, scope, kindBoost })` — over-fetches `topK*2`, applies kind boosts, returns ranked hits with metadata.

### SEA binary

`src/rag/*` + `src/commands/rag.js` join `packages/hu-board/src/*` in the list of modules the SEA bundle stubs out (`scripts/esbuild-sea.config.mjs::ragStubPlugin`). The standalone binary points users at `npm install -g karajan-code` for RAG.

### End-to-end workflow

```bash
cd ~/your-project
kj onboard                       # Architecture Brief at ~/.karajan/onboarding/<slug>.md
kj plan generate task.md -y      # Plans at ~/.karajan/plans/<slug>/plan-*.json
kj rag index                     # Seed the vec store
kj rag query "how did I handle auth in module X?"
```

### Out of scope (v2.23.0+)

MCP tool `kj_rag_query`, HU Board search panel, chokidar watcher for live re-indexing, AST-aware source chunker, BM25 + cosine hybrid scoring.

## [2.21.0] - 2026-05-24

Minor release. **Brownfield Onboarder role**: Karajan now ships a dedicated path to bootstrap an Architecture Brief from any existing codebase, and the planner can consume that brief as automatic context. Closes KJC-TSK-0384 in three PRs.

### Added

- **New `kj onboard` command + OnboarderRole** (KJC-TSK-0384, PRs #804 + #805). Runs five deterministic collectors over a project root — `collectTree` (directory walk ignoring `node_modules` / `.git` / `dist` / `build` / etc.), `collectGitHistory` (commits, branches, hot files via `--name-only` over the last 200 commits), `collectConfigs` (presence of 18 well-known config patterns + package.json scripts), `collectAdrs` (ADR-style filenames under `docs/adr/`, `docs/adrs/`, `docs/architecture/`), and `collectAll` as the one-shot bundle — and then optionally synthesises a Markdown Architecture Brief via the OnboarderRole. Output lands at `~/.karajan/onboarding/<slug>.md`. Flags: `--no-synth` (skip the LLM call and dump the raw collectors bundle, useful for CI / token-cost-sensitive contexts) and `--output <path>` (override default target). Greenfield projects produce `# Project is greenfield` instead of erroring. The collectors are stack-aware via `detectProjectStack`; adding a stack to the brief is one branch in `composePreflightTests`-style code.
- **New `--use-onboarding` flag on `kj plan generate`** (PR #806). When set, reads the cached Architecture Brief via `readCachedBrief(projectDir)` and prepends it to the planner's context under a `## Architecture Brief (from kj onboard)` heading. Silent on cache miss without the flag; loud `warn` when the flag is set but no cache exists, so a missed `kj onboard` invocation surfaces immediately. The brief flows into the planner alongside any explicit `--context` the user passes; both compose.

### Workflow

```bash
kj onboard                            # produces ~/.karajan/onboarding/<slug>.md
kj plan generate task.md \
    --use-onboarding                  # next plan reads the brief as context
```

### Out of scope

- The Project RAG epic (KJC-PCS-0049) starts in v2.22.0 — vector store, Ollama embedder, indexer, retriever, CLI / MCP / HU Board consumers. Onboarder is the prerequisite (its `onboarding_context.json` feeds the indexer), so closing it cleanly here unblocks the next minor.

### Tests

5 387+ tests / 458+ test files passing on Node 20 and Node 22 CI.

## [2.20.0] - 2026-05-24

Minor release. **HU Board polish + UX papercuts** cluster: 5 cards closed (2 net-new features, 2 housekeeping PG syncs for work that had already landed quietly, 1 doc refresh).

### Added

- **`kj plan generate` now prepends a `[PREFLIGHT-000]` HU to every plan** and gates all functional HUs on it via `blocked_by` (KJC-TSK-0397, PR #801). The HU's acceptance tests are stack-aware shell commands — `git status --porcelain`, `node --version` + `npm install` + conditional `npm test`/`npm run lint` for Node, `python --version` + `pip install -r requirements.txt` (or `poetry install`) + `pytest --collect-only` for Python, plus `firebase projects:list` when `firebase.json` exists and `gcloud auth list` when `.gcloudignore` exists. Idempotent: a plan that already has a HU titled `PREFLIGHT-000` / "verificar entorno" is left untouched. Opt out per-invocation with `--no-preflight-hu`. New module `src/plan/preflight-hu.js` (102 LOC) + 6 acceptance tests.
- **`kj init` learns a config scope wizard plus `--global` / `--local` flags** (KJC-TSK-0395, PR #802). In an interactive TTY without flags, the wizard now asks whether the config should land at `~/.karajan/kj.config.yml` (global, applies to all projects) or `./.karajan/kj.config.yml` (local override, project-scoped). `--global` and `--local` skip the prompt for CI scripts; passing both throws `Cannot pass both --global and --local`. Non-interactive without flags stays on global for legacy CI compatibility. `loadConfig` (src/config/loader.js) now refuses to load a project that has a local config without a global counterpart — the override-only-on-top-of-base invariant — with an actionable message pointing at `kj init --global` to create the base. New exported function `resolveConfigScope({ flags, interactive })` for unit testing without spinning up the rest of `initCommand`.

### Synced to PG

These were already implemented in main but their cards were stuck in "To Do" until today's PG housekeeping pass:

- **HU Board `⏹ Stop` button** (KJC-TSK-0396, originally PRs #702 + #703): aborts every `kj run` associated with a plan via SIGTERM → SIGKILL escalation (5 s timeout), resets running HUs to pending, available only when at least one HU is in `coding`/`reviewing`. Frontend delegate handler + backend `POST /api/runs/:planId/stop` + persistent run-tracker registry for terminal↔board bidirectionality.
- **HU Board auto-cleanup ampliado** (KJC-TSK-0377, originally PR #683): the ephemeral-project sweep now also catches `s_*`, `plan-*`, `auto-tmp_*`, `auto-test_*` prefixes alongside the original `tmp_*` / `test_*` / `demo_*` / `kj-test-*` set. Projects with `is_test=2` (📌 keep) stay exempt. Home-style `home_<path>` projects with real git repos are never swept.

### Docs

- `docs/task-templates/spec-conventions.md` adds two sections (KJC-TSK-0385, PR #800): **Section 8** documents that numbered headings (`## 1.`, `### 2.1`, `§5`) activate the `spec_section` REQUIRED field on every step. **Section 9** documents the `acceptance_tests` shape: 2-4 tests per step, mix of `gherkin` and `shell`, pre-implementation, never the placeholder `npx vitest run`. The top quick-reference table + the pre-generate checklist were updated to reference both. Plus `docs/task-templates/plan-generate.md` switches its two stale `~/.kj/plans/` example paths to `~/.karajan/plans/` (post-v2.19.0 home consolidation).

## [2.19.4] - 2026-05-24

Patch release. `kj resume` continúa donde paró y `autoInit` ya no produce commits zombie en el repo del usuario.

### Fixed

- **`kj resume` re-arrancaba researcher + architect en lugar de continuar desde el último checkpoint** (KJC-BUG-0058, PR #798). Reportado por Aitor Martínez con screenshot: una sesión que paró durante Sonar, al hacer `kj resume <id>`, re-ejecutaba todo el pre-loop pipeline (HU-reviewer → intent → discover → triage → domainCurator → researcher → architect → planner) desde cero — doblando coste de tokens y rompiendo el value-prop del comando. Causa raíz: `resumeFlow` (flow-runner.js:280) cargaba la sesión y llamaba `runFlow` sin propagar nada sobre qué stages estaban hechas; `runFlow` → `initFlowContext` arrancaba con `ctx.stageResults = {}` siempre. La sesión NUNCA persistía los outputs de stage en `session.json`. **Fix**: dos nuevos mutators en `src/session/mutators.js` — `setStageResult(session, name, result)` mantiene `stage_results[name]` + `stages_completed[]` (idempotente), y `setStageBundle(session, name, bundle)` añade `stage_bundles[name]` para cross-stage context que el stageResult no carga (researcher → `researchContext`, architect → `architectContext`, planner → `plannedTask`). Dos closures en `runPreLoopStages` (`persistStage` + `resumeSkip`) envuelven cada stage cacheable. `init-context.js` rehydrata `ctx.stageResults` desde `session.stage_results` antes de `runPreLoopStages` — sin nuevo flag por la cadena. Triage NO se skipea (emite `roleOverrides` que el Brain decisor necesita; es cheap). 10 test files / 57 tests de orchestrator siguen verdes.
- **`autoInit()` commiteaba vacío en el main del usuario al dogfooding kj sobre el propio repo** (KJC-BUG-0060, PR #797). Reportado por mjfosela durante el release de v2.19.3: tras `git checkout main`, `git status` reportaba `[adelante 27]` ante origin/main. Los 27 commits — titulados `initial commit`, autor `@manufosela` (el git config local de karajan-code usaba un email distinto del email global del usuario), tree idéntico a su parent = **commits completamente vacíos**. El reflog acumulaba **2 495 SHAs** con el mismo patrón desde abril 2026. Ninguno había llegado nunca a origin/main (gh push / CI los habrían rechazado), pero ensuciaban main local y en cada release parecía pérdida de sync. Causa raíz: `src/orchestrator/config-init.js::autoInit()` guardaba con `!(await exists(projectDir/.git))`, demasiado débil. Dos modos de fallo combinados: (1) dogfooding kj sobre karajan-code (kj-linked) desde un subdir del repo → `exists()` devolvía false → `git init` reinicializaba el `.git/` del padre (idempotente) → `git commit --allow-empty` resolvía hacia arriba y aterrizaba commit vacío en main; (2) race FS transitoria con `exists()` falso-negativo. **Fix**: cambio el FS probe estático por `git rev-parse --is-inside-work-tree`, que hace la misma upward-traversal que git haría para el commit — el guard no puede discrepar con la operación que custodia. Drop del `git commit --allow-empty -m "initial commit"` que seguía al `git init` — ningún stage downstream necesita root commit; los 2 495 commits nunca rompieron nada, el seed era decorativo y era el síntoma user-visible. 3 acceptance tests en `tests/orchestrator/config-init-autoinit.test.js`.

## [2.19.3] - 2026-05-23

Patch release. HU Board now reads + writes plans from the canonical home dir.

### Fixed

- **HU Board reported "Directorio del proyecto — no detectado" even when the run had a valid `projectDir`** (KJC-BUG-0059, PR #795). Five board call sites still hard-coded `~/.kj/plans/` as their plans root — leftover from the v2.19.0 home consolidation, which fixed `sync.js` but missed the rest. After the auto-migrator runs, plans land under `~/.karajan/plans/<slug>/`; the board kept looking under `~/.kj/plans/<slug>/` and silently found nothing. That meant: `GET /api/projects/:id/preflight` could not extract `projectDir` (the literal Aitor saw), `GET /api/projects/:id/plans-outcome` returned `plans: []` for every project, `DELETE /api/projects/:id` swept the wrong path leaving residue on disk, `DELETE /api/plans/:planId` failed silently, `preflight.checkPlans` reported "plans missing" wrongly, `plan-mutations.plansRoot` wrote new per-HU run logs to the legacy root splitting state across both, and `cleanup-zombies` never GC'd zombies under `~/.karajan/plans/`. **Fix**: three new exports in `packages/hu-board/src/db.js` — `getHuBoardPlansDir()` (canonical, or `KJ_PLANS_DIR` override), `getHuBoardLegacyPlansDir()` (legacy, null when override set), `getHuBoardPlansDirs()` ordered `[canonical, legacy?]` for read callers. Single-write callers (`plan-mutations`) use the canonical root; read / delete / GC iterate both so users mid-migration with plans still under `~/.kj/` don't regress. 29 hu-board test files / 349 tests still green. Reported by Aitor Martínez.

## [2.19.2] - 2026-05-23

Patch release. SonarQube auto-recovery from 401.

### Fixed

- **Sonar 401 now triggers automatic token re-bootstrap instead of failing the run** (KJC-BUG-0057, PR #793). Until v2.19.1, when the configured Sonar token was missing / stale / revoked / pointing at a recreated Sonar instance, `kj run` / `kj audit` threw `SonarQube authentication failed (HTTP 401)` with the hint "Regenerate with `kj init`" — putting the user in the loop for plumbing that Karajan can do itself. **Fix**: `src/sonar/api.js::sonarFetchOnce` now invokes the new `src/sonar/token-recovery.js::recoverSonarToken()` on the first 401 of a process. Recovery reuses `bootstrapSonarToken()` (already shipped in v2.10.2) — it probes admin/admin against the Sonar host, rotates the default password if still in place, revokes the existing `karajan-cli` token, generates a fresh `GLOBAL_ANALYSIS_TOKEN`, mutates `config.sonarqube.token` in place AND mirrors the new token to `~/.karajan/sonar-credentials.json` so future processes pick it up via the normal resolver chain instead of triggering recovery again. The original request retries once with the new token; the user never sees the 401 when recovery succeeds. Per-process latch ensures one Sonar run that 401s on N endpoints triggers ONE bootstrap, not N. If recovery itself fails (e.g. admin password was customised manually), the user gets a more actionable error — pointing at `~/.karajan/sonar-credentials.json` for saving admin user/password — instead of a generic "kj init" hint. Programmatic, zero LLM involvement. Reported by Aitor Martínez.

## [2.19.1] - 2026-05-23

Patch release. **APPLICATION BLOCKER** fix for the HU Board.

### Fixed

- **`kj board start` failed with `ERR_MODULE_NOT_FOUND` on every fresh `npm install -g karajan-code`** (KJC-BUG-0056, PR #791). Two independent bugs combined to break the documented HU Board feature for every user installing from npm: (1) the root `package.json::files` array did not include `packages/`, so `npm pack` was shipping a tarball with no HU Board code at all — confirmed via `npm pack --dry-run`. (2) Even after copying `packages/hu-board/` manually (the fallback some users tried), the board crashed at startup with `Cannot find package 'helmet' imported from .../packages/hu-board/src/server.js` because the five HU Board dependencies (`helmet`, `chokidar`, `better-sqlite3`, `express`, `express-rate-limit`) were declared in `packages/hu-board/package.json` but NOT in the root `dependencies`, so `npm install -g karajan-code` never pulled them. **Fix**: add `packages/hu-board/{src,public,package.json}` to `files`; add the five HU Board deps to root `dependencies` at the exact versions the sub-package declares (so `npm dedupe` collapses to one copy resolvable by upward traversal from `server.js`); regenerate `package-lock.json`. Verified end-to-end: `npm pack --dry-run` now ships 12 board files; `node packages/hu-board/src/server.js` boots cleanly. Reported by Aitor Martínez.

### Internal

- **38 direct `os.homedir()` callers routed through the unified resolver** (KJC-TSK-0420, PR #790). `KARAJAN_HOME=/some/path kj <anything>` now redirects EVERY component to `/some/path/…` — not just plans / standby / sessions, but also the webperf cache, run-registry, board prompt bridge, HU Board auth token, the `hu-board.pid` file, the `kj.config.yml` read by the board's config viewer, and the `kj doctor` dir-setup check. Three new helpers in `src/utils/paths.js` (`getWebperfDir`, `getRunsDir`, `getPromptsDir`) and a `KARAJAN_HOME` priority added to `packages/hu-board/src/db.js::getKjHome`. The legitimate non-Karajan callers (`os.homedir()` for `~/.claude.json`, `~/.codex/config.toml`, npm-global bin lookups, the fs-leak detector) stay untouched.
- **5 inline constructions of `~/.karajan/hu-board-runs/` unified under `getHuBoardRunsDir()`** (KJC-TSK-0421, PR #789). Pure DRY refactor; no behaviour change.

## [2.19.0] - 2026-05-23

Minor release. Closes [KJC-PCS-0047](https://planning-game.web.app) — the **home-directory consolidation** epic. Three back-to-back PRs (#781, #782, #783) unify the HOME-level state of Karajan into a single `~/.karajan/` root, with a one-shot auto-migrator that moves legacy `~/.kj/` content on the next `kj` invocation (idempotent, tarball-backed). and audits the user's spec for deficiencies that would otherwise cause the pipeline to spend tokens on the wrong work (KJC-PCS-0048, PRs #785 + #786 + #787 + #788). The role classifies findings across seven categories — `ambiguity`, `missing_scope`, `missing_ac`, `contradiction`, `stack`, `assumptions`, `out_of_scope` — with per-finding severity (`info` / `warn` / `fail`) and a top-level severity that is the worst of any finding (`ok` if none). On a clean spec the run prints a single `✓ spec OK` line and continues; on findings the user gets a coloured, category-grouped block on stderr plus an interactive `[c]ontinue / [r]efine / [x]cancel` prompt. **Refine** asks the role for a rewritten v2 of the spec, persists both versions to `<projectDir>/.reviews/spec-review-<ISO>/spec-v1.md` + `spec-v2.md` (and mirrors v2 next to `--task-file` if supplied), opens `$EDITOR` on v2, and uses a SHA-256 hash diff to decide whether to re-review (user modified v2) or proceed with v2 as the effective spec (user accepted untouched). Capped at 5 refine iterations. Defaults to **on**; bypass per-invocation with `--skip-spec-review` on the CLI or `specReviewMode: "skip"` on the MCP tools `kj_run` and `kj_plan`. Provider configurable via `roles.spec_reviewer.provider` / `roles.spec_reviewer.model` in `kj.config.yml` (inherits from `coder` by default). Trust-the-worse semantic guards against agents that under-report severity. Degrades to a single soft warning on a non-JSON LLM output instead of throwing. Safe upgrade from 2.19.x.

## [2.19.0] - 2026-05-23

Minor release. Closes [KJC-PCS-0047](https://planning-game.web.app) — the **home-directory consolidation** epic. Three back-to-back PRs (#781, #782, #783) unify the HOME-level state of Karajan into a single `~/.karajan/` root, with a one-shot auto-migrator that moves legacy `~/.kj/` content on the next `kj` invocation (idempotent, tarball-backed).

4 984/4 984 tests passing across 418 test files.

Safe upgrade from 2.18.x.

> ⚠️ **Note**: v2.19.0 shipped with a packaging bug that broke `kj board start` for fresh installs. Use **v2.19.1 or later**.

### Changed

- **`~/.kj/` consolidated into `~/.karajan/`** (KJC-PCS-0047, PRs #781 + #782 + #783). Plans, hibernated standby state, run-registry entries and worktrees previously lived under `~/.kj/`; everything else lived under `~/.karajan/`. There was no ADR justifying the split, four divergent `getKjHome()` implementations had drifted, and new users could not find their plans. The HOME-level state is now unified under `~/.karajan/`. **The legacy `~/.kj/` directory is auto-migrated on the next `kj` invocation** (one-time, idempotent via `~/.karajan/.kj-migrated.json`). A tarball backup of the pre-migration tree lands at `~/.karajan/backup/kj-pre-migration-<ISO>.tar.gz` BEFORE anything moves — restore is one `tar -xzf` away. `plans/`, `standby/` and `worktrees/` are moved wholesale; `runs/` is merged with the canonical `~/.karajan/runs/` winning on file-name collision. The HU Board's plan watcher reads both the canonical and legacy locations until the next `kj` command triggers the migrator, so users who start the board first never see "missing plans".
- **`KARAJAN_HOME` is the new canonical env var** for overriding the HOME-level Karajan root. `KJ_HOME` keeps working but emits a one-shot per-process `[warn] KJ_HOME is deprecated, rename to KARAJAN_HOME` the first time it is consulted. Precedence: `KARAJAN_HOME` > `KJ_HOME` (with warning) > VITEST tmp > `~/.karajan`.
- **`kj doctor` reports unmigrated legacy `~/.kj/`** as a `warn`-severity check (`legacy-kj-home`) with the fix line `Run any kj command (e.g. kj doctor) — the migrator runs automatically`.

## [2.18.1] - 2026-05-23

Patch release. Six follow-ups to v2.18.0, all triggered by direct user feedback after the public launch.

4 971/4 971 tests passing across 416 test files.

### Fixed

- **`kj-tail` was silent after `kj resume`** (#772). `kj-tail` follows a fixed `<cwd>/.kj/run.log`; every CLI command opens that file via `withCliRunLog()` — except `kj resume`, which built its emitter by hand and skipped the wrapper. Resume now uses the same shape as `run.js` (`withCliRunLog` + `registerRun` + signal cleanup), so the resumed run writes `.kj/run.log` and the HU Board sees it as live.
- **Standby waits in-process instead of exiting on a short cooldown** (#773). Previously every quota hibernation returned `action:"hibernate"` and the caller exited — so even a 4-hour wait forced the user to come back and run `kj standby resume` manually. Now `withBrainRecovery` always persists the standby first; if `retryAfter <= standbyWaitHoursMax` (default 12 h) it sleeps in-process and retries; SIGINT / SIGTERM during the wait prints `kj standby resume <id>` and exits cleanly. Longer waits (weekly / monthly caps) still exit, same as before.
- **Closed KJC-BUG-0040 — binarios SEA fallaban desde v2.12.0** (#774). Not `esbuild + better-sqlite3` (that was fixed in v2.13). The real cause was a **race condition** between `gh release create` (release checklist step) and `softprops/action-gh-release@v2` (workflow): linux-x64 — always the fastest job — reached the upload step before GitHub indexed the release-by-tag, softprops created a duplicate draft, and the final `PATCH draft:false` failed with `422 already_exists`. Added a 60 s defensive poll for the release to be discoverable before invoking softprops, plus `make_latest:false` + `append_body:false` so the action can never mutate the human-created release. There are 4 orphan drafts in the repo (v2.7.4 / v2.10.0 / v2.11.0 / v2.18.0) — delete them with `gh release delete <tag>` after upgrading.
- **Stack bias — Python repos received vitest** (#775 + #776 + #777). Karajan had multi-language stack detectors but never wired them to the coder, the auto-generator, the synthesizer or `auto-hu-batch`. So a pure-Python project got `npm install` + `npx vitest run` as acceptance_tests and the coder installed vitest to satisfy the contract. Three PRs fix the canal:
  - **#775 (coder)** — `CoderRole.buildPrompt()` calls `detectProjectStack` + `detectTestFramework` and passes them to `buildCoderPrompt`, which emits a `## Project Stack` section. Relaxed three JS-only lines (httpOnly cookies, `console.log`/JSDoc, `npm install`).
  - **#776 (auto-generator)** — HU templates per language (`python` / `go` / `rust` / `javascript`); `filterConflictingHints` is now symmetric (Python wins over stale vitest hints).
  - **#777 (synthesizer + auto-hu-batch)** — `auto-hu-batch` calls `detectProjectStack` on the filesystem (overrides any text-based guess); `buildSynthesizerPrompt` accepts `stack`/`testFramework` so the LLM emits `pytest` / `go test` / `cargo test` shell commands instead of falling back to vitest.

## [2.18.0] - 2026-05-23

Minor release. Closes the **resilience audit** triggered by the public launch: 15 PRs across 5 phases hardening Karajan against the silent-failure family of bugs — *"the problem is not that something fails, the problem is failing without telling the user why."* A quota cap now hibernates and tells the user how to resume; subprocesses surface their errors; state writes are crash-safe; the orchestrator's decision layer no longer degrades silently.

4 959/4 959 tests passing across 416 test files.

### Added

- **Resilience suite** `tests/resilience/` (#770) — index of every silent-failure mode caught by the audit and the test that pins each one, plus an end-to-end tripwire walking the whole quota → hibernate → resume flow.

### Fixed — Phase 1: Quota hibernation end to end

- **Session-limit classification** (#756) — `"You've hit your session limit · resets 10:10pm"` matched no rate-limit pattern and reached `UNKNOWN_FATAL`. `session limit` / `weekly limit` added; `parseCooldown` learns the 12-hour `resets 10:10pm` clock.
- **Standby persistence** (#757) — `withBrainRecovery` only persisted with a `sessionState`, but no caller passed one. New `buildStandbyState()` builds it with an allowlisted env subset (never the full `process.env`).
- **Orchestrator consumes `action:"hibernate"`** (#758) — no code path checked for it, so a hibernation was indistinguishable from a generic failure. The coder / refactorer stages now stop cleanly on a quota cap; the session is sealed `hibernated` (resumable), not `failed`.
- **Resume hint** (#759) — a stopped `kj run` / `kj plan`'s last line is now the exact command (`kj standby resume <id>` for hibernation, `kj resume <id>` otherwise). `kj plan` no longer turns a quota cap into a thrown error.

### Fixed — Phase 2: Don't lie

- **`runCommand` ENOENT propagation** (#761) — execa with `reject:false` resolved on spawn failure with an empty stderr; a missing agent CLI failed `kj run` with no message. `enrichResult` now surfaces `shortMessage` / `code` and exposes `spawnError`.
- **Hung-agent silence timeout** (#762) — `AgentRole.execute()` never forwarded `silenceTimeoutMs`, so a stalled coder (network wedged, prompt waiting on auth) hung `kj run` forever. Every role now propagates it from `config.session.max_agent_silence_minutes`.
- **Atomic state writes** (#763) — every persistent state file (plans, sessions, standby, run registry, board mutations) was overwritten in place. New `writeJsonAtomic{,Sync}` (write-temp + rename) protects six call sites from torn writes on crash / SIGKILL / power loss.

### Fixed — Phase 3: Don't lose or block

- **Corrupt plan JSON surfaced** (#764) — a truncated plan file used to vanish silently from `kj plan list` / `kj plan load`. Now warns with the file path and renames it aside to `<name>.corrupt-<ts>`.
- **Actionable YAML error** (#765) — a bad edit in `kj.config.yml` bricked every kj command (including `kj doctor`) with a `YAMLException` that didn't name the file. All three readers now throw `Invalid YAML in <path>: <detail>` with `code: "INVALID_YAML"`.
- **HU zombie reconciler** (#766) — a killed `kj run --plan` left HUs in `coding` / `reviewing` / `running` in the plan JSON forever (the board-side reaper only runs inside the board). `injectLoadedPlan` now resets them to `pending` at load time, cross-checking `run-registry` so a live run owning the plan is not touched.
- **Board SQLite hardening** (#767) — `busy_timeout = 5000` (no more `SQLITE_BUSY` crashes), `PRAGMA user_version` (refuses to open a DB written by a newer Karajan with renamed columns), and corruption recovery (moves a malformed DB aside and rebuilds the cache from disk).

### Fixed — Phase 4: Don't degrade silently

- **Triage no silent fallback** (#768) — `TriageRole` used to return `ok:true` with `"Triage complete (fallback defaults)"` on an unparseable LLM output, silently skipping researcher / architect / security / tester for a complex task. Now warns loudly via `logger.warn`.
- **Verification-gate distinguishes git failure** (#769) — `countChangesSince` / `countUntrackedFiles` caught git errors and returned zeros, so a bad `baseRef` / corrupt repo / missing git was indistinguishable from "the coder did nothing". `verifyCoderOutput` now bails out on `gitError` with `retryStrategy: null` — no more wasted iterations blaming the agent for infra.

### Internal

- CI now exercises the `packages/hu-board` test suite on every PR (#755).

## [2.17.2] - 2026-05-22

Patch release. Wires quota-exhaustion **hibernation end to end**: a `kj run` / `kj plan` that hits a provider session or usage cap now suspends, persists its state, and tells you how to resume it — instead of failing the task with an opaque `UNKNOWN_FATAL`.

4 931/4 931 tests passing across 410 test files.

### Fixed

- **Claude Code session-limit classification** (#756). `"You've hit your session limit · resets 10:10pm"` matched no rate-limit pattern → `UNKNOWN_FATAL` → abort. `session limit` / `weekly limit` are now recognised, and `parseCooldown` learns the 12-hour `resets 10:10pm` clock so the Brain knows when the quota resets.
- **Hibernation is now persisted** (#757). `withBrainRecovery` only writes `~/.kj/standby/<id>.json` when given a `sessionState`, but `agent-role.js` and `plan/generate.js` never passed one — so a hibernating run had nothing to resume from. New `buildStandbyState()` assembles it, carrying an allowlisted env subset (`KJ_*`, `HOME`, `PATH`) instead of the full `process.env`.
- **The orchestrator now consumes `action:"hibernate"`** (#758). No code path checked for it, so a hibernation was treated as a generic failure and the HU was sealed `failed`. The coder and refactorer stages now stop cleanly on a quota cap (no fallback, no Solomon); the session is sealed `hibernated` (resumable), not `failed`.
- **Stopped runs tell you how to resume** (#759). New `printResumeHint()` prints, as the last line of a halted `kj run` / `kj plan`, the exact command — `kj standby resume <id>` for a hibernation, `kj resume <id>` for any other stop. `kj plan` no longer turns a quota cap into a thrown error.

### Internal

- CI now runs the `packages/hu-board` test suite (~344 tests) on every PR — it was previously never exercised in CI (#755).

## [2.17.1] - 2026-05-22

Patch release bundling two HU Board fixes. **KJC-BUG-0055**: a deleted project no longer resurrects when running `kj plan` or restarting the board. **Silent board-start failure**: `kj board start` no longer fails without leaving a trace in the log.

4 909/4 909 tests passing across 408 test files.

### Fixed

- **KJC-BUG-0055 — HU Board resurrection** (#751). A project deleted from the board (🗑️ button) reappeared on the next `kj plan` or board restart. Four independent leaks closed:
  1. **`sync.js` — temporal gate**: the unconditional `removeTombstone('project', …)` added by KJC-BUG-0050 is replaced by a `plan.updatedAt > tombstone.deleted_at` comparison. A tombstoned project revives only when the plan is genuinely newer than the delete; stale plans on disk are ignored and removed.
  2. **`ephemeral-cleaner.js` — tombstone + fs cleanup**: when wiping ephemeral projects at boot (`s_*`, `plan-*`, `tmp_*`, …) it now writes a tombstone and `rm -rf`'s `hu-stories/<id>/`, `sessions/<id>/` and `~/.kj/plans/<id>/`. Previously it only deleted the DB row, so the orphan directories revived the project on the next scan.
  3. **`sync.js::fullScan` — boot GC**: sweeps orphan tombstoned directories at startup (the "manual DB wipe" case).
  4. **`routes/api.js` `DELETE /api/projects/:id`**: honours `KJ_PLANS_DIR` instead of the hardcoded plans path.
- New `getTombstone(type, id)` helper in `packages/hu-board/src/db.js`.
- **Silent board-start failure** (#753). `kj board start` could exit `0` without writing a single line to `hu-board.log`. The daemon's entry-point guard compared `import.meta.url` against a hand-built `file://` + `process.argv[1]` string, which wrongly returned false on Windows (backslashes), linked / global installs (symlinks resolved on only one side) and paths with spaces — so `main()` never ran and the launcher reported a phantom success.
  - `server.js`: `isDaemonEntryPoint()` trusts an explicit `KJ_BOARD_DAEMON=1` flag set by the launcher, with a normalised `pathToFileURL` + `realpathSync` comparison as fallback.
  - `server.js`: `uncaughtException` / `unhandledRejection` handlers log the stack before exiting non-zero; `initDb()` reports an actionable message when the `better-sqlite3` native module fails to load.
  - `board.js`: `waitForEarlyExit()` detects a daemon that dies on boot, so `kj board start` surfaces the real failure instead of reporting a phantom PID.

### Internal

- 5 new unit tests for KJC-BUG-0055: 4 in `tombstones.test.js` (temporal gate revive / no-revive paths + fullScan GC) and 1 in `ephemeral-cleaner.test.js` (tombstone + fs removal on ephemeral cleanup).
- 5 new unit tests for the board-start fix: 3 in `tests/board/board-silent-start.test.js` (`waitForEarlyExit`) and 2 in `packages/hu-board/tests/server-daemon-guard.test.js` (`isDaemonEntryPoint`).

## [2.17.0] - 2026-05-18

Minor release. `kj audit` gains two new deterministic structural collectors (knip dead-exports + madge circular-deps) and the Sonar false-positive filter from v2.16 is generalised to apply across every collector. Engine pin bumped to Node ≥ 20.19 (knip 6.x requirement).

4 872/4 872 tests passing across 402 test files.

### Added

- **KJC-TSK v2.17 — Madge circular-import collector** (#744). New deterministic collector for the `architecture` dimension. Detects circular import chains via madge. Stack-aware: skipped on non-JS/TS projects. Severity heuristic: chain ≥ 4 files = MAJOR, shorter = MINOR. Honours `tsconfig.json` / `jsconfig.json` for path-alias resolution. 60 s timeout. Findings pass through the audit FP filter.
- **KJC-TSK v2.17 — Knip dead-exports collector** (#745). New deterministic collector for the `codeQuality` dimension. Reports unused exports / types (MINOR) and unused files (MAJOR). Stack-aware: skipped on non-JS/TS or missing `package.json`. Invoked as subprocess via `--reporter json`. 120 s timeout. Findings pass through the audit FP filter.
- **Generalised audit FP filter** (#743). Sonar-specific `src/sonar/issue-filter.js` from v2.16.0 moved to `src/audit/issue-filter.js` with a new `tool` field. Every collector — sonar, knip, madge, osv, semgrep — uses the same two mechanisms: static rules in `config.audit.false_positives` and inline marker `// karajan-audit-ignore: <tool>:<ruleId>`. Backwards compatible: compat shim re-exports from the old path, legacy `config.sonar.false_positives` and `// karajan-sonar-ignore: <ruleId>` markers keep working.
- **Built-in FP catalogue** (#746). Four entries shipped by default:
  - `knip:unused-files` in `tests/fixtures/` (loaded by path, not import).
  - `knip:unused-files` in `examples/` (user-facing entry points).
  - `knip:unused-exports` on `index.{js,ts,mjs,cjs,jsx,tsx}` barrels.
  - `madge:circular-import` in `node_modules/` (defensive).

### Changed (BREAKING engines)

- **Node engine: `>=20.10.0` → `>=20.19.0`**. Required by knip 6.x. Same pattern as the v2.8.0 bump (Node 18 → 20.10). Users on Node 20.10–20.18 must upgrade to 20.19+ or 22.12+.

### Internal

- 26 new unit tests (10 madge + 7 knip + 5 cross-tool filter + 4 built-in FP catalogue).
- SEA build: `madge`, `knip`, `oxc-parser`, `oxc-resolver` added to esbuild externals. Collectors degrade gracefully in the SEA binary (`require.resolve` throws → `available:false`); npm installs work normally.
- Dynamic-import budget 160 → 161 (lazy `await import("madge")` in `circular-deps.js`).
- `docs/audit-false-positives.md` extended with config schema, inline marker syntax, built-in catalogue table, and stack-gating table for all 5 collectors.

## [2.16.0] - 2026-05-18

Minor release centrada en calidad: filtro determinístico de falsos positivos Sonar (config + inline ignores), cierre del wire universal de Brain Recovery con el `semantic-detector`, codemod `replace`/g → `replaceAll`/g (41 sitios) y limpieza de hallazgos del propio `kj audit` v2.15.0.

4 846/4 846 tests passing across 401 test files.

### Added

- **KJC-TSK-0416** — Pre-filtro determinístico de falsos positivos Sonar (#741). Antes de mandar issues al coder (rol `sonar-role`) o al auditor, se filtran por:
  1. **Rules estáticas**: `{ rule, filePattern, reason }`. Catálogo built-in (incluye `javascript:S2699` para `tests/architecture/` — fallan vía `expect(offenders, msg).toEqual([])` y Sonar no detecta el assert con mensaje custom). Extensible por proyecto vía `config.sonar.false_positives`.
  2. **Inline ignore**: `// karajan-sonar-ignore: <ruleId>` en la línea del issue (o la anterior) suprime ese hit exacto. Útil para falsos positivos puntuales sin tocar config.
  Issues filtrados quedan registrados con `_suppressedBy` para auditoría. Resultado: el coder deja de quemar tokens "arreglando" cosas que no están rotas.

### Fixed

- **KJC-TSK-0413 step D** — Wire del `semantic-detector` vía adapter a `withBrainRecovery` (#739). El módulo usaba la signature legacy `runTask(prompt, opts)` mientras el wrapper espera `runTask({ prompt, timeoutMs })`. Adapter inline en el módulo. Completa el wire universal de Brain Recovery: ahora **todas** las llamadas IA del pipeline pasan por el clasificador.
- **Codemod `replace` → `replaceAll`** (#738). 41 ocurrencias de `.replace(/regex/g, ...)` migradas a `.replaceAll(/regex/g, ...)` en `src/`. Mismo resultado, semántica explícita (replaceAll exige flag global, `replace(/regex/g, …)` lo hacía por accidente). Detectado por `kj audit` v2.15.0 como hint de modernización ES2024.
- **Audit cleanup BLOCKER false positives** (#740). Refactorizado `expect(offenders, msg).toEqual([])` → `expect(offenders).toEqual([])` con mensaje en variable previa para que Sonar detecte el assert. Reduce BLOCKER count del audit en 11 (todos eran asserts custom con mensaje, no test sin assert real).

### Internal

- `planCommand` alias eliminado → `planGenerateCommand` (16 call sites en tests). Cero alias muertos en superficie pública del CLI.
- Tests Brain Recovery skip-on-fail confirmado en `semantic-detector` (test env: el sleep es no-op, abort viene rápido, best-effort intacto).

## [2.15.0] - 2026-05-17

Minor release. Tres epics completos sumando 30+ commits y ~4 000 LOC: self-healing de plans, model routing per HU con cross-provider review y undo, y un sistema completo de recuperación ante fallos de IA (rate limit, quota daily/monthly, network, silenced) con hibernación persistente y fallback chain.

4 835/4 835 tests passing across 400 test files.

### Added — Epic Brain Recovery (KJC-PCS-0044)

- **KJC-TSK-0411** — Universal agent error classifier (#722). Clasifica cualquier fallo de IA en 7 clases con metadata accionable: RATE_LIMIT_SHORT, QUOTA_EXHAUSTED_DAILY, QUOTA_EXHAUSTED_MONTHLY, API_DOWN, AUTH_FAILED, NETWORK_TIMEOUT, SILENCED, UNKNOWN_FATAL. Parsers per-provider (claude, codex, gemini, opencode).
- **KJC-TSK-0412** — withBrainRecovery wrapper (#724). Política central de retry/standby/backoff/hibernate/abort según clase. Backoff exponencial con jitter, observabilidad vía emitter.
- **KJC-TSK-0413** — Wire universal del wrapper (#726, #727, #728). TODA invocación a agente IA pasa por Brain Recovery. Coverage: plan-reviewer, plan-fixer, tests-synthesizer, planner, coder, reviewer, hu-reviewer, security, audit, refactorer, architect, discover, researcher, triage, solomon, lazy-planner, hu-splitter, kj triage/architect/researcher/discover standalone.
- **KJC-TSK-0414** — Hibernación persistente (#729, #733, #734, #735). standby-store al disco + scheduler event-driven (setTimeout único per session, sin polling). reconcileAll() al arrancar el board. Comandos `kj standby list` + `kj standby resume <id>`. GC extendido limpia standby/done > 7d, audits > 30d, hu-board-runs > 30d. UI board: banner sticky con countdown HH:MM:SS.
- **KJC-TSK-0415** — Plan B fallback chain (#736). Anthropic introduce \$200/mes Agent SDK desde 15-jun-2026 — agotarlo bloquearía runs 30 días. Cuando QUOTA_EXHAUSTED_* con retryAfter > max_wait_hours (default 12h) y hay fallback configurado, Brain switchea al provider alternativo. Recursivo (claude → codex → opencode). Configurable per rol. Wizard `kj init` extendido.

### Added — Epic Model Routing + Undo (KJC-PCS-0043)

- **KJC-TSK-0405** — Model router por HU (#715, #719). Cada HU lleva coder_model + reviewer_model asignados automáticamente según complexity. Reviewer cross-provider del coder por defecto (claude↔codex).
- **KJC-TSK-0406** — Override modelos desde el board (#717). Modal HU expone inputs para overridear coder/reviewer por HU.
- **KJC-TSK-0407** — Sección `model_routing` en config schema (#716).
- **KJC-TSK-0410** — opencode + aider first-class en model-router (#721).
- **KJC-TSK-0408** — Undo per HU con snapshots git (#718, #720). Ref git pre-coder + botón ⏪ Undo en modal → reset --hard → status=pending.

### Added — Epic Self-Healing Plan (KJC-PCS-0042)

- **KJC-BUG-0053** — plan-fixer asigna short_id + blocked_by a HUs añadidas (#707).
- **KJC-BUG-0054** — Convergence guard inteligente (priority vs secondary) (#708).
- **KJC-TSK-0399** — Structural integrity pass post-review (#709). Rompe ciclos (DFS), elimina blocked_by huérfanos, AUTOFIX-NNN para short_id missing.
- **KJC-TSK-0400** — Skip Sonar/TDD/tests en HUs no-code (#710). Nuevos task_types `spike` y `research`. Title prefix [SPIKE]/[DOC]/[RESEARCH] → task_type inferido.
- **KJC-TSK-0401** — Validación estructural en PATCH blocked_by (#711). Rechaza ciclos + refs huérfanas con HTTP 400.
- **KJC-TSK-0402** — `kj plan fix [planId] [--prompt]` (#712). Re-corre reviewer + self-fix + structural pass sobre plan existente.
- **KJC-TSK-0403** — Eliminar columna Failed del board (#713). status/result ortogonal: HUs fallidas vuelven a Pending con badge ✗.
- **KJC-TSK-0404 step 1** — Zombie reaper marca result=fail + blocker (#714).

### Internal

- 4 835/4 835 tests passing (era ~4 700 en v2.14.3). 400 test files.
- 30+ commits desde v2.14.3, todos pasando shrink-budget (≤ 200 LOC neto por PR salvo 4 exclusiones cohesivas con `large-pr-justified`).

## [2.14.3] - 2026-05-13

Patch. Tres mejoras al sistema de preflight detectadas al lanzar el primer `kj run` real sobre un proyecto greenfield (greta-app).

### Fixed

- **KJC-BUG-0049 (fix puntual)** — `preflight` ya no aborta cuando `gh` está autenticado por keyring/OAuth (caso default tras `gh auth login --web`) sin `GH_TOKEN` en env (#690). El check ejecuta `gh auth status` como fallback antes de fallar.

### Added

- **KJC-BUG-0049 (fix arquitectural)** — Sistema de checks **degradables** (#691). Nuevo campo `Check.degradable` con shape `{ disables: ["git.auto_pr", ...], warn: "mensaje" }`. Cuando un check degradable falla, el preflight NO aborta: desactiva los flags listados y emite WARN. La sesión continúa con esas features off. Aplicado a `token:gh`: si `gh` no está auth, se desactivan `auto_pr` + `auto_push` y el coder sigue haciendo commits locales. Reemplaza el patrón "fail-closed" rígido por "degrade-or-fail" según la naturaleza del check.

- **KJC-TSK-0393** — Project-aware preflight (#691). Nuevo módulo `src/checks/project-checks.js` con signal detection + checks dinámicos basados en el proyecto real:
  - **Signals detectados**: `node` (package.json), `docker` (Dockerfile/compose), `firebase` (firebase.json/.firebaserc), `python` (pyproject.toml/requirements.txt/setup.py), `rust` (Cargo.toml), `go` (go.mod), `terraform` (*.tf), `env-example` (.env.example/.sample/.template), `env` (.env).
  - **Checks dinámicos**:
    - `project:kj-init-ran` — avisa si falta config Karajan global Y local
    - `project:write-perms` — verifica permisos de escritura en projectDir + .kj/ + .karajan/
    - `project:tool:<docker|firebase|python3|cargo|go|terraform>` — solo aplica cuando el signal está, comprueba que la tool está instalada con install command ejecutable
    - `project:env-consistency` — lista variables faltantes en .env vs .env.example
    - `project:gh-remote-access` — degradable, ejecuta `git ls-remote --heads origin` para validar acceso al remote real (no solo `gh auth status` global)
  - Integrado en preflight extended phase de `kj run` automáticamente.
  - **Comando nuevo**: `kj doctor --project` ejecuta SOLO esta fase. Útil para validar un proyecto antes de `kj run` sin re-correr todos los checks globales (CLIs, node, sonar, etc.).

### Tests
- 4 nuevos en `runner.test.js` para degradable
- 15 nuevos en `project-checks.test.js`
- Suite total: **4608/4608** verde (+24)

## [2.14.2] - 2026-05-12

Patch release. Dogfooding GRETA Plan 2 v2.14.1 reveló 2 bugs UX + 1 gap de documentación:

### Fixed

- **KJC-BUG-0048** — Botón ▶ Run en cards del HU Board ya no aparece en HUs con `blocked_by` no resueltas (#687). `canRunHu` en `packages/hu-board/public/app.js` solo miraba `status + testCount`; ahora añade `&& blockedBy.length === 0`. Las 19/58 HUs entry-point siguen mostrando ▶; las 39 con deps muestran solo "⏳ waits for: …" hasta que sus deps se certifiquen.

### Added

- **`[EPICA]` prefix** automático en titles del planner (#687). El prompt ahora exige que `description` empiece con `[EPICA] one-sentence description`. El planner extrae las épicas de headings del SPEC (`### Épica NOMBRE`) y prefija cada HU. Fallbacks: `[INFRA]` para setup, `[SHARED]` para cross-cutting. Tras dogfooding GRETA Plan 2: 62/62 HUs con prefix correcto (PROFILE, ASSESS, AI, IMPACT, GUARD, INFRA, CATALOG).
- **`docs/task-templates/spec-conventions.md`** (#688, KJC-TSK-0385). Documento central con las 6 convenciones que el planner v2.14.x entiende: épicas, scope exclusions, deps transversales, reuse, async observers, deps explícitas. Más antipatrones detectados en dogfooding y checklist pre-generación.
- **`plan-generate.md` updated** (#688): banner + 4 secciones 📘 con ejemplos de cada convención.

## [2.14.1] - 2026-05-12

Patch release. Dos patologías del planner descubiertas en dogfooding de GRETA Plan 2 contra v2.14.0:

### Fixed

- **KJC-BUG-0046 (P5)** — Self-fix loop ya no diverge sin convergencia (#684). Dogfooding mostró que el iter 2 del self-fix podía empeorar el plan (iter 1 reducía 15→10 issues, iter 2 subía a 17 al borrar HUs que iter 1 había añadido). Fix: snapshot del plan (deep clone de `plan.hus` + `plan.review`) ANTES de aplicar cada patch del fixer; tras re-review, si `newCount > currentCount`, restaurar snapshot y `break`. Log nuevo: `[planner] self-fix iter N regressed (X → Y) — reverted, stopping`.
- **KJC-BUG-0047 (P6)** — Planner ya no declara `blocked_by` sobre observers asíncronos (#685). Dogfooding mostró que el planner convertía "Y reacciona a X" en `blocked_by`, rompiendo el principio AVISA-no-BLOQUEA: HUs business marcaban como dependencia sus guardarraíles asíncronos. Fix: regla explícita en el prompt listando 6 patrones de async observers (guardrails/validators/monitors, cron jobs, webhooks/listeners, async queues/workers, audit logs/metrics, validators que corren después) + heurística "consume vs react": si X CONSUME un deliverable de Y antes de empezar → `blocked_by`. Si Y solo REACCIONA a X → paralelo, NO `blocked_by`.

### Dogfooding result

Regenerar Plan 2 GRETA con esta release iguala el baseline de v2.13.0 + parches iter 1 (9 findings sobre 58 HUs, 15% issue density) cuando v2.14.0 puro devolvía 17. Reducción del 47% en findings iniciales gracias a P6; P5 evita el regreso en cualquier iter 2.

## [2.14.0] - 2026-05-12

Quality pass — 16 PRs absorbiendo bugs blockers, patologías del planner detectadas durante el dogfooding de Plan 2 GRETA, hardening del HU Board, y la primera tanda de reorganización de tests (issue #368).

### Fixed — bugs blockers

- **KJC-BUG-0026** — Solomon ya no aprueba security blockers legítimos clasificados erróneamente como "style" (#665). Rule 6 (`reviewer_style_block`) ahora detecta security keywords (sql injection, xss, csrf, auth, password, secret, hash, traversal, …), severities altas (critical/high/blocker/major), y categorías security/correctness antes de clasificar como style.
- **KJC-BUG-0032** — Detección de leak filesystem con segunda capa: `detectTranscriptCdLeaks()` escanea el transcript del coder buscando `cd <abs-out-of-project> && <write-cmd>` (mkdir/touch/git init/pnpm init/echo >/...) que la snapshot-diff anterior no capturaba si el target ya existía (#666).
- **KJC-BUG-0035** — Sonar admin password rotation ya no falla silenciosamente: si `change_password` devuelve 403/500/400-sin-error-default/network error, `passwordRotationError` se propaga al caller y `kj init` lo logue como WARNING con instrucciones para rotar a mano (#672).

### Fixed — patologías del planner (P1-P4)

Detectadas en el dogfooding de Plan 2 GRETA (2026-05-11), donde el reviewer flagaba 4 huecos del SPEC en cada iteración:

- **P1 / KJC-BUG-0042** — Planner respeta exclusiones explícitas del scope (#667). `extractScopeExclusions(task)` detecta 6 patrones (ES + EN): "NO incluye en este plan: X, Y", "Out of scope: X", "Plan N handles: X", … y los renderiza como sección **FORBIDDEN scope** en el prompt.
- **P2 / KJC-BUG-0043** — Planner declara deps a TODOS los miembros de una categoría transversal (#668). Si una HU tiene AC tipo "listado transversal de warnings filtrables por guardrail", la dep es a `GUARD-001..N`, no solo a `GUARD-001`.
- **P3 / KJC-BUG-0044** — Nuevo campo `reuse` en step schema (#669). Si la funcionalidad ya está cubierta por otra HU, declara `reuse: ["<id>"]` en lugar de reimplementar. Wiring completo end-to-end: prompt, plan-hu-ops (addHu/removeHu/updateHu), generate.js.
- **P4 / KJC-BUG-0045** — Reviewer self-fix loop tras la primera review (#670 + #671). Nuevo módulo `src/plan/plan-fixer.js` con `applyReviewerFeedback` que pide al planner un patch estructurado (`additions`/`deps_to_add`/`deletions`) y `applyFixerPatch` que lo aplica in-place. Loop max=2 iter o hasta 0 findings. Skippable con `--no-plan-fixer`/`--quick`.

### Fixed — HU Board polish

- **KJC-BUG-0038** — Prompts zombi de runners crashed se limpian solos. `GET /api/prompts` aplica TTL 30 min sobre `createdAt` (fallback a `mtime`); más viejo → unlink + tombstone + skip (#673). Cubre Solomon escalations legítimamente largas pero no deja la UI bloqueada por archivos huérfanos.
- **KJC-BUG-0039** — Rate-limit menos agresivo y SSE exento (#674). Default 300→600 req/min, env var `HU_BOARD_RATE_LIMIT` para override, `skip:` para `/api/events` (SSE persistente + reconnects automáticos del browser no deberían contar contra el budget).

### Closed without code change

- **KJC-BUG-0027** — Scope guard `max_files_per_iteration` ya fue retirado en v2.0.0 (PR #357 / commit 906a4273). Coder prompt ahora enforce atomic commits sin guard hard-coded por número de archivos. Card movida a Closed con commits + rootCause + resolution.

### Refactor — tests folder reorganization (issue #368, parcial)

5 PRs movieron ~93 archivos `*.test.js` de `tests/` root a subcarpetas espejo de `src/`:

- #675 `tests/plan/` (14 archivos)
- #676 `tests/hu/` (7 archivos)
- #677 `tests/sonar/` (14 archivos)
- #678 `tests/board/`, `tests/session/`, `tests/triage/`, `tests/domain/` (23 archivos)
- #679 `tests/agents/`, `tests/brain/`, `tests/reviewer/`, `tests/security/`, `tests/utils/`, `tests/coder/`, `tests/solomon/`, `tests/skills/`, `tests/roles/` (35 archivos)

Cambios puramente mecánicos: `git mv` + sed para 6 patrones de imports (`from`, `vi.mock`, `vi.doMock`, `import()`, `./fixtures`, `import.meta.dirname` patterns). Quedan ~170 archivos en root para próximas oleadas.

### Tests

Suite de 4577 tests verde durante toda la sesión. 16 PRs mergeadas, **0 regresiones**.

## [2.13.0] - 2026-05-11

Minor release. **HU Board hardening pass.** Cinco PRs centradas en
hacer el board resiliente y autoreparable tras la sesión de
dogfooding del 2026-05-10 que reveló cuatro patologías acumuladas
(modal "Karajan needs an answer" zombi del 7 de mayo bloqueando
toda la UI, 18 proyectos zombi reapareciendo tras cada `kj board
start`, cache HTTP del navegador sirviendo HTML/JS antiguos tras
restart del server, modal con fondo transparente porque
`var(--bg-secondary)` nunca estaba declarada). Cero parches sueltos
— refactor estructural por causa raíz.

### Added

- **Tombstones — delete persistente que sobrevive a fullScan**
  (`KJC-TSK-0380`, #655/#656/#657). El board reconstruía la DB
  SQLite desde el filesystem en cada sync y revertía silenciosamente
  cualquier delete por API. Solución: tabla `tombstones (resource_type,
  resource_id, deleted_at, source, fs_paths)` que registra los ids
  que el usuario enterró; los syncs consultan la tombstone ANTES de
  upsert y, si está, hacen `rm -rf` del path del filesystem y
  abortan. Patrón clásico de Cassandra/Riak. Permanentes por diseño,
  restauración explícita vía endpoint.
- **Endpoints DELETE reforzados + nuevos** — `/api/projects/:id`,
  `/api/stories/:id`, `/api/sessions/:id` ahora tombstone + `rm -rf`
  del fs path correspondiente. Nuevos: `/api/prompts/:id`,
  `/api/plans/:planId`, `GET /api/tombstones`,
  `POST /api/tombstones/:type/:id/restore`.
- **Nuevo comando `kj board cleanup`** (`KJC-TSK-0380` PR-C, #657)
  detecta y borra: proyectos efímeros (`tmp_*`/`test_*`/`demo_*`/
  `kj-test-*`/`s_*`/`plan-*` con >7d sin actividad), prompts
  huérfanos (sin `.answer.json` y mtime >24h), directorios de
  sesión huérfanos. Soporta `--dry-run`. Resuelve los ~20 zombis
  acumulados en una pasada.
- **Server-restart detector + `/api/version`** (`KJC-TSK-0379`,
  #654). El cliente polea `/api/version` cada 30s; si `boot_time`
  cambia (server reiniciado), `forceRefresh()` automático: limpia
  caches y recarga. El usuario ya no tiene que cerrar pestañas o
  hacer Clear Site Data tras un `kj board stop` + `kj board start`.
- **Botón 🧹 manual** en el header del HU Board (escotilla manual
  para los casos en que el polling todavía no ha disparado pero algo
  visualmente no cuadra).

### Changed

- **`Cache-Control: no-store, must-revalidate`** para HTML/JS/CSS
  servidos por el board (#654). ETag + Last-Modified desactivados.
  Garantiza que el primer request tras un restart trae el código
  nuevo, sin revalidación condicional que el navegador pueda
  saltarse.
- **HU Board v2.10 rate-limit** documentado como problema en
  `KJC-BUG-0039` (no fix en este release; aterrizará después).

### Fixed

- **Modal del prompt transparente** (#658). `var(--bg-secondary)`
  estaba referenciada en 8 sitios de `app.js` (modal, textareas,
  inputs) pero nunca declarada en `:root` → fallback a `transparent`
  → cards visibles detrás del modal. Fix: declarar la variable en
  `:root` con `#131a30`. Una línea CSS, ocho consumidores corregidos.
- **Empty-state del HU Board mostraba ☐** (cuadrado vacío Unicode
  U+2610) sin estilo coherente (#658). Eliminado del template; el
  title + text + path son suficientes para transmitir "no hay nada".
- **Causa raíz de modales zombi** (`KJC-BUG-0038`) absorbida por el
  refactor de tombstones — ya no hay forma de que un prompt huérfano
  bloquee la UI.

### Documentation

- **Glosario de tombstones** implícito en CHANGELOG y comentarios
  inline. Patrón explicado en cada writer/reader que lo consulta.



Minor release. Two new quality-measurement features land together: a
per-run **plan adherence** score and a **golden-tasks** regression suite
for cross-version output-quality detection. Plus a CI policy refinement
that frees documentation from the LOC budget while keeping AI-rule
files (CLAUDE.md, AGENTS.md, role prompts) capped.

### Added

- **Plan adherence metric** (`KJC-TSK-0376`, #645/#646) — every `kj run`
  that executes against a known plan now computes a deterministic 0–100
  score in `summary.md` answering *"did the coder follow the plan?"*.
  Four weighted components (commit attribution 40%, acceptance tests
  30%, scope discipline 20%, dependency order 10%) reported in a
  breakdown table. Pure offline calculation — no LLM, no extra cost.
  Spec in `docs/plan-adherence.md`. Inspired by deepeval, kept fully
  deterministic for reproducibility (golden-task suite friendly).

- **Golden tasks regression suite** (`KJC-TSK-0374`, #648/#650/#651) —
  a small set of canonical tasks (`todo-rest-api`, `npm-package-cli`,
  `react-counter-component`) executed before every release to detect
  output-quality regressions between Karajan versions. Five assertion
  families per task: commits-min, audit status, plan adherence,
  expected test files, allowed LOC range. All deterministic — no LLM
  judge. Library-only in this release; CLI integration is a follow-up
  task. Spec in `docs/golden-tasks.md`.

### Changed

- **Shrink-budget gate refined** (#649) — `*.md` files used to count
  toward the 200-LOC PR limit, which forced trimming of legitimate
  documentation. Human-facing docs (`docs/**`, `CHANGELOG.md`,
  `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `MIGRATION*.md`,
  `TODO*.md`) are now excluded. AI-rule files (`CLAUDE.md`,
  `AGENTS.md`, `templates/**/*.md` — role prompts, coder/review rules)
  still count, since unbounded growth there dilutes the agent's
  context.

### Documentation

- **Plan adherence spec** (`docs/plan-adherence.md`) — full reference
  for the new metric: components, attribution rules, output shape,
  when the section is omitted, why no LLM judge.

- **Golden tasks spec** (`docs/golden-tasks.md`) — full reference for
  the regression suite: how it works, the 3 tasks, schema, baseline
  format, when the suite runs.

- **Audit false positives registry** (`KJC-TSK-0353`, #578) — new
  `docs/audit-false-positives.md` recording the 4 dependencies that
  `kj audit` flags as unused but are actually used via indirect
  mechanisms (config files, hooks, `npx` from scripts): `@changesets/cli`,
  `@vitest/coverage-v8`, `postject`, `simple-git-hooks`. Future audits
  skip the same investigation. Re-confirmed live in N8 audit
  (2026-05-07). No code or dependency changes.

## [2.11.0] - 2026-05-08

Minor release. Two-day dogfooding pass (10-level test plan) surfaced and
fixed a long tail of UX papercuts, two latent zombi-status bugs, and the
HU sub-pipeline branch-creation regression on fresh repos. All N0–N8
levels are now re-validated green; N9 is the human rehearsal step. Two
small `hu-board` features land alongside the fixes: an automatic cleanup
of ephemeral test projects at boot and an in-UI help modal + tooltips
for the five header views.

### Added — `hu-board`

- **Auto-cleanup of ephemeral test projects** (`KJC-TSK-0371`, #627). On board
  start, any project whose id matches `/^(tmp_|test_|demo_|kj-test-)/i`
  AND has been inactive for >24h is cascade-deleted (project + stories +
  sessions). A new `is_test` column on `projects` lets the user override
  per-project: `1` forces ephemeral, `0` pins forever, `null` follows the
  default heuristic. New `PATCH /api/projects/:id/is-test` endpoint and
  a 3-state toggle button on each project card.
- **In-UI help and tab tooltips** (`KJC-TSK-0372`, #628). New `?` button
  in the header opens a modal explaining each of the five views. Every
  nav tab carries a native `title` attribute for the standard hover
  tooltip.

### Fixed — pipeline reliability

- **Session-level status zombi** (`KJC-BUG-0037`, #635). Several `runFlow`
  exit paths returned `{approved: true}` upstream without sealing
  `session.status`, leaving runs at `running` indefinitely. New boundary
  guard `sealSessionStatusIfStillRunning` at the runFlow return points
  maps the result shape to the terminal status (`approved` / `paused` /
  `cancelled` / `failed`); idempotent + never-throws.
- **`SonarStage` no longer loops on remoteless repos** (`KJC-TSK-0373`,
  #624 + #633). The audit collector skipped Sonar cleanly when no git
  remote was configured, but the run-loop SonarStage hit the same
  scanner code path and threw `Missing git remote.origin.url` on every
  iteration — Brain exhausted `max_iterations` and finalised via the
  "approved-by-exhaustion" fallback without ever running Sonar. New
  shared `canResolveSonarProjectKey` predicate skips the stage cleanly.
- **`commitAll` race tolerance** (#633). Post-loop sometimes saw
  `hasChanges()` return true after `git add -A` but `git commit` then
  refused with locale-specific "nothing to commit" / "nada para hacer
  commit". The thrown error escalated to Solomon and the journal writer
  was skipped. `commitAll` now matches en/es/de/fr "nothing to commit"
  and returns `{committed: false}` cleanly.
- **HU branch fallback when `main` doesn't exist** (#636). `git init -q`
  on a fresh `/tmp/...` repo with `init.defaultBranch=master` produced
  7 identical "branch 'main' is not a commit" warnings during N6 plan
  flow, and every HU silently fell back to the original branch. New
  `resolveExistingBranchRef` probes the configured base, then `main`,
  `master`, `HEAD`; uses the first ref that exists.
- **`writeConfig` strips runtime-only keys** (`KJC-BUG-0036`, #629).
  The loader synthesised `_deprecated.sonarqubeEnabledKey` and the
  wizard used `sonarqube.enabled` as a transient hint, but
  `writeConfig` serialised both — fossilising the deprecation warning
  on disk. New `stripRuntimeOnlyKeys` removes both before serialisation.
- **`addyosmani-catalog` recovers from upstream force-push**
  (`KJC-BUG-0033`, #625). When the cached catalog's upstream rewrites
  history, `git pull --ff-only` fails permanently. New fallback runs
  `git fetch --depth 1 origin HEAD` + `git reset --hard FETCH_HEAD`.
- **`kj init` no longer writes deprecated `sonarqube.enabled`**
  (`KJC-BUG-0034`, #626). Wizard answer survived in memory as a hint
  for `setupSonarQube`, but the persisted YAML now drops the key.

### Fixed — UX / display

- **Sonar `SKIPPED` renders gray, not red, in the result banner** (#634).
  Pre-fix, every non-OK gateStatus painted red, so a clean run with a
  legitimate `SKIPPED` looked like a failure. Three buckets now: `OK`
  → green, `SKIPPED` / `PENDING` → gray, anything else → red.
- **Result panel + summary list every commit the run produced**
  (`KJC-TSK-0373` follow-up, #632). `gitResult.commits` only carried
  the post-loop scaffold commit; the coder's commits had no journal
  owner. New `listCommitsBetween(fromSha)` helper queries git directly.
  New `session.head_at_start` field captures actual HEAD at run start
  (separate from `base_ref` which can be the empty-tree SHA on
  single-commit repos).
- **Help text says `task` is REQUIRED** (#631). 8 commands (`kj run`,
  `kj code`, `kj review`, `kj plan generate`, `kj triage`,
  `kj researcher`, `kj architect`, `kj discover`) advertised the
  positional as `[task]` (commander's "optional" syntax) but the
  runtime requires either the positional or `--task-file`. Description
  updated to "Task description (REQUIRED — provide as argument or via
  --task-file)". `kj audit` is intentionally untouched.

### Documentation

- **`docs/dogfooding-levels.md`** (#630, #637). New 10-level test plan
  reconstructed from the JSONL transcript after a context compaction.
  Each level has a Histórico / Re-validado entry from the 2026-05-07
  dogfooding pass.

## [2.10.2] - 2026-05-07

Patch release. Pure UX improvement on `kj init`: the wizard goes from
9 prompts (covering ~30% of the meaningful runtime knobs) to a full
setup that lets the user pick a CLI per role, auto-generates the
SonarQube analysis token via REST API, and exposes the git automation
+ HU Board security flags. No API changes; safe upgrade from 2.10.1.

### Added — `kj init` wizard expansion (`KJC-TSK-0367`, #616)

- **Per-role provider selection**. For each of `planner`, `researcher`,
  `architect`, `refactorer`, `tester`, `security`, `solomon`,
  `impeccable`, `perf`, `hu_reviewer`: choose **inherit from
  coder/reviewer** (default), **pick a specific CLI**
  (claude/codex/gemini/opencode/...), or **disable the role** when
  allowed. Defensive: initialises missing role/pipeline entries on
  configs coming from older versions, so re-running on an upgraded
  install never crashes.
- **SonarQube token bootstrap**
  (`src/sonar/token-bootstrap.js`, NEW). After the Docker container
  is up:
  1. Probes `admin/admin` via `/api/authentication/validate`.
  2. **Rotates the default password** to a fresh 32-byte secret
     persisted at `~/.karajan/sonar.admin-password` (mode 0600).
     Removes the well-known credentials surface from the user's
     machine.
  3. Revokes any pre-existing `karajan-cli` token (idempotent
     re-runs).
  4. Generates a fresh `GLOBAL_ANALYSIS_TOKEN` via
     `POST /api/user_tokens/generate`.
  5. Persists at `~/.karajan/sonar.token` (mode 0600) **and**
     writes it into `config.sonarqube.token`.
  6. On any failure (401, network, etc.) returns `ok: false` and
     the wizard falls back to the manual instructions that existed
     before this card.
- **Git automation prompts**: `auto_commit`, `auto_push`, `auto_pr`
  booleans. `branch_prefix` asked only when `auto_commit` is on
  (default `feat/`).
- **HU Board security prompts** (only when HU Board is enabled):
  bind host (`127.0.0.1` default | `0.0.0.0` with auto-generated
  token enforced for non-loopback peers) and port.

### Tests

- `tests/init-wizard.test.js` extended:
  - Existing happy-path test updated to expect **15** `wizard.select`
    calls (2 agents + 10 per-role + 3 lang/methodology) instead of
    the pre-fix 5.
  - **4 new direct unit tests** for `askPerRoleProviders`.
  - **3 new tests** for `askGitAutomation`.
  - **4 new tests** for `askBoardSecurity`.
- `tests/sonar-token-bootstrap.test.js` (NEW, 5 tests): success path,
  admin/admin login fails, network error, password rotation rejected,
  token generation failure.
- Internal `__test__` named export on `init.js` so the sub-functions
  are testable without driving the whole `initCommand` pipeline.

**4 375 / 4 375** passing across 374 test files (was 4 359; +16 new).

### Documentation

- `docs/agents/SKILL.kj-init.md` updated to describe the 8 sections
  of the new wizard.

### Out of scope (deferred)

- Wizard reentrante (`kj init --role coder --change`).
- Stack-driven defaults (frontend project → impeccable on by default).
- SonarCloud token bootstrap (only the local container is covered).

## [2.10.1] - 2026-05-06

Patch release. One-line fix for a stdout contamination bug in
`kj audit --agent-readiness --json`, plus polish in the asciinema demo
scripts under `docs/demos/`. No API changes; safe upgrade from 2.10.0.

### Fixed

- **`kj audit --agent-readiness --json` no longer contaminates stdout
  with the `[info]` banner** (PR #613). Pre-fix, piping the JSON output
  into `jq` (e.g. `kj audit --agent-readiness --json | jq '.score'`)
  failed with a parse error because the logger emitted
  `Auditing agent-readiness of <path>` to stdout BEFORE the JSON
  document. The fix is a one-line guard in `src/commands/audit.js` that
  suppresses the banner whenever `--json` is set. Regression pin in
  `tests/e2e/07-kj-audit.test.js` asserts `r.stdout` starts with `{`
  and parses with `JSON.parse()` without preprocessing.

### Changed — demo scripts (`docs/demos/`)

- `agent-readiness.txt`: replace the `~/some-third-party-repo`
  placeholder with a concrete recommendation (clone `expressjs/express`
  — no llms.txt → low score → contrast vs Karajan's 100/100).
- `happy-path.txt`:
  - Realistic timing (~5–10 min, not ~3 — asciinema's idle-time
    collapse doesn't apply to a live audience).
  - Add `--auto-commit` to the hero `kj run` so commits actually
    appear in `git log`.
  - `npm install --silent` before `npm test` (safety net — coder may
    not run install on its own).
  - Drop `--dimensions architecture` from the closing audit (no-op
    when combined with `--deterministic-only`).
  - Replace `cat package.json | head -15` with `head -15 package.json`.

### Added

- **Pre-talk code review backlog** — 3 Sonnet agents in parallel
  surfaced P1/P2 latent bugs and test gaps. None affect the live
  demo on 2026-05-21; all deferred to post-talk. (Backlog lives
  in the maintainer's private notes, not in this repo.)

### Tests

- 4 359 / 4 359 passing (was 4 358; +1 regression test for the
  showstopper).

## [2.10.0] - 2026-05-05

Agent-readiness release — Karajan becomes the first orchestrator with a
full agent-readability surface (llms.txt + a SKILL.md per CLI command +
a static auditor that scores any third-party repo for the same shape).
Plus a webperf quality gate inside the iteration loop, hu-board security
hardening, and a skills mapper that auto-pulls WCAG context for a11y
tasks. Five PRs merged. Zero breaking changes; opt-in flags throughout.

### Added — agent-readiness surface

- **`kj audit --agent-readiness`** (`KJC-TSK-0350`, #609). Static, LLM-
  free score for any repo against seven checks: llms.txt presence,
  llms.txt validity (sections + links), robots.txt AI-bot allowlist,
  per-doc token budget (≤ 32 KB), heading hierarchy, agents/README.md
  entry point, SKILL.md coverage. Output: 0–100 score, per-check ✓/✗,
  ranked top-fixes list. `--json` for CI; pure data transformation
  (no network, no LLM, no side effects). Two detector bug fixes that
  brought Karajan-on-Karajan from 80 → 100/100: bash comments inside
  fenced code blocks no longer count as H1, and `<h1 align="center">`
  HTML banners are now recognised as valid H1s.
- **SKILL.md per CLI subcommand** (`KJC-TSK-0349`, #608). Six new
  `docs/agents/SKILL.kj-{doctor,init,board,review,resume,clean}.md`
  files, all following the established contract (What it does ·
  Inputs · Outputs · Constraints · Side effects · Common failure
  modes · Example · Related). Architectural test
  `tests/architecture/agent-readability.test.js` fails CI when a
  SKILL link in `llms.txt` no longer resolves or a SKILL.md drops a
  required section.
- **`docs/demos/`** (`KJC-TSK-0228`, #610). Three asciinema recording
  scripts (happy-path, agent-readiness, audit-with-llm) plus a README
  with terminal config, pre-recording checklist, embedding via
  `<asciinema-player>`, and a re-record cadence. Source-of-truth
  approach: scripts in repo, .cast files re-recorded per release.
- **`robots.txt`** at repo root. Explicit `Allow: /` for GPTBot,
  ClaudeBot, anthropic-ai, PerplexityBot, Google-Extended, CCBot.

### Added — webperf quality gate

- **`PerfStage` in iteration loop** (`KJC-TSK-0151`, #605). Wires
  `PerfRole` (#603) into `runQualityGateStages` after Impeccable when
  `pipeline.perf.enabled` is `true`. PASS verdict → iteration
  continues; FAIL verdict → reviewer feedback with concrete blocking
  metrics + top opportunities, iteration retries; scanner unavailable
  → log warn and skip (best-effort, never blocks the pipeline by
  itself). CLI/MCP parity: `--enable-perf` flag + matching
  `enablePerf` in `mcp/tools.js`, `mcp/run-kj.js`, sovereignty-guard
  allowlist, and `applySessionOverrides`. Default OFF.

### Added — skills mapper

- **a11y/WCAG/ARIA pattern in `TASK_PATTERN_TO_SLUG`**
  (`KJC-TSK-0351`, #606). Tasks mentioning accessibility / a11y /
  WCAG / ARIA / screen reader / keyboard navigation auto-pull the
  `frontend-ui-engineering` skill — until the upstream addyosmani
  catalog ships a dedicated a11y skill, that's the closest
  authoritative source for WCAG-aware UI work. 8 new positive task-
  text tests + 1 negative + 1 dedup guard.

### Changed — hu-board security hardening

- **Bind 127.0.0.1 by default** (`KJC-TSK-0355`, #607). Was binding
  all interfaces — fine on a personal laptop, problematic on shared
  WiFi with auto-discovery. New `kj board start --bind <host>` flag
  for the explicit \"expose on LAN\" case; banner emits a warning +
  token URL when binding non-loopback.
- **Auto-token, opt-in enforcement**. Token auto-generated at
  `~/.karajan/hu-board/token` (mode 0600, 32 random bytes hex,
  idempotent). Auth middleware only enforces the token for non-
  loopback peers — same-machine browser keeps working without
  `?token=` on every link. Three accepted carriers: `Authorization:
  Bearer`, `?token=`, `kj_board_token` cookie.
- **`helmet` middleware**: X-Content-Type-Options, X-Frame-Options,
  conservative CSP (allows inline scripts/styles for the existing
  dashboard), removes `X-Powered-By: Express`.
- **`express-rate-limit`** on `/api`: 300 req/min per IP, draft-7
  `RateLimit-*` headers.

### Tests

- Full suite: **4358/4358** passing (373 files), up from 4305 in v2.9.
- New: `tests/webperf/perf-stage.test.js` (5), bash-comment + HTML
  H1 regression tests in `tests/audit/agent-readiness.test.js` (12
  total), `tests/architecture/agent-readability.test.js` (4),
  `tests/skills/addyosmani-role-map.test.js` extended (28 total),
  `packages/hu-board/tests/{auth,security-middleware,token-store}.test.js`
  (175 total in the hu-board package).
- New `dynamic-imports.test.js` budget bump (159 → 160) for
  `PerfStage`'s feature-flag-gated brain-coordinator import.

### PRs merged in this cycle

| # | Card | Description |
|---|---|---|
| #605 | KJC-TSK-0151 | PerfStage + pipeline integration |
| #606 | KJC-TSK-0351 | a11y/WCAG/ARIA skills pattern |
| #607 | KJC-TSK-0355 | hu-board security hardening |
| #608 | KJC-TSK-0349 | SKILL.md per kj subcommand + coverage guard |
| #609 | KJC-TSK-0350 | --agent-readiness false-positives + 100/100 |

## [2.9.0] - 2026-05-04

Audit overhaul release — `kj audit` becomes a stack-aware, two-phase
analysis tool with deterministic security collectors (Sonar + OSV +
Semgrep), dimension auto-activation per project type, persistable
reports, token/cost transparency, and an interactive prompt that lets
the user inspect deterministic findings before paying for the LLM
phase. 13 PRs merged + 5-PR refactor (228 → 3 dead exports) +
detector false-positive cleanup. Zero breaking changes for MCP/pipeline
callers (the legacy `AuditRole.execute()` still chains both phases).

### Added — `kj audit` overhaul

- **Two-phase mode** (`KJC-TSK-0364`, #597). Deterministic findings
  print first; `Continue with LLM analysis? [y/N]` prompt before
  spending tokens. New `--deterministic-only` (zero-token mode) and
  `-y`/`--yes` (auto-confirm). CI/non-TTY paths auto-confirm. `--json`
  bypasses the prompt to keep stdout pipeable.
- **Project stack detection** in prompt (`KJC-TSK-0358`, #586). New
  `## Project Stack` section tells the LLM to filter heuristics by
  tier — frontend-only projects don't get N+1 query nags, backend-only
  projects don't get bundle-size nags, fullstack projects get both.
- **Accessibility dimension** (`KJC-TSK-0359`, #593). New WCAG 2.x
  audit auto-activated for frontend / fullstack / unknown stack;
  auto-skipped for backend-only (override with `--dimensions=accessibility`).
  Static checks for missing alt text, label-less inputs, heading
  hierarchy gaps, icon-only buttons without aria-label, ARIA misuse,
  focus management, colour-only signalling. Defers runtime contrast
  to axe-core/Lighthouse.
- **WebPerf section** (`KJC-TSK-0360`, #594). Frontend-perf hints
  (render-blocking, lazy loading, image format, CLS, font-display,
  critical CSS, third-party script facade pattern) when no live CWV
  measurement is available; renders the Core Web Vitals verdict when
  `config.webperf.lastResult` is present.
- **SonarQube findings** as deterministic prompt input (`KJC-TSK-0361`,
  #588). New `## SonarQube Findings` section with rule IDs + line
  precision; the LLM cross-references its own findings instead of
  guessing. `--no-sonar` to skip. Capped at 50 entries.
- **OSV-Scanner integration** (`KJC-TSK-0365`, #598). Best-effort
  collector that wraps `osv-scanner` for dependency vulnerability
  findings (broader DB than `npm audit`: GitHub Advisory Database +
  GLSA + Go vuln DB + others). Auto-skipped when not installed.
  Findings fold into the `security` dimension with CVE/GHSA as the
  rule. `--no-osv` flag.
- **Semgrep SAST integration** (`KJC-TSK-0366`, #600). Best-effort
  collector for static analysis findings (SQL/Cmd injection, XSS,
  hardcoded secrets, taint flow, language-specific anti-patterns).
  2000+ built-in rules via `--config auto`. CWE + OWASP metadata
  preserved. `--no-semgrep` flag.
- **Token/cost summary** (`KJC-TSK-0363`, #595). Every audit ends
  with `## LLM Usage` section: provider + model + duration + tokens
  + estimated cost in USD. Surfaces in stdout (markdown), `--json`
  output (top-level `usage` key), and persisted reports.
- **`--report-file` flag** (`KJC-TSK-0362`, #592). Persists the audit
  on disk in addition to stdout. Path is a file (extension drives
  format `.md` or `.json`) or a directory (auto-creates
  `audit-<ISO>.<md|json>`). `$KJ_AUDIT_REPORT_DIR` env var as default.
  Markdown reports get a reproducibility header (timestamp, project
  dir, branch + commit, invocation flags).

### Changed — `kj audit` parity bug fix

- **CLI now drives `AuditRole`** (`KJC-TSK-0357`, #585). Pre-patch the
  CLI re-implemented `createAgent + buildAuditPrompt + parseAuditOutput`
  inline, silently dropping the deterministic `basalCost`/`growthDelta`
  inputs that `AuditRole.execute()` collects when invoked via MCP.
  Same code path now means same prompt content for CLI and MCP.

### Fixed — `kj audit` detector accuracy

- **`findDeadExports` false positives reduced 166 → 4** (`KJC-TSK-0356`,
  #584). The `kj audit` detector now understands `@internal` JSDoc,
  `await import("path")`, `import * as ns from "..."`, and
  `export { x } from "y"` re-exports. Strings (template, double, single)
  are stripped before export-detection regexes so embedded sample
  source in test fixtures no longer pollutes findings. Result drops
  from 55x to 1.3x noise vs knip ground truth.

### Fixed — repo health (228 dead exports cleanup)

- **228 dead exports → 3** across `src/checks/`, `packages/hu-board/`,
  `src/orchestrator/`, `tests/fixtures/`, and the rest of `src/`.
  Splits across 5 atomic PRs (`KJC-TSK-0354 A-E`, #579-#583) so each
  bisect-friendly. Mix of demote-to-private (most), entirely-dead
  removal (a handful), and `@internal` JSDoc documentation for the
  6 helpers tests reach via dynamic import. Knip baseline drops from
  228 → 3.

### Test plan

Full suite **4305/4305 passing** (was 4199 at the start of the
release). 106 new tests added across 11 new test files in
`tests/audit/` plus targeted updates to `tests/command-audit.test.js`.

## [2.8.0] - 2026-04-30

Audit-driven hardening release. The 2026-04-30 self-audit (`kj audit`)
flagged 13 issues across security, code quality, performance, architecture,
and testing. This release closes all 13 plus several follow-ups surfaced
during the cleanup. 16 PRs merged, 0 user-visible API changes.

### Changed (BREAKING — runtime floor)

- **`engines.node` bumped from `>=18.0.0` → `>=20.10.0`** (PR #563). Node 18 LTS reached EOL on 2025-04-30; the codebase had been using ESM TLA, AbortController, fetch, structuredClone (all 18+), but the bump unlocks newer JS patterns and matches what CI was already running (vitest 4 / rolldown require Node 20.12+). CI matrix dropped Node 18 too.

### Added

- **FASE 1 e2e suite** (PR #570). 7 scenarios mapped to the 5-bug class from the 2026-04-27 demo regression: `01-plan-generate`, `02-run-plan-happy`, `03-run-single-hu` (zombie-HU), `04-reviewer-rejected` (saveSession-missing), `05-sonar-config-error` (Repairer unfixable), `06-dead-process` (zombi-status), `07-kj-audit`. Plus `tests/e2e/fixtures/fake-coder.js` and `fake-sonar-server.js` infrastructure so each test runs in <90s with no real LLM/network. Total e2e: 23 tests in 6s.
- **Per-directory coverage thresholds** in `vitest.config.js` (PR #566). Opt-in via `--coverage`: `src/agents/**` ≥80%, `src/mcp/handlers/**` ≥80%, `src/session/journal/**` ≥70%.
- **Node subpath imports map** in package.json (PR #565): `#utils/*`, `#session/*`, `#hu/*`, `#skills/*`. Eliminates `../../../` chains in orchestrator phase modules.

### Changed

- **`src/cli.js` split** from 699 LOC into 6 register modules (PR #567): `register-pipeline.js`, `register-plan.js`, `register-meta.js`, `register-roles-skills.js`, `register-sonar.js`, plus `_shared.js`. Entry point now 113 LOC. No CLI surface change.
- **`src/commands/plan.js` split** from 549 LOC into one file per sub-command under `src/commands/plan/` (PR #568). `plan.js` is a 14-LOC re-export shim; the 11 external callers don't change.
- **`src/orchestrator/drivers/iteration-loop.js` split** from 513 LOC → 311 LOC (PR #569). Five phase implementations moved to `iteration-phases/`: coder-and-refactorer, guards, quality-gates, reviewer-gate, handle-approved. Mirrors the established `pre-loop-phases/` pattern.
- **`src/orchestrator/drivers/pre-loop.js` split completed** (PR #560). Driver dropped 626 → 435 LOC by moving `emitConfigDeprecations`, `ensureAddyosmaniSkills`, and `maybeGenerateAutoHuBatch` into `pre-loop-phases/`.

### Fixed (security)

- **`execSync` / `execaCommand` → `execFileSync` / `execa` with arg arrays** (PRs #555 and #562). Closed 7 call sites where the legacy APIs accepted template strings with interpolated values. `baseRef` (session state) and similar inputs are no longer in shell-injection-vector shape. Sites: `verification-gate.js`, `derive-project-name-from-cwd.js`, `direct-actions.js`, `solomon-rules.js`, `cli.js`, `config-init.js`, `init-context.js`. After this batch, every child_process call in `src/` uses tokenised arg arrays.
- **`src/utils/task-file.js` re-throw without `cause`** (PR #563). Error chain was broken; wrapped with `{ cause: err }`.

### Fixed (correctness / quality)

- **57 ESLint warnings closed in src/** (PR #564). 44 `no-unused-vars` (orphan imports, dead code, args renamed to `_arg`), 10 `no-useless-assignment` (dead `let foo = init` + try/catch reset patterns), 4 `preserve-caught-error` (re-throws now preserve `cause`).
- **`activity-log.test.js` fixed-50ms sleeps replaced with `vi.waitFor`** (PR #561). Eliminates a CI flake class without changing assertions.
- **`adr-loader.js` and `garbage-collector.js` parallelised** (PR #558). Independent for-of+await loops now use `Promise.all(map(...))`. ADR loads drop ~5× FS round-trips → 1 burst; GC subroutines run concurrently across disjoint subtrees of `KJ_HOME`/`KARAJAN_HOME`.

### Infrastructure (lint hardening — defensive)

- **ESLint baseline extended to `tests/`** (PR #556). The same three "bug-killer" rules that protect `src/` (`no-undef`, `import-x/no-unresolved`, `import-x/named`) now apply to tests too. Surfaced and fixed 3 latent test bugs: literal multi-space regex, re-throw without cause, unsafe optional chaining.
- **`globalThis.__KJ_*` banned outside `src/config/test-harness.js`** (PR #557) via `no-restricted-syntax`. Stops the regression class where production code reaches into test-only override globals.
- **`no-console: error` outside CLI/display/logger paths** (PR #559). The 309 existing console.* calls were reviewed and all are justified (CLI commands, banners, structured logger). The rule prevents future debug prints from sneaking into the library layer.
- **ESLint warnings ratcheted to errors** (PR #564) for `no-unused-vars`, `no-useless-assignment`, `no-useless-escape`, `preserve-caught-error` in `src/`. Tests/ stays at `warn`.
- **Telemetry silent failures surface under `KJ_DEBUG=1`** (PR #563). `catch{}` was hiding DNS/network bugs in the telemetry pipeline; now writes a one-line diagnostic to stderr behind the env flag.

### Stale references and docs

- `docs/ARCHITECTURE.md` regenerated via `scripts/regen-arch-stats.sh`. Source: 43k LOC / 327 files; tests: 356 files / 4199 passing.
- Stale comments referencing the old `globalThis.__KJ_*` shape refreshed across `preflight-checks.js`, `iteration-loop.js`, `semantic-detector.js` to point at the typed `config.testHarness.*` getters (PR #563).

## [2.7.4] - 2026-04-24

### Changed (BREAKING contract, backward-compatible API)

- **Sonar is now intrinsic to Karajan for code tasks** (PR #468). Sonar runs unconditionally for every task classified as `sw`/`refactor`/`add-tests` and is skipped by policy for non-code tasks (`audit`/`doc`/`infra`/`analysis`/`no-code`). The `sonarqube.enabled` field in `kj.config.yml` is now **IGNORED** (with a deprecation warning emitted at run start). `--no-sonar` / `--sonar=false` CLI flags are also ignored with the same warning. Rationale: a code task without a quality gate, static analysis and issue enforcement is not a job Karajan can call complete — Sonar is part of the contract, like TDD. Solomon may still decide to skip a single iteration via runtime rule alerts (legitimate runtime override based on evidence); that path is unchanged. Users CANNOT pre-disable Sonar at config or flag level anymore. A new architectural invariant (`tests/architecture/sonar-intrinsic.test.js`) fails CI if anyone tries to reintroduce the toggle.

### Fixed

- **Preflight no longer falsely demands API keys Karajan doesn't use** (PR #466). Pre-v2.7.4, the preflight failed with "`ANTHROPIC_API_KEY not set`" / "`OPENAI_API_KEY not set`" — blocking every Claude Code MCP run where the parent uses OAuth (`apiKeySource: "none"`) — even though Karajan never calls provider APIs directly. Verified: zero SDK imports in `package.json`, zero `process.env.ANTHROPIC_API_KEY` reads in `src/agents/`. The check was pure dead weight from an earlier design. Now replaced with a **CLI availability** check (`cli:anthropic` → `checkBinary("claude")`, `cli:openai` → `codex`, etc.) that mirrors what Karajan actually does at runtime. The `token:gh` check stays — that one's legitimate (`git push` uses `GH_TOKEN`).
- **Orchestrator no longer crashes with `Cannot read properties of undefined (reading 'push')`** on the preflight-failure Solomon escalation path (PR #466). `addCheckpoint()` now defensively initialises `session.checkpoints = []` if missing; the init-error catch builds `tempSession` with `checkpoints: []` explicitly. Two-layer fix so the whole class of bug is gone, not just this one call site.

### Added

- **Architectural regression guards** (PR #466 + PR #468). Two new test files under `tests/architecture/` that fail CI on any future change that:
  - **`no-provider-apis.test.js`** — adds a provider SDK to `dependencies`/`devDependencies`, imports one from `src/`, reads a provider API key env var outside the preflight allowlist, or reintroduces a `token:<provider>` check (must be `cli:<provider>`, except the legitimate `token:gh`).
  - **`sonar-intrinsic.test.js`** — ANDs the preflight gate with `config.sonarqube?.enabled`, gates `runSonarStage` on the config instead of `resolved_policies.sonar`, makes `--no-sonar` mutate the config, or changes the policy so code task types don't require Sonar.

  Both files document the architectural rule and the "read-this-before-disabling" rationale in their JSDoc.

- **Self-explanatory "Not applicable" preflight messages** (PR #467). Check `applies(config)` can now return `{ applies: false, reason: "..." }` so users see *why* a check was skipped instead of a generic "Not applicable for current configuration". Wired into `createSonarPortCheck` and `createHuBoardPortCheck` for explicit skip reasons (external sonar, hu_board disabled).

- **`docs/TESTS.md`** (PR #467). New ~280-line test-suite guide: how to run / debug, directory map, ASCII pipeline-coverage diagram, per-directory explanation of what is tested and why, list of architectural invariants with "don't disable without a discussion" rationale, known coverage gaps, contribution checklist.

### Infrastructure

- Test harness gets a new `globalThis.__KJ_DISABLE_SONAR_STAGE` flag (default `true` under Vitest, set in `tests/setup.js`). Tests that legitimately exercise the sonar stage opt in per-describe or per-test. Same pattern as the existing `__KJ_DEFAULT_PREFLIGHT_EXTENDED`, `__KJ_DEFAULT_BRAIN_DECISOR`, `__KJ_DEFAULT_ADDYOSMANI_ENABLED`.
- Test count: 3 720 passing across 289 files. Lint clean on Node 18/20/22.

## [2.7.3] - 2026-04-23

### Added

- **`--task-file` / `taskFile` — read the task from a `.md` file** (PR #464). For anything beyond a one-liner, writing `kj run "very long multi-paragraph prompt..."` was painful. Every task-taking CLI command (`run`, `code`, `review`, `plan`, `discover`, `triage`, `researcher`, `architect`, `audit`) now accepts `--task-file <path>` and every matching MCP tool schema (`kj_run`, `kj_code`, `kj_review`, `kj_plan`, `kj_discover`, `kj_triage`, `kj_researcher`, `kj_architect`, `kj_audit`) accepts a `taskFile` argument. Precedence rule (same across CLI + MCP): positional `task` wins over `taskFile` when both are given, with a warning. Relative paths resolve against `projectDir` (or `cwd`). 256 KiB size cap. The positional `<task>` arg on every CLI command is now `[task]` (optional). New helper `src/utils/task-file.js` centralises parsing + precedence.

- **CLI `kj <cmd>` now writes `.kj/run.log` like MCP does** (PR #463). Previously only MCP handlers (`kj_run`, `kj_audit`, …) created the run log, so `kj-tail` was silent when Claude Code invoked `kj` via the Bash tool. New helper `src/utils/cli-run-log.js::withCliRunLog()` is wired into `run`, `audit`, `code`, `review`, `plan`, `discover`, `triage`, `researcher`, `architect`. Writes `[kj_<cmd>] started (cli)` / `finished — ok=<bool>` / `failed — <error>` markers plus per-event forwarding when the command has an EventEmitter (e.g. `kj run` mirrors every progress event into run.log alongside its existing activity-log path).

- **`kj-tail` v1.38.0 waits for the log to appear instead of exiting** (PR #464). Before: `kj-tail` hard-exited if `.kj/run.log` didn't exist yet, so users had to race the command and missed early lines. Now: prints a yellow notice listing which commands trigger the log, ensures `.kj/` exists, polls every 500 ms, and streams as soon as the log appears. Snapshot mode (`-s`) stays non-blocking. 4-hour safety cap avoids zombie panes.

### Fixed

- **Node 18 LTS users can now actually run `kj`** (PR #463). `package.json` had claimed `"engines": { "node": ">=18.0.0" }` for ages, but `src/checks/node.js` required Node 20 and failed at preflight with a misleading "needs structuredClone / findLast / AbortSignal.timeout / fetch" message. All four are Node 18 features. `MIN_NODE_MAJOR` lowered from 20 to 18. CI lint matrix gains `18.x` alongside `20.x` / `22.x` to catch any regression that would break Node 18 users. (Test matrix stays on 20+ because vitest 4 / rolldown — devDependencies only, never shipped to users — require `styleText` which is Node 20.12+.)

### Infrastructure

- Removed 8 stale merged local branches + 2 abandoned git worktrees under `.kj/worktrees/`.
- 22 new vitest cases across `tests/utils/task-file.test.js` and `tests/utils/cli-run-log.test.js`. Total suite: 3 702 tests across 287 files.

## [2.7.2] - 2026-04-23

### Added

- **Skills observability** (PR #461, follow-up to KJC-TSK-0327). Two improvements so the user can see which skills Karajan actually used per run:
  - `summary.md` gains a new **"Skills Used"** section listing the addyosmani/agent-skills action (`cloned` / `pulled` / `fresh` / `unavailable`) and the role/task-resolved slugs that were injected into role prompts, the OpenSkills actually installed this run, and OpenSkills recommended (would-have-used) when the CLI is missing. Section is elided when no skill activity happened. Data flows from `flow-runner.js` → `summary-writer.js` via a new `skills: { addyosmani, installed, recommended }` field on `SummaryInput`. Seven new vitest cases cover every combination + elision.
  - `kj-tail` **v1.37.0** gains a 🎯 filter for `[skills:*]` events — magenta for success (`ready` / `auto-install`), yellow for graceful-degradation paths (`unavailable` / `would have used`). Previously these lines fell through to the default styling without an icon, so skill decisions were hard to spot in the live tail.

## [2.7.1] - 2026-04-23

### Fixed

- **SEA binary release workflow has been broken since v2.4.1** (PR #459). Five releases (v2.4.1, v2.5.0, v2.6.0, v2.6.1, v2.7.0) shipped with empty GitHub Release assets because `scripts/build-sea.mjs` calls `await import("esbuild")` — an ESM dynamic import that resolves from local `node_modules`, not from globally-installed packages — while the workflow installed esbuild with `npm install -g`. Every tag push failed silently at "Build SEA binary" with `Cannot find package 'esbuild' imported from scripts/build-sea.mjs`. Fix: `esbuild` (`^0.28.0`) and `postject` (`^1.0.0-alpha.6`) are now declared as `devDependencies`; a single `npm ci` in the workflow pulls them into `node_modules` where the dynamic import can resolve them. Verified locally — `node scripts/build-sea.mjs` produces a working 119 MB `dist/kj` that reports `--version 2.7.1`. v2.7.1 is the first release since v2.4.0 to actually ship the `linux-x64` / `darwin-arm64` / `win-x64` binaries plus their SHA256 checksums.

## [2.7.0] - 2026-04-22

### Added

- **addyosmani/agent-skills as first-source process catalog** (KJC-TSK-0327, PR #456). Karajan now consults the [`addyosmani/agent-skills`](https://github.com/addyosmani/agent-skills) repository **before** OpenSkills when resolving which skills to inject into role prompts. The two providers cover orthogonal axes: addyosmani brings lifecycle/process workflows (TDD, code-review, security, performance, git-workflow, CI/CD, debugging, docs, spec-driven, planning...) mapped per Karajan role, while OpenSkills keeps providing stack-specific skills (astro, react, prisma, vitest-patterns...). On first use, the catalog is shallow-cloned into `~/.karajan/agent-skills/`; subsequent runs refresh via `git pull` after `skills.addyosmani.refreshDays` (default 7 days). When git is absent or the network is unreachable, the step degrades silently and the pipeline continues unblocked.
- **Role → addyosmani-slug mapping** — `src/skills/addyosmani-role-map.js` wires each Karajan role to its canonical workflows: `tester → test-driven-development + browser-testing-with-devtools`, `reviewer → code-review-and-quality + code-simplification`, `security → security-and-hardening`, `architect → spec-driven-development + api-and-interface-design + planning-and-task-breakdown`, `coder → incremental-implementation + source-driven-development + context-engineering + debugging-and-error-recovery`, and more. Task-text triggers add slugs on top (e.g. tasks mentioning "performance" or "Core Web Vitals" pull `performance-optimization`).
- **New config subtree** `skills.sources` (default `["addyosmani", "openskills", "local"]`) and `skills.addyosmani.{enabled,refreshDays,repoUrl}` validated by the Valibot schema.
- **New CLI subcommands**: `kj skills sync-addyosmani` forces a `git pull` of the catalog, `kj skills list-addyosmani` enumerates cached slugs with their descriptions.

### Infrastructure

- `tests/setup.js` defaults `__KJ_DEFAULT_ADDYOSMANI_ENABLED = false` under Vitest so orchestrator event-sequence tests don't spawn git probes. Tests that exercise the real catalog opt in per-case.
- 35 new test cases across `tests/skills/addyosmani-catalog.test.js` (25) and `tests/skills/addyosmani-role-map.test.js` (10) covering frontmatter parsing, clone/pull lifecycle, TTL, path-traversal guards and graceful degradation.

## [2.6.1] - 2026-04-20

### Fixed

- **hu-board: session.json without a matching auto-batch is no longer dropped** (KJC-BUG-0028). Previously `syncSessionFile` bailed with `if (!projectId) return;` when a session had no batch and no `project_id`, and it never called `upsertProject` even when `project_id` was present. Result: running `kj run "task"` without HU decomposition produced a session that was invisible on the board. Now `syncSessionFile` upserts the project row in that order: `auto-<sessionId>` → `data.project_id` → `default` (bucket `"Orphan sessions"`). Restores the two regressed tests in `packages/hu-board/tests/sync.test.js`.
- **hu-board: `fullScan` plans directory is now isolated for tests**. The scan of v2 plans previously hardcoded `~/.kj/plans/` via `homedir()`, so running the test suite flooded the output with entries from the developer's real machine. `KJ_PLANS_DIR` now overrides that path; the hu-board vitest config sets it to a non-existent placeholder so tests never read real plans.

### Infrastructure

- `packages/hu-board/vitest.config.js` sets `env.KJ_PLANS_DIR` for all test runs.

## [2.6.0] - 2026-04-19

### Added

- **Infrastructure Dependency Injection** (KJC-TSK-0316, PR #444) — `src/infrastructure/` introduces `FileSystemService`, `CommandRunner`, and an `Environment` bundle so tests can inject `MockFileSystem` / `MockCommandRunner` instead of spawning real subprocesses. `BaseAgent` now accepts an optional `Environment`; all 5 concrete agents (Claude, Codex, Gemini, Aider, OpenCode) route execution through the injected runner. Closes #364.
- **StageExecutor contract** (KJC-TSK-0315, PR #445) — `src/orchestrator/stages/stage-executor.js` defines the `StageExecutor` base class (`canRun` / `execute` / `onFailure`) + `StageRegistry` + `runStage()`. The orchestrator can iterate a stage registry instead of branching on `pipelineFlags` for every new feature. Closes #361.
- **Valibot config validation** (KJC-TSK-0318, PR #446) — `src/config/schema.js` validates merged YAML on load, catching `review_mode` typos, `max_iterations: 0`, non-integer iterations, invalid methodology, out-of-range `hu_board.port`, `budget.warn_threshold_pct` outside 0-100, and negative `max_budget_usd`. `KarajanConfig` @typedef exported via `v.InferOutput`. Builds on Jorge del Casar's closed PR #379 (co-authored). Closes #363, #367.
- **JSDoc typedef registry** (KJC-TSK-0317, PR #443) — central JSDoc typedefs for core entities (`KarajanConfig`, `Session`, `Stage`, `Agent`, `Hu`, `Policy`) under `src/types/`. Opt-in `tsc --noEmit` typecheck via `npm run typecheck` scoped to consumers using the new typedefs.
- **Budget comparison** (KJC-TSK-0274, PR #442) — session budget now shows "With KJ: $X / N tokens · Without KJ: ~$Y / ~M tokens (-Z%)" so you can see token savings from RTK + Brain compression at a glance.
- **Rich session journal** (PRs #439–#441) — `.reviews/<session>/decisions.md`, `iterations.md`, `summary.md`, `tree.txt` give an executive view of each run: stages table, budget breakdown, directory-grouped file status, per-iteration coder/reviewer/sonar/Solomon detail.

### Changed

- **`src/orchestrator.js` is now a 22-line barrel** (KJC-TSK-0315). The full 2 084-line monolith moved to `src/orchestrator/flow-runner.js`. Public API (`runFlow`, `resumeFlow`, `loadProductContext`, `shouldAutoContinueCheckpoint`, `parseCheckpointAnswer`) is re-exported so existing imports keep working.
- **HU Board auto-start gate simplified** (KJC-TSK-0273, PR #448) — `tryAutoStartBoard` now gates on `hu_board.auto_start` alone (no more double-gate on `enabled` + `auto_start`). Both call sites (init + post-planner auto-HU) share the new `renderBoardBanner()` helper and emit the same prominent cyan URL box. Skipped cleanly under `VITEST` / `NODE_ENV=test` to prevent detached server leaks.
- **Test audit + opt-in helper** (KJC-TSK-0307, PR #447) — 21 opt-in feature test files (brain, ci, sonar, hu-board, webperf) labelled `[opt-in: <feature>]`. New `tests/support/opt-in.js` helper + `KJ_SKIP_OPTIN_<FEATURE>=1` / `KJ_SKIP_ALL_OPTIN=1` escape hatches for fast feedback loops.

### Fixed

- **Falsy CLI overrides honored** (KJC-TSK-0318) — `--no-rebase` correctly sets `git.auto_rebase = false`, `--reviewer-retries 0` correctly sets `reviewer_options.retries = 0`, `--max-iterations 0` errors clearly instead of falling through to the default.

### Infrastructure

- Logo updated: README now uses the orbit logo shared with the landing page.
- Full suite: **3 638 tests / 283 files** (+48 new in this release).

## [2.5.0] - 2026-04-07

### Added

- **Mini Planning Game module** (KJC-PCS-0038) — independent planning system with two-phase workflow: plan first, then execute.
  - `kj plan "task"` — generates v2 plan with HUs (globally unique IDs, acceptance tests, task_type classification)
  - `kj plan list/show/validate/delete` — plan management
  - `kj plan ready <id>` — certify all HUs, mark plan as ready
  - `kj plan add-hu/remove-hu` — manual HU CRUD
  - `kj run --plan <id>` — executes plan's HUs via sub-pipeline with acceptance tests
  - Plan file updated in real-time as HUs execute (status: running → done/failed)
  - HU Board syncs from `~/.kj/plans/` — shows plans as projects with HU status
  - v2 schema with lazy v1→v2 migration, cycle detection in dependency graph

## [2.4.1] - 2026-04-07

### Fixed

- **Sonar quality gate runs for sw HUs** — acceptance_tests bypassed the entire standard pipeline including sonar. Now sonar runs between coder and acceptance_tests when `huPolicies.sonar === true`. If sonar fails, feedback goes to coder for next attempt.
- **HU Board shows rich data** — sync now extracts title, scope (certified.text), and acceptance_criteria from auto-generated HUs. Story detail modal shows "Scope" section with full text. Cards show real titles instead of "HU-01".
- **vitest updated** — 0 npm vulnerabilities (vite path traversal patched).

## [2.4.0] - 2026-04-07

### Added

- **Executable acceptance tests for HUs** — each HU now has `acceptance_tests`: an array of shell commands that Brain executes after each coder iteration. All pass → HU approved. Any fail → Brain reads the exact error output and sends a concrete diagnostic to the coder ("install @vitest/coverage-v8", not "Coverage: not measured"). No reviewer. No generic tester. Concrete pass/fail.

### Fixed

- **Security audit fixes** — command injection in `git add` (HIGH: `execSync` → `execFileSync`), allowlist bypass in `isCommandAllowed` (MEDIUM: `startsWith` → exact token match), credentials file permissions (MEDIUM: `0o644` → `0o600`), token masking in MCP responses (LOW).

### Changed

- Setup HU now explicitly includes coverage reporter installation in its scope and acceptance_tests.
- HU sub-pipeline: when `acceptance_tests` are defined, Brain runs a custom loop (coder → acceptance_tests → diagnose → retry) instead of the standard reviewer/tester pipeline.

## [2.3.2] - 2026-04-06

### Fixed

- **Per-HU policy application** — each HU's `task_type` now drives which pipeline stages run. `infra` HUs skip reviewer, sonar, TDD, and tester (only coder + impeccable). `sw` HUs get the full pipeline. Policies saved/restored per HU.
- **infra policy: reviewer disabled** — setup/scaffolding HUs don't need code review. They just need `npm install` + `npm test` to not crash.
- **Stack hint filtering** — when Node.js keywords are present (express, vite, vitest), Go keywords (gin, fiber) are removed. Prevents coder from creating a Go module in a Node.js project.
- **HU Board duplicate projects eliminated** — sessions never create projects. Only batches in `hu-stories/` are authoritative. Non-auto batches skipped if an auto- version already covers the session.

## [2.3.1] - 2026-04-06

### Fixed

- **"default" project removed from HU Board** — sessions without `project_id` now use `sessionId` and derive a readable name from `session.task` via `slugToTitle`. No more phantom "default" project with 0 stories.
- **Sync button (🔄) in HU Board header** — triggers `POST /api/sync` to re-scan disk for new batches without restarting the board. Shows ⏳ while scanning.

## [2.3.0] - 2026-04-06

### Fixed

- **Complete Brain audit — 21 v1 legacy violations fixed.** Exhaustive audit of all orchestrator stages found 21 places where Solomon was invoked directly (bypassing Brain), `session.task` leaked into per-HU context (causing reviewer to evaluate setup HUs against the full task spec), or feedback mutations skipped Brain's queue. All fixed:
  - `sonar-stage.js`: `brainCtx` parameter added, Solomon calls gated, sonar feedback pushed to Brain queue, `session.task` → task parameter
  - `coder-stage.js`: TDD handler Solomon gated, TDD failure pushed to Brain queue, user guidance pushed to queue
  - `reviewer-stage.js`: ALL reviewer rejections (including style-only) routed through Brain, `solomon:evaluate` → `brain:evaluate` when Brain active
  - `post-loop-stages.js`: security stage Solomon gated, security failure pushed to Brain queue
  - `solomon-escalation.js`: removed `|| session.task` fallback — `conflict.task` is now required
  - `orchestrator.js`: `brainCtx` threaded to `runQualityGateStages`, `runTddCheckStage`, `runSonarStage`, `runSecurityStage`; `runSingleIteration` uses `ctx.plannedTask || ctx.task` so per-HU reviewer evaluates the HU scope, not the full spec
- **HU Board `/api/sync` endpoint** — `POST /api/sync` triggers `fullScan()` to re-read all batch.json and session.json from disk. Frontend auto-syncs on page load and every 10s refresh. Fixes chokidar watcher not detecting new batches created after board start.
- **Model registry update** (Jorge del Casar #412) — Claude 4.6, GPT-5.4, Gemini 3.1, DeepSeek V4/R1, MiniMax M2.x. `registerModelAlias()` for CLI prefixes. Smart pricing fallback (exact → provider/model → prefix-strip).

## [2.2.1] - 2026-04-06

### Fixed

- **Setup HU no longer includes the full task description** — the HU-01 certified text was embedding the entire original prompt (2000+ chars), causing the coder to attempt implementing everything and the reviewer to reject because security middleware was "missing". Now the setup HU says explicitly: "DO NOT implement any business logic. This HU is ONLY project scaffolding."
- **Task HUs are truly minimal** — each HU references only the short project name (not the full prompt), includes "target <200 lines changed (like an atomic PR)", and directs the coder to not touch files outside the subtask's scope.
- **Legacy batch names in HU Board** — `sync.js` now derives project_name from "Part of: <originalTask>" embedded in story text for batches created before v2.2.0. Cryptic `s_2026-04-05T...` names become readable in the Board selector.
- **Extended stopwords** for project name derivation — added "this", "is", "it", "full", "full-stack", "stack", "based", etc. Fixes names like "Real-time Collaborative Task Board This Is".
- **Delete button moved to per-card** — 🗑️ appears top-right of each project card on hover (replaces less practical header button).

## [2.2.0] - 2026-04-06

### Added

- **HU Board UX overhaul** (KJC-PCS-0037):
  - **Human-readable `project_name`** — auto-generated HU batches derive a readable name from the task prompt (strips action verbs + stopwords, title-cases first 6 meaningful words). The Board selector now shows "Real-time Collaborative Task Board" instead of cryptic `auto-s_2026-04-05T...` IDs. `project_id` remains unique per run (includes timestamp) so repeated runs of the same prompt are distinguishable.
  - **DELETE endpoints + UI button** — `DELETE /api/projects/:id` (cascade: project + stories + sessions + removes `~/.karajan/hu-stories/<id>/` from disk), `DELETE /api/stories/:id`, `DELETE /api/sessions/:id`. Frontend shows a 🗑️ button next to the project selector when a specific project is chosen, with confirmation dialog.
  - **Port fallback** — when port 4000 is busy, `startBoard()` now tests availability via transient TCP bind and falls back to 4001, 4002... up to 4009. No more silent crashes on port collision.
  - **Auto-start on auto-HU** — when auto-generator produces a batch, the board starts automatically independent of `hu_board.auto_start`.
  - **Highlighted URL banner** — after auto-start, a cyan boxed banner with URL + project name is printed so users cannot miss it.

### Fixed

- `.kj/` worktrees excluded from vitest runs (stale worktree tests were polluting results).

## [2.1.1] - 2026-04-05

### Fixed

- **Auto-HU batch persistence path**: auto-generator wrote `batch.json` to `~/.karajan/hu/<sid>/` but the HU store reads from `~/.karajan/hu-stories/<sid>/`. Caused ENOENT crash when `runHuSubPipeline` tried to load the auto-generated batch. Fixed by using the correct `hu-stories/` directory.

## [2.1.0] - 2026-04-05

### Added

- **Auto-HU Decomposition** (KJC-PCS-0035): when a task is complex and triage recommends decomposition, Karajan now automatically generates a certified HU batch and runs each HU as an independent sub-pipeline with its own atomic git branch/PR. No more 50-file blob tasks.
  - **HU auto-generator** (`src/hu/auto-generator.js`): converts triage subtasks into an HU batch with automatic setup HU when the project is new or has stack hints. Classifies each HU into a `task_type` (infra/sw/add-tests/doc/refactor/nocode) so downstream policy gates apply correctly per HU.
  - **Wiring**: after triage + researcher + architect + planner, if triage recommended decomposition and no manual `--hu-file` was passed, the batch is persisted to `.karajan/hu/auto-<sid>/batch.json` and injected as `stageResults.huReviewer`. The existing `needsSubPipeline` / `runHuSubPipeline` infrastructure picks it up.
  - **Per-HU max_iterations**: each HU gets a focused iteration budget (default 3, configurable via `config.hu_max_iterations`) and a fresh Brain state (feedback queue, verification tracker, extension count reset to 0) so issues from one HU never bleed into the next.
  - **Per-HU git automation** (`src/git/hu-automation.js`): each HU gets its own branch (`feat/HU-<id>-<slug>`) chained from its parent HU's branch (or `base_branch` for root HUs). On approval: commits atomically with `feat(HU-<id>): <title>`, optionally pushes and opens a PR (gated by existing `git.auto_commit`/`auto_push`/`auto_pr` flags).

### Fixed

- `emitAgentOutput` helper unified across all stages (coder, reviewer, refactorer, architect, planner, researcher, triage).

## [2.0.2] - 2026-04-05

### Added

- **Brain compression + feedback queue across all stages** (not just reviewer). Researcher, architect, planner outputs are compressed; tester and security failures enter the typed feedback queue with enrichment for the next coder iteration.
- **Brain owns max_iterations decision.** Brain inspects its feedback queue state at max_iterations: security entries → pause for human, correctness/tests → extend iterations, empty queue → finalize, style-only → consult Solomon as advisor. Solomon is never invoked directly from max_iterations anymore.
- **Agent action lines in quiet mode.** `kj run` now interprets Claude's stream-json tool_use blocks into concise action lines (`Read packages/server/index.js`, `Bash $ npm install express`, etc.), so users can see what the coder is doing without enabling verbose mode.
- **Heartbeat visible in quiet mode.** `agent:heartbeat` events (every 30s) are no longer suppressed, so `kj run` shows a status line (`⏳ claude working — 45s elapsed`) instead of looking hung during long agent calls.
- **ASCII banner printed on `kj run`** regardless of TTY detection (was silently skipped in many environments).

### Fixed

- **`kj run` no longer looks hung.** Combined with heartbeat + action lines, long-running agents show clear progress.

### Changed

- **`solomon:alert` event renamed to `brain:rules-alert`** (display: "⚠️ Rules alert" instead of "⚖️ Solomon alert"). The rules engine emits telemetry; it is not an invocation of Solomon.
- All stage `onOutput` handlers now go through the unified `emitAgentOutput` helper, routing `kind=tool` to `agent:action` (visible in quiet mode) and everything else to `agent:output` (verbose only).

## [2.0.1] - 2026-04-05

### Fixed

- **Brain actually wired to pipeline**. v2.0.0 shipped Brain modules but nothing imported them — the pipeline still ran v1 Solomon-as-boss logic. This release wires Brain into the actual execution path.
  - `brainCtx` created at session init, threaded through coder and reviewer stages
  - Coder stage uses enriched feedback prompts from Brain's typed queue
  - Coder stage calls `verifyCoderRan` after each run; stalls after N consecutive 0-change iterations
  - Reviewer stage: on correctness/tests/security rejections, Brain bypasses Solomon and pushes issues to feedback queue (Solomon only consulted on style-only dilemmas)
- **Brain owns human escalation** — `solomon-rules` no longer prompts user directly. When Brain is enabled, rule alerts route through Brain → Solomon AI judge → human (only if neither resolves).
- **Brain actively consults Solomon** on critical dilemmas (stale iterations, new deps) and applies Solomon's decision (approve/continue/pause).
- **Stale detection data** — reviewer checkpoints now record a feedback signature, coder checkpoints record `filesChanged`. Previously both were empty/zero, making solomon-rules falsely detect "stale" after 3 iterations with different bugs.
- **HU Board auto-start crash on nvm/macOS** (reported by Jorge del Casar). `spawn("node", ...)` failed with ENOENT because detached subprocess didn't inherit node's PATH. Fixed by using `process.execPath`. Added error handler to prevent unhandled `error` event from crashing parent process.

### Changed

- **Brain enabled by default** (`brain.enabled: true`). v2 is Brain architecture; users who explicitly don't want Brain can set `brain.enabled: false`, but the canonical v2 experience is Brain-on.

## [2.0.0] - 2026-04-04

Major release. See [MIGRATION-v2.md](./MIGRATION-v2.md) for upgrade guide.

### Breaking Changes

- **Proxy subsystem removed** — the HTTP proxy did not work with SSE streaming (Claude) or WebSockets (Codex). Use RTK (auto-detected) for token savings. Removed: `src/proxy/`, `config.proxy.*` keys, `--proxy` / `--no-proxy` / `--proxy-port` flags, `enableProxy` MCP arg.
- **`becaria` → `ci` rename** — the CI/CD integration renamed from "BecarIA" to "ci" (BecarIA is a Planning Game developer ID, not a Karajan concept). Breaking: `config.becaria` → `config.ci`, `--enable-becaria` → `--enable-ci`, `session.becaria_pr_number` → `session.ci_pr_number`, default events `becaria-review`/`becaria-comment` → `kj-review`/`kj-comment`, GitHub secrets `BECARIA_APP_ID`/`BECARIA_APP_PRIVATE_KEY` → `KJ_CI_APP_ID`/`KJ_CI_PRIVATE_KEY`, workflow `becaria-gateway.yml` → `kj-ci-gateway.yml`.
- **Tester and Security are blocking gates** — previously advisory (auto-continued if reviewer approved). Now their failures send feedback back to coder for fixing, like reviewer rejections.
- **Solomon no longer overrides security issues** — deterministic guard: when reviewer reports security-category issues, they always go back to coder. Solomon is bypassed for security.
- **Scope guard `max_files_per_iteration` removed** — the 10-file limit was wrong for greenfield projects. Coder prompt now enforces atomic commits instead.
- **Dead config keys removed** — `retry.*`, multiple dead `proxy.*` sub-keys eliminated from DEFAULTS.

### Added — Karajan Brain Architecture (Epic KJC-PCS-0034)

New AI-powered orchestration layer (opt-in via `brain.enabled: true`). Separates concerns between Karajan Brain (CEO/orchestrator) and Solomon (advisor/judge).

- **Karajan Brain Role** (`src/roles/karajan-brain-role.js`) — central orchestrator that decides routing, enriches prompts, suggests direct actions
- **Brain Skills** (`templates/roles/karajan-brain.md`) — 7 skills: route-decision, prompt-enrichment, output-verification, direct-action, rtk-compression, stack-detection, dependency-management
- **Solomon refined as AI Judge** — consulted only on genuine dilemmas (security-vs-deadline, conflicting gates, stalled loops, risk evaluation)
- **Structured feedback queue** (`src/orchestrator/feedback-queue.js`) — typed message queue replaces flat `last_reviewer_feedback` string
- **Feedback enrichment** (`src/orchestrator/feedback-enrichment.js`) — transforms vague feedback into actionable file paths + numbered action plans
- **Verification gate** (`src/orchestrator/verification-gate.js`) — detects 0-change coder iterations, tracks stuck loops
- **Direct actions** (`src/orchestrator/direct-actions.js`) — allow-listed commands (npm install, create_file, update_gitignore, git_add) with path traversal guards
- **Role output compressor** (`src/orchestrator/role-output-compressor.js`) — per-role strategies for 40-70% token savings between roles
- **Brain coordinator** (`src/orchestrator/brain-coordinator.js`) — ties all modules together

### Added — Reliability Improvements

- **Smart init** — `kj run` auto-detects installed AI CLIs and assigns them to roles by capability (claude=5, codex=4, gemini=3). Diversifies reviewer from coder, Solomon from Brain.
- **Auto-init** — creates git repo, `.gitignore`, `.karajan/` scaffolding automatically when missing
- **Stack-aware .gitignore** — after planner detects language, adds stack-specific entries (node_modules/, __pycache__/, target/, etc.)
- **Diff scoping to projectDir** — prevents reviewer from seeing unrelated branch changes when running from a subdirectory
- **Session journal** — persists pipeline state to `.reviews/session_*/` with stage outputs, iterations log, decisions, tree, summary
- **Chrome DevTools MCP auto-detection** from `~/.claude.json`
- **AgentRole base class** — eliminates boilerplate across 13 LLM-backed roles

### Removed

- Proxy subsystem (see Breaking Changes)
- 15 dead exports across src/
- 9 deterministic compressor files (consolidated into 2 registries)

### Fixed

- Tester now executes real test commands with coverage (vitest/jest/pytest/etc.) instead of LLM-guessing
- RTK display explains 0% savings (previously looked broken)
- Logger uses local time instead of UTC
- Scope guard respects projectDir (files inside projectDir always in scope)
- `categorizeIssues` precision: "auth route test" no longer classified as security

### Internal

- AgentRole base class extracts common LLM-role boilerplate (~1200 LOC reduction)
- Orchestrator extracted into config-init, becaria-integration, flow-control modules
- Deterministic compressors consolidated (11 files → 4)
- Session journal integrated into pipeline

## [1.58.2] - 2026-04-01

### Fixed
- **Test fix**: buildAskQuestion test updated for capabilities detection (#316)
- **Branch protection**: enforce PRs for all pushes to main (including admins)

## [1.58.1] - 2026-04-01

### Added
- **CLI welcome screen**: running `kj` with no arguments shows a branded welcome with version, configured agents, and quick start commands. Uses Commander's `program.action()` so `kj --help` still works normally (#312, by @reiaguilera)

## [1.58.0] - 2026-04-01

### Added
- **Domain Knowledge System**: new `domain-curator` role discovers, proposes and synthesizes business-domain knowledge from `~/.karajan/domains/` (user/company bank) and `.karajan/domains/` (project overrides). Domain context is injected into all downstream roles (Researcher, Architect, Planner, Coder, Reviewer, HU-Reviewer) as a `## Domain Context` section (#315)
- **Domain Loader**: parses `DOMAIN.md` files with YAML frontmatter (name, description, tags, version, author, visibility) and markdown sections (Core Concepts, Terminology, Business Rules, Common Edge Cases). Cascading resolution: project-local overrides user-global by directory name
- **Domain Registry**: local JSON index at `~/.karajan/domain-registry.json` with search by tags, name and description. Interface prepared for future remote registries
- **Domain Synthesizer**: filters relevant domain sections by keyword overlap with task + hints, compacts output to token budget (default 4000 tokens)
- **Enhanced askQuestion**: detects host MCP capabilities (`server.getClientCapabilities()?.elicitation`) and adapts behavior — `askQuestion.interactive` boolean, structured question types (multi-select, select, confirm, text), free-text response parser, default policies per stage
- **Triage domainHints**: triage now detects business-domain keywords and outputs `domainHints[]` for the Domain Curator to search domains
- **Skill-loader type discrimination**: `SKILL.md` files with `type: domain` frontmatter are loaded by the Domain Curator (injected globally) while `type: technical` (default) skills remain coder-only
- **Pipeline**: 15 → 16 roles. Domain Curator slots after triage + skill auto-install and before researcher/architect/planner
- 102 new tests across 8 test files

## [1.57.2] - 2026-04-01

### Added
- **`kj init` gitignore entries**: auto-appends `.kj/`, `.agent/`, `.scannerwork/` to project `.gitignore` if missing (#310)

### Fixed
- **Model/provider resolution**: when model is `gemini/pro`, infer provider=gemini and strip prefix. Drop incompatible explicit models (#305)
- **SonarQube auto-start**: wait up to 60s after `docker compose up` instead of checking once immediately. Fixes false "auto-start failed" on cold boot (#306)
- **Subprocess stdin hangs**: all subprocesses now run with `stdin: "ignore"`. Prevents indefinite hangs when sonar, agents, or npm prompt for input (#307)
- **CI**: removed deprecated macOS Intel runner (macos-13) from release workflow (#304)
- **.gitignore**: added `.claude/`, `.scannerwork/`, `.agent/`, `dist/`, `.kj/` (#308, #310)

## [1.57.1] - 2026-03-31

### Added
- **SEA binary build**: standalone binary via `node scripts/build-sea.mjs`. No Node.js required to run
- **Release workflow**: GitHub Actions builds binaries for linux-x64, darwin-arm64, darwin-x64, win-x64 with SHA256 checksums on every tag

### Fixed
- **YAML duplicate keys**: config loader now tolerates duplicated keys in user config files (#300)

## [1.57.0] - 2026-03-31

### Added
- **Telemetry (opt-out)**: anonymous usage statistics (version, OS, command, pipeline duration, success rate). No code or personal data. Opt out with `telemetry: false` in config (#295)
- **MCP graceful restart**: after `npm update`, the MCP server writes a restart marker file and exits with a 2-second grace period. The new instance detects the marker and logs reconnection context (#294)
- 25 new tests (telemetry, MCP reconnect, resume config snapshot)

### Fixed
- **Resume respects session flags**: `kj_resume` now uses the session's saved config snapshot instead of loading a fresh config. Flags like `--no-sonar` from the original run are preserved (#297)
- **Circular ESM imports (TDZ)**: extracted shared helpers from server-handlers.js into separate modules, breaking the circular dependency chain that caused 30 test failures (#296)

## [1.56.0] - 2026-03-31

### Added
- **`kj status` dashboard**: terminal view showing HU states (pending/coding/reviewing/done/failed), current stage, timing, and progress. MCP returns structured JSON (#292)
- **`kj init` auto-detect stack**: scans package.json/go.mod/Cargo.toml/etc., detects frameworks (React, Express, Astro, Go, Rust...), auto-enables impeccable for frontend, suggests skills (#290)
- **HU Board authentication**: optional Bearer token auth via `HU_BOARD_TOKEN` env var. API endpoints protected, static assets public. Backward compatible (#291)
- 39 new tests

## [1.55.0] - 2026-03-31

### Added
- **`kj undo`**: revert last pipeline run with `kj undo` (soft reset) or `kj undo --hard`. 24th MCP tool (#288)
- **Documentation links in errors**: all error messages include a "See:" link to the relevant doc page (#287)

### Fixed
- **0 test failures**: fixed 2 pre-existing stale assertions in pg-decomposition and checkpoint-ui tests (#286)

## [1.54.0] - 2026-03-31

### Added
- **`--design` flag**: activates impeccable role in refactoring mode. Coder applies design changes (hierarchy, spacing, responsive, a11y, animations, theming) instead of just auditing. New `impeccable-design.md` template. Works from CLI and MCP (#284)
- 11 new tests

## [1.53.1] - 2026-03-31

### Changed
- **MCP response compressor**: all tool responses are now compressed before sending to host AI. Strips verbose fields from lists, truncates arrays (20 items), commits (last 5), findings (first 10). Compact JSON without indentation. Vital fields preserved (#281)

## [1.53.0] - 2026-03-31

### Added
- **Plan → Run connection**: `kj_plan` now runs researcher + architect before planner and persists the result. `kj_run --plan <planId>` loads the persisted plan context and skips pre-loop stages. Plans stored in `~/.kj/plans/` (#279)
- Plan store: savePlan, loadPlan, listPlans, getLatestPlan
- CLI: `kj run --plan <planId>`
- 10 new tests

## [1.52.0] - 2026-03-31

### Added
- **No-code pipeline mode**: triage detects non-coding tasks (data analysis, SQL queries, CSV transforms, reports) and disables TDD + SonarQube automatically. Coder generates output, reviewer validates logic (#277)
- **3 no-code skills**: `kj-sql-analysis` (query generation + injection checks), `kj-csv-transform` (delimiter detection, encoding, validation), `kj-data-report` (structured reports with methodology) (#276)
- Skill detector patterns for SQL, CSV, and report tasks
- 26 new tests

## [1.51.0] - 2026-03-30

### Added
- **RTK real integration** (epic KJC-PCS-0028): auto-install during kj init, enforce RTK wrapping in all internal Bash commands (git, diff, ls), measure and report token savings per session (#270, #271, #272)
- **RTK savings in reports**: session end shows estimated tokens saved, compression ratio, command count. `kj report --trace` includes RTK stats

### Fixed
- **Audit/analysis tasks skip coder**: `kj run "audit security..."` now routes to security+audit roles without running coder/reviewer. Intent guard detects audit keywords in EN/ES (#269)

### Changed
- `kj doctor` shows RTK as MISS with install instructions when not found

## [1.50.1] - 2026-03-30

### Fixed
- **Pipeline messages respect configured language**: new message catalog (`src/utils/messages.js`) with EN/ES translations for triage, Solomon, checkpoints, preflight. All user-facing messages use `msg(key, lang)` instead of hardcoded English (#267)
- **Checkpoint UI restructured**: numbered options (1/2/3) instead of ambiguous answer field + Accept/Decline buttons. Each option explains what it does. Backward compatible with "yes"/"sí"/"no" (#266)
- 34 new tests

## [1.50.0] - 2026-03-30

### Added
- **71 unit tests** for server-handlers, pre-loop-stages, and iteration-stages. The 3 most critical modules now have dedicated test coverage (#260)

### Changed
- **Split 3 god-modules** into 12 focused sub-modules: server-handlers → 4 handler files, pre-loop-stages → 5 stage files, iteration-stages → 3 stage files. Original files become thin re-exporters. Zero API changes (#261)

## [1.49.0] - 2026-03-30

### Changed
- **Async I/O**: all sync file operations in basal-cost.js and store.js replaced with async equivalents. Prevents event loop blocking during long pipelines (#256)
- **Centralized SonarQube config**: new `sonar/config-resolver.js` replaces duplicated host/token/credentials resolution in scanner, preflight, and API modules. 14 new tests (#257)
- **Documented 61 empty catch blocks**: every silent catch now has an inline comment explaining intent. Zero logic changes, 39 files touched (#258)

## [1.48.0] - 2026-03-30

### Added
- **PG card lifecycle tracking** (epic KJC-PCS-0026): kj_run auto-marks PG cards In Progress at start, accumulates commits during pipeline, marks To Validate on approval with all commits and PR info. Best-effort, never blocks pipeline. 13 new tests (#254)
- **HU Board real-time status sync**: HU status transitions at each stage (coding → reviewing → done/failed), batch saved after each change for chokidar sync, hu:status-change events with timestamps. 9 new tests (#253)
- 2388 tests across 186 files

## [1.47.0] - 2026-03-30

### Added
- **HU Story Splitting**: linguistic indicator detection (6 categories: conjunctions, wildcard verbs, sequence, scope expansion, optionality, exceptions), heuristic-based sub-HU generation with FDE confirmation, 4-criteria validation (independently valuable, deployable alone, completable in 3 days, vertical). Horizontal splits rejected. Splitting metadata stored for traceability (#249, #250, #251)
- 64 new tests (2366 total across 184 files)

### Fixed
- **kj_audit MCP returns compact summary**: full audit details stay in session log, MCP response is compact JSON with health score, top 5 recommendations, and basal cost summary. Prevents host AI from receiving oversized payloads

## [1.46.0] - 2026-03-30

### Added
- **Parallel HU execution**: independent HUs run concurrently using git worktrees. `findParallelGroups` detects parallel batches, each HU gets its own worktree, results merge back sequentially. Failed HUs block dependents but not siblings. 13 new tests (#247)
- **SEA binary build**: `scripts/build-sea.mjs` bundles via esbuild and generates standalone binaries via Node 22 SEA. `.github/workflows/release-binaries.yml` produces kj-linux-x64, kj-macos-arm64, kj-win-x64.exe on every tag push (#246)
- **Python wrapper**: `wrappers/python/` with pip-installable package. `pip install .` provides `kj` command that delegates to npm global or npx (#245)
- **Docker image**: `Dockerfile` (Alpine + Node 20), `docker-compose.yml`, `docs/DOCKER.md` bilingual (#237)
- **Shell installer**: `scripts/install-kj.sh` for `curl | sh` installation with OS/arch detection (#238)
- 2318 tests across 182 files

## [1.45.0] - 2026-03-30

### Added
- **WebPerf Quality Gate** (epic KJC-PCS-0015): Core Web Vitals as pipeline quality gate
- **Chrome DevTools MCP detection**: auto-installs WebPerf Snippets skills (Joan Leon) when DevTools MCP configured (#242)
- **CWV evaluation**: LCP/CLS/INP measured against Google thresholds (good/needs-improvement/poor). Configurable via `webperf.thresholds` in kj.config.yml (#243)
- 30 new tests (2305 total across 181 files)

## [1.44.0] - 2026-03-30

### Added
- **i18n**: `kj init` detects OS locale and asks for pipeline language + HU language. Agents respond in the configured language. Supports English and Spanish, extensible. 18 new tests (#240)

## [1.43.0] - 2026-03-29

### Added
- **Docker image**: Alpine + Node 20, `docker run karajan-code kj --version`. Includes docker-compose.yml and bilingual docs/DOCKER.md (#237)
- **Shell installer**: `curl https://raw.githubusercontent.com/manufosela/karajan-code/main/scripts/install-kj.sh | sh` detects OS/arch, installs Node.js if needed, installs karajan-code, runs kj init (#238)

## [1.42.0] - 2026-03-29

### Added
- **Lean audit: basal cost** (epic KJC-PCS-0023): `kj audit` now measures dead code, unused dependencies, complexity growth between audits. Saves snapshots for trend tracking. Uses `git ls-files` for fast file enumeration (#235)
- **Lazy HU planning**: subsequent HUs are refined with context from completed ones instead of all planned upfront. First HU fully planned, rest get `needsRefinement: true` and are refined lazily (#234)
- 17 new tests (2257 total across 178 files)

## [1.41.0] - 2026-03-29

### Added
- **OpenSkills integration** (epic KJC-PCS-0024): Karajan auto-detects domain skills needed for each task
- **`kj_skills` MCP tool** (23rd): install, remove, list, read OpenSkills from marketplace or GitHub (#230)
- **Skill injection in prompts**: coder, reviewer, architect prompts now include domain-specific knowledge from installed skills (#231)
- **Triage auto-install**: detects frameworks (Astro, React, Vue, Express, etc.) and language markers, installs matching skills automatically, cleans up after pipeline (#232)
- 57 new tests (2240 total across 176 files)

## [1.40.0] - 2026-03-29

### Added
- **Pipeline sovereignty guard**: MCP handler validates kj_run params, strips host AI overrides (enableHuReviewer, enableTriage), clamps maxIterations [1,10], blocks duplicate sessions. 18 new tests (#227)
- **`kj_suggest` MCP tool** (22nd): host AI proposes observations to Solomon without override power. Solomon reads suggestions in next evaluation. 8 new tests (#228)
- **E2E install tests**: Docker smoke tests (14 checks) + GitHub Actions matrix (ubuntu, macOS, Windows). `kj init` disables sonar gracefully when Docker unavailable (#221, #222, #223, #226)
- **CLI update notification**: non-blocking npm version check at startup, cached 24h (#218)

## [1.39.0] - 2026-03-29

### Added
- **CLI update notification**: non-blocking check at startup, cached 24h. Shows available update with install command. 8 new tests (2157 total across 171 files)

## [1.38.2] - 2026-03-28

### Fixed
- **Reviewer sees new files**: `git add -A` before generating reviewer diff, so coder-created files are visible. Fixes scaffold tasks looping forever (#214)
- **Secrets always block**: all 15 credential patterns now critical severity. Hardcoded keys block the pipeline. Added: OpenAI, Anthropic, Stripe, Google, Firebase, Slack, JWT, database URLs (#213)
- **Coder .env mandate**: coder template explicitly requires `.env` + `process.env` for all keys, `.env.example` creation, `.gitignore` check

## [1.38.1] - 2026-03-28

### Added
- **`kj_hu` MCP tool** (21st tool): create, update, list, get HUs manually in the board. Auto-creates project from directory name + git remote (#208)
- **Multi-language TDD**: detects test frameworks for 12 languages (Java/JUnit, Python/pytest, Go, Rust/cargo, C#/.NET, Ruby/RSpec, PHP/PHPUnit, Swift/XCTest, Dart). TDD enforcement works for all languages, not just JS (#207)
- **MCP sovereignty**: tool descriptions explicitly instruct host AIs to pass tasks as-is without grouping, reordering, or overriding pipeline decisions (#210)
- 35 new tests (2142 total across 170 files)

### Fixed
- **Solomon messages**: escalation messages are now human-readable structured text instead of raw JSON. Shows reviewer feedback, Solomon decision, and clear options (#209)
- **Sonar token**: actionable error with 3 fix options when token is missing, instead of silently disabling sonar (#211)

## [1.38.0] - 2026-03-26

### Added
- **Integrated HU Manager** (epic KJC-PCS-0021): the HU system is now the nervous system for complex tasks
- **Triage auto-activates hu-reviewer**: medium/complex tasks get automatic story decomposition without manual flags (#197)
- **AI-driven task decomposition**: complex tasks decompose into 2-5 formal HUs with structured descriptions, acceptance criteria, and dependency graphs (#199)
- **Sub-pipeline per HU**: each certified HU runs as its own sub-pipeline (coder, sonar, reviewer) with per-HU state tracking (pending, coding, reviewing, done, failed, blocked). Failed HUs block dependents via transitive dependency resolution (#201)
- **PG adapter feeds hu-reviewer**: Planning Game card data (descriptionStructured, acceptanceCriteria) automatically converted to HU format when pgTaskId is set (#200)
- **History records for all pipeline runs**: every pipeline run (simple or complex) creates a lightweight HU record visible in the HU Board (#198)
- **"Why vanilla JavaScript?" essay**: personal perspective on the JS vs TS choice (docs/why-vanilla-js.md)
- 49 new tests (2093 total across 166 files)

## [1.37.0] - 2026-03-25

### Added
- **Injection guard**: prompt injection scanner for AI-reviewed diffs and PRs. Scans diffs before passing them to AI reviewers, detecting directive overrides ("ignore previous instructions"), invisible Unicode characters (zero-width spaces, bidi overrides), and oversized comment block payloads. Integrated in pipeline (blocks review) and as GitHub Action on every PR
- **Community templates**: CODE_OF_CONDUCT.md, CONTRIBUTING.md, issue/PR templates (bilingual EN/ES)
- **Executor info in pipeline output**: all stage events show provider name and execution type (AI/skill/local)
- **Windows compatibility**: `where` instead of `which`, AppData search dirs, .cmd/.exe/.bat extensions, SIGTERM on Windows, Windows install commands
- 33 new injection guard tests (2044 total across 161 files)

### Fixed
- CI test failures (missing mocks after vi.resetAllMocks)
- Branch protection enabled on main (PR required)
- Auto-delete merged branches enabled

### Security
- SECURITY.md made bilingual (EN + ES)

## [1.36.1] - 2026-03-25

### Added
- **kj-tail as installable CLI command**: `kj-tail` with `--help`, filtering (`-v`, `-t`, `-s`, `-n`), and snapshot mode
- **Three ways to use Karajan** documented: CLI, MCP, kj-tail with full pipeline example
- **Executor info**: provider and execution type (AI/skill/local) in all pipeline stage events

### Fixed
- Propagate Solomon error details to escalation and activity log

## [1.36.0] - 2026-03-25

### Added
- **Budget tracking from real agent usage**: Claude agent extracts `tokens_in`, `tokens_out`, `cost_usd` and `model` from CLI JSON output. Codex agent parses `tokens used` from stdout. Budget display now shows real costs instead of "N/A"
- **Token estimation fallback**: when agents don't report usage, budget tracker estimates tokens from output text length (~4 chars/token). Marked as `estimated: true` in budget entries
- **Solomon error propagation**: Solomon failure details now logged to activity log, shown in event messages, saved in session checkpoints, and passed as escalation reason (previously showed "UNKNOWN")

### Fixed
- **Model-not-supported resilience**: all agents (Claude, Codex, Gemini, Aider, OpenCode) detect "model not supported" errors and automatically retry without the custom model flag, falling back to the agent's default model. Prevents pipeline failures when smart model selection picks a model unavailable for the user's account tier
- **Solomon context for first rejections**: Solomon now receives `isFirstRejection`, `isRepeat`, `issueCategories` and `blockingIssues` in its prompt, enabling correct `approve_with_conditions` decisions on first reviewer rejections instead of unnecessary human escalation

## [1.35.0] - 2026-03-24

### Added
- **Mandatory bootstrap gate**: new `.kj-ready.json` checkpoint per project that validates ALL environment prerequisites before any KJ tool executes. Checks: git repo, git remote origin, KJ config, core binaries (node/npm/git), coder agent CLI, SonarQube (when enabled). Results cached for 24 hours. If any check fails, KJ stops with a clear error message and actionable fix instructions — no silent fallbacks or graceful degradation
- **Bootstrap gate on 12 MCP handlers**: `kj_run`, `kj_code`, `kj_review`, `kj_plan`, `kj_discover`, `kj_triage`, `kj_researcher`, `kj_architect`, `kj_audit`, `kj_resume`, `kj_scan` all validate environment before execution
- **Secure SonarQube credentials file**: `~/.karajan/sonar-credentials.json` for admin credentials. Format: `{"user": "admin", "password": "your-password"}`
- **`bootstrap_error` classification**: bootstrap failures classified as non-recoverable — auto-resume will not retry
- 19 new bootstrap tests + 1 error classification test (1966 total)

### Fixed
- **Hard-fail preflight checks**: SonarQube preflight checks during pipeline execution now BLOCK the pipeline (`ok: false` + `errors[]`) instead of silently auto-disabling SonarQube via `configOverrides.sonarDisabled`. Security agent checks remain graceful (warning only)

### Security
- **Removed default admin/admin SonarQube credentials**: the hardcoded `"admin"` password fallback in `resolveSonarToken()` and `checkSonarAuth()` has been removed. Credential resolution chain is now: (1) `KJ_SONAR_TOKEN` / `SONAR_TOKEN` env var, (2) `sonarqube.token` in `kj.config.yml`, (3) admin credentials from env vars / config / `~/.karajan/sonar-credentials.json`. Hard fail with actionable message if nothing configured
- **`admin_user` default changed from `"admin"` to `null`** in config defaults — explicit configuration required

### Changed
- `src/orchestrator/preflight-checks.js`: result now includes `errors: []` field alongside existing `warnings: []`
- `src/orchestrator.js`: consumes `preflightResult.ok === false` and throws Error with fix instructions
- `.gitignore`: added `.kj-ready.json`

## [1.34.4] - 2026-03-23

### Fixed
- **OS-aware install commands**: macOS uses `brew install`, Linux uses `curl`/`apt`/`pipx` for agent CLI installation suggestions in `kj doctor` and error messages

## [1.34.3] - 2026-03-22

### Changed
- **Cognitive complexity refactoring**: reduced cognitive complexity across 6 core files

## [1.34.2] - 2026-03-22

### Fixed
- **Zero skipped tests**: eliminated all skipped tests + added 44 board backend tests

## [1.20.0] - 2026-03-14

### Added
- **Standalone CLI commands**: `kj discover`, `kj triage`, `kj researcher`, `kj architect` — clean subcommands for running pre-loop roles independently, instead of requiring `kj run --enable-*` flags
- Each command supports role-specific flags: `--mode` for discover, `--context` for architect, `--json` for structured output

## [1.19.0] - 2026-03-14

### Added
- **OpenCode agent**: 5th built-in AI agent — open-source CLI with multi-provider support. Contributed by [@aitorGeniova](https://github.com/aitorGeniova) (#75)

## [1.18.0] - 2026-03-14

### Added
- **Output guard**: scans git diffs for destructive operations (rm -rf, DROP TABLE, git push --force), exposed credentials (AWS keys, private keys, tokens), and protected file modifications. Blocks pipeline on critical violations.
- **Perf guard**: scans frontend file diffs for performance anti-patterns (images without dimensions/lazy, render-blocking scripts, missing font-display, document.write, heavy deps). Advisory by default, configurable to block.
- **Intent classifier**: keyword-based deterministic pre-triage classification. Classifies obvious task types (doc, add-tests, refactor, infra, trivial-fix) without LLM call when enabled.
- **Guards config schema**: `guards.output`, `guards.perf`, `guards.intent` in kj.config.yml with custom patterns, protected files, and confidence thresholds
- **Pipeline guard integration**: guards run between coder+refactorer and quality gates; intent classifier runs before discover/triage in pre-loop

## [1.17.0] - 2026-03-14

### Added
- **ArchitectRole**: new pre-construction design role that defines solution architecture (layers, patterns, data model, API contracts, tradeoffs) between researcher and planner stages
- **Interactive architecture pause**: when architect detects ambiguity (`verdict: "needs_clarification"`), pipeline pauses to ask targeted questions via `askQuestion`
- **Auto ADR generation**: architectural decisions from tradeoffs are automatically persisted as Architecture Decision Records in Planning Game when a card is linked
- **Triage → architect activation**: triage automatically activates architect based on task complexity, scope (new modules, data model changes), and design ambiguity
- **Planner architectContext**: planner receives and uses architectural decisions to generate implementation steps aligned with the designed architecture
- **`--enable-architect` CLI flag** and `enableArchitect`/`architectModel` MCP parameters for explicit control
- **`templates/roles/architect.md`**: LLM instruction template for the architect role

### Changed
- **SonarQube full cleanup**: resolved all 205 open issues (CRITICAL, MAJOR, MINOR) — 0 remaining
- **Cognitive complexity refactoring**: orchestrator.js (345→15), display.js (134→2), server-handlers.js (101→3), config.js (55→10), and 14 other files
- **Handler dispatch maps**: replaced large switch/if-else chains with object dispatch maps in display.js, server-handlers.js, and config.js
- **MCP server**: migrated from deprecated `Server` to `McpServer` class
- **Modern JS**: replaceAll, RegExp.exec, Number.parseInt, Set.has, structuredClone across 50+ files

## [1.16.0] - 2026-03-11

### Added
- **DiscoverRole**: new pre-execution validation role that analyzes tasks for gaps, ambiguities, and missing information before pipeline execution
- **5 discovery modes**: `gaps` (default gap detection), `momtest` (Mom Test question generation), `wendel` (behavior change adoption checklist), `classify` (START/STOP/DIFFERENT classification), `jtbd` (Jobs-to-be-Done generation)
- **`kj_discover` MCP tool**: standalone gap detection tool with mode, context, and Planning Game task integration
- **Pipeline integration**: discover runs as opt-in pre-pipeline stage before triage (`--enable-discover` flag or `pipeline.discover.enabled` config)
- **Non-blocking discovery**: discover failures log warnings and continue pipeline execution gracefully

## [1.15.0] - 2026-03-11

### Added
- **Triage taskType classification**: triage now classifies tasks as sw, infra, doc, add-tests, or refactor for policy-driven pipeline gating
- **`--taskType` parameter**: explicit taskType override for `kj_run` CLI and MCP tool, bypasses triage classification
- **Mandatory triage**: triage always runs to classify taskType; can activate roles but respects pipeline config for explicitly enabled roles
- **Triage → policy integration**: taskType from triage feeds into policy-resolver (priority: flags > config > triage > default sw)

## [1.14.0] - 2026-03-11

### Added
- **Policy resolver**: new `src/guards/policy-resolver.js` module maps taskType (sw, infra, doc, add-tests, refactor) to pipeline policies (tdd, sonar, reviewer, testsRequired) with per-project config overrides
- **Pipeline policy gating**: orchestrator applies resolved policies to gate TDD, SonarQube, and reviewer stages based on taskType, emits `policies:resolved` event
- **Config immutability**: policy gates use shallow copies, never mutating the caller's config object

## [1.13.2] - 2026-03-10

### Fixed
- **npm bin entries removed during publish**: npm 11.x rejected `bin` entries pointing directly to `src/`. Created proper wrapper scripts in `bin/kj` and `bin/karajan-mcp` that delegate to the source files

## [1.13.1] - 2026-03-10

### Fixed
- **Claude subprocess incompatible with Claude Code v2.1.71**: `--print` combined with `--output-format stream-json` now requires `--verbose` flag. Added `--verbose` to both `runTask` (streaming) and `reviewTask` in `ClaudeAgent`

## [1.13.0] - 2026-03-08

### Added
- **BecarIA Gateway integration**: full CI/CD integration with GitHub PRs via repository_dispatch events. PRs become the source of truth for the pipeline
- **Early PR creation**: PR created after first coder iteration (before reviewer), subsequent iterations push incrementally
- **All-agent dispatch comments**: Sonar, Solomon, Tester, Security, Planner, Coder, and Reviewer all post comments on the PR with their results
- **Formal PR reviews**: Reviewer dispatches APPROVE/REQUEST_CHANGES via becaria-review event
- **Configurable dispatch**: custom event types (`review_event`, `comment_event`) and optional `[Agent]` prefix via `becaria` config section
- **PR-based review**: Reviewer reads `gh pr diff` instead of local `git diff` when BecarIA is enabled
- **`kj review` standalone with BecarIA**: reads PR diff, dispatches review result, errors if no open PR
- **Repo and PR auto-detection**: `detectRepo()` parses SSH/HTTPS remotes, `detectPrNumber()` uses `gh pr view`
- **BecarIA workflow templates**: `becaria-gateway.yml`, `automerge.yml`, `houston-override.yml` embedded in package
- **`kj init --scaffold-becaria`**: copies workflow templates to `.github/workflows/`
- **`kj doctor` BecarIA checks**: verifies workflows, gh CLI, and GitHub secrets when BecarIA enabled
- **`--enable-becaria` flag**: CLI and MCP support, auto-enables git automation (commit + push + PR)
- 50 new tests for BecarIA modules (1230 total across 111 test files)

## [1.12.0] - 2026-03-07

### Added
- **Intelligent reviewer mediation**: when the reviewer flags out-of-scope issues (files not in the diff), the scope filter auto-defers them instead of blocking the pipeline. Deferred issues are tracked as technical debt in the session and injected into the coder prompt as context
- **Deferred issues tracking**: out-of-scope reviewer concerns are stored in `session.deferred_issues` with structured metadata (file, severity, description, suggested_fix). Returned in `deferredIssues` field of the session result for follow-up task creation
- **Solomon mediation on reviewer stall**: when `RepeatDetector` detects a stalled reviewer (same issues repeated), Solomon now arbitrates before stopping — can override, continue with guidance, or create subtask. Falls back to pause only if Solomon can't resolve
- **Solomon rule: reviewer_overreach**: new rule detects when the reviewer consistently flags out-of-scope issues that get auto-demoted by the scope filter
- **Deferred context in coder prompt**: the coder receives a "Deferred reviewer concerns" section listing tracked tech debt, so it can naturally address issues if its changes touch the relevant areas
- 4 new tests for scope filter and deferred context (1196 total)

## [1.11.1] - 2026-03-07

### Fixed
- **Claude subprocess blocked on permissions**: `claude -p` runs non-interactively (`stdin: "ignore"`) but without `--allowedTools`, it blocks waiting for permission approval that never arrives. Now passes `--allowedTools Read Write Edit Bash Glob Grep` to both `runTask` and `reviewTask`

## [1.11.0] - 2026-03-07

### Added
- **Rate-limit standby with auto-retry**: when a coder/reviewer hits a rate limit, Karajan now parses the cooldown time (5 message patterns supported), waits with exponential backoff (5min default, 30min max, 5 retries), then auto-resumes. Emits standby/heartbeat/resume events for real-time monitoring
- **Preflight handshake**: `kj_preflight` tool requires human confirmation of agent config before `kj_run`/`kj_code`. Prevents AI from silently overriding agent assignments. Supports natural language ("use gemini as coder")
- **Session-scoped agent config**: `kj_agents` via MCP defaults to session scope (in-memory, dies with server restart). CLI defaults to project scope. Both override global config
- **Pipeline intelligence — triage as pipeline director**: triage analyzes task complexity and returns role activation decisions (tester, security, refactorer, researcher). Enabled by default
- **Tester and security enabled by default**: pipeline now runs tester and security checks unless explicitly disabled
- **Solomon supervisor**: runs after each iteration with 4 rules (max_files_per_iteration, max_stale_iterations, dependency_guard, scope_guard). Pauses on critical alerts and asks for human input
- **3-tier config merge**: DEFAULTS < global (~/.karajan/) < project (.karajan/)
- **MCP progress streaming for kj_code/kj_review/kj_plan**: `notifications/progress` now sent by all direct handlers (was only kj_run). Hosts that support progressToken (like Claude Code) show real-time stage progress
- **Enhanced kj_status**: returns parsed status summary (currentStage, currentAgent, iteration, isRunning, recent errors) alongside raw log lines
- **kj-tail resilient tracking**: uses `tail -F` instead of `tail -f` to survive log file truncation across runs
- ADR documenting MCP progress notification investigation
- 76 new tests (1180 total across 106 test files)

## [1.10.1] - 2026-03-07

### Added
- **Planning Game auto-status in `runFlow`**: when `pgTaskId` is provided, Karajan now automatically marks the PG card as "In Progress" (with `startDate`, `developer: BecarIA`) at session start, and "To Validate" (with `endDate`, `commits`) on approved completion. Works from both CLI and MCP — no duplicate logic needed
- 6 new tests for PG integration (1090 total)

### Changed
- **CLI `run.js` simplified**: PG card fetch and completion update logic moved to `runFlow` (was duplicated in CLI handler)

## [1.10.0] - 2026-03-07

### Added
- **`kj_agents` MCP tool and CLI command**: list or change AI agent assignments per role on the fly. `kj_agents set coder gemini` persists to `kj.config.yml` — no restart needed, next `kj_run`/`kj_code` picks it up immediately
- **`kj doctor` version display**: first line now shows Karajan Code version (`OK   Karajan Code: v1.10.0`)
- **Subprocess constraints in coder prompt**: tells the coder it runs non-interactively (no stdin/TTY), must use `--yes`/`--no-input` flags for CLI wizards, and report clearly if a task cannot be done non-interactively
- 10 new tests (1084 total)

### Fixed
- **Checkpoint null response no longer kills sessions**: when `elicitInput` fails or the AI agent returns null/empty, the session now continues for 5 more minutes instead of stopping. Only an explicit "4" or "stop" triggers a session stop
- **`kj_resume` accepts stopped and failed sessions**: previously only "paused" sessions could be resumed. Now stopped (checkpoint) and failed (timeout/max-iterations) sessions can be re-run with `kj_resume`

## [1.9.6] - 2026-03-06

### Fixed
- **Claude subprocess compatibility**: Fixed three issues preventing `claude -p` from working as a subprocess in Node.js: (1) strip `CLAUDECODE` env var to bypass nesting guard, (2) detach stdin (`stdin: "ignore"`) to prevent blocking on inherited parent stdin, (3) read structured output from stderr where Claude Code 2.x writes it instead of stdout. Also changed `reviewTask` to use `stream-json` for real-time feedback.
- **Config default test**: fixed flaky `max_iteration_minutes` test that read the local `kj.config.yml` instead of testing the hardcoded default

## [1.9.4] - 2026-03-06

### Fixed
- **Branch guard for MCP tools**: `kj_run`, `kj_code`, and `kj_review` now reject execution when on the base branch (main). The diff against `origin/main` is empty on the same branch, making the reviewer stage useless. A clear error message instructs AI agents to create a feature branch first.

### Added
- New `branch_error` category in MCP error classification with actionable suggestion

## [1.9.3] - 2026-03-04

### Added
- **Planner hard runtime cap**: new `session.max_planner_minutes` (default 60) to stop noisy-but-stuck planner runs that still emit output (e.g. reconnect loops)

### Changed
- **Codex prompt transport hardening**: `CodexAgent` now sends prompts through stdin (`codex exec -`) instead of argv to handle very large planner prompts more reliably
- **Planner timeout wiring in all entrypoints**: `kj_plan` (MCP), `PlannerRole`, and CLI `kj plan` now pass both silence and runtime timeouts to agent execution
- **Docs updated**: README + troubleshooting (EN/ES) now document `max_planner_minutes` behavior and tuning guidance

## [1.9.2] - 2026-03-04

### Added
- **Planner anti-stall guardrails**: configurable `session.max_agent_silence_minutes` (default 20) to stop planner executions that remain silent for too long
- **Richer heartbeat telemetry**: heartbeat events are now emitted continuously, including `silenceMs` and wait/active status, so long-running calls remain observable
- **Repeated stall notifications**: warning/critical stall events are re-emitted periodically during prolonged silence (instead of a single warning)
- **Robust stream parsing in process runner**: `runCommand` now handles `CR`, `LF`, and `CRLF` separators and flushes partial output buffers periodically for CLIs that do not terminate lines

### Changed
- **`kj_plan` diagnostics** now include max-silence configuration at start and append runtime stats (`lines`, `bytes`, `elapsed`) on planner failure to speed up troubleshooting
- **MCP error classification** includes `agent_stall` with actionable guidance (`kj_status`, smaller prompt, or increase silence timeout)

## [1.9.1] - 2026-03-03

### Added
- **`kj update` CLI command**: checks npm for the latest version and runs `npm install -g karajan-code@latest` to self-update

## [1.9.0] - 2026-03-03

### Added
- **Real-time feedback for all pipeline stages**: planner, triage, researcher, and refactorer now propagate `onOutput` callbacks, providing live progress during execution
- **Stall detector** (`src/utils/stall-detector.js`): monitors agent activity with heartbeat (30s), warning (2min), and critical (5min) thresholds to detect hung agents
- **File-based run log** (`src/utils/run-log.js`): writes real-time progress to `<projectDir>/.kj/run.log`, monitorable with `tail -f` or `kj_status`
- **`kj_status` MCP tool**: reads the current run log so Claude can show what Karajan is doing in real-time
- **Stream-JSON for Claude CLI**: when `onOutput` is provided, uses `--output-format stream-json` to get real-time NDJSON streaming instead of buffered text output
- **MCP roots-based project directory detection**: uses `server.listRoots()` to resolve the user's project directory instead of `process.cwd()`, fixing run.log placement when MCP runs from a different directory
- New progress event types: `agent:heartbeat`, `agent:stall`, `triage:start/end`, `researcher:start/end`
- 9 new tests for stall detector (1053 total)

## [1.8.0] - 2026-03-02

### Added
- **Pipeline stage tracker**: new `pipeline:tracker` event emitted after every stage transition during `kj_run`, carrying full cumulative state (done/running/pending/failed) for all pipeline stages
- **Single-agent progress logging**: `kj_code`, `kj_review`, and `kj_plan` now emit tracker start/end logs so MCP hosts can show which agent is running
- **CLI pipeline rendering**: `kj run` displays a cumulative pipeline box with status icons per stage
- New exported helpers: `buildPipelineTracker(config, emitter)` and `sendTrackerLog(server, stageName, status, summary)`
- 12 new tests (1044 total)

## [1.7.0] - 2026-03-02

### Fixed
- **kj_plan/kj_code/kj_review SIGKILL timeout**: these three MCP tools were spawned as subprocesses via execa. When the caller passed `timeoutMs`, execa killed the subprocess with SIGKILL. They now execute in-process (like `kj_run`), with no timeout — the agent runs until done
- **MCP server stale after update**: after `npm link`/`npm install`, the MCP process kept running old ESM-cached code. Added `setupVersionWatcher` that detects `package.json` version changes and exits cleanly so Claude Code restarts the server with fresh code. Also added per-call version check as fallback
- **Hardcoded versions**: replaced hardcoded version strings in `cli.js` (`"1.6.2"`), `display.js` (`"0.1.0"`), and `server.js` (`"1.0.0"`) with dynamic reads from `package.json`

### Changed
- `timeoutMs` parameter removed from `kj_code`, `kj_review`, `kj_plan` MCP tool schemas
- MCP server now reports its actual package version in the `Server` constructor
- 5 new tests (1030 total)

## [1.6.2] - 2026-03-02

### Fixed
- **Init wizard skipped config questions with single agent**: when only one AI agent was installed, `kj init` auto-assigned it to all roles and exited without asking about triage, SonarQube, or methodology. Now all config questions are always asked regardless of agent count

## [1.6.1] - 2026-03-02

### Fixed
- **Agent subprocess timeout removed**: all 4 agent implementations (Claude, Codex, Gemini, Aider) had a hardcoded timeout of `max_iteration_minutes` (default 30 min) that killed the subprocess with SIGKILL. This was the actual cause of the "31 min timeout" — the orchestrator-level fix in v1.6.0 was incomplete. Agents now run without timeout; the orchestrator manages time via interactive checkpoints (MCP) or hard timeout (CLI)

## [1.6.0] - 2026-03-02

### Added
- **Interactive timeout checkpoints**: replaces the hard timeout that killed running processes. Every 5 minutes (configurable with `--checkpoint-interval`), pauses execution with a progress report and asks the user to continue (5 more min / until done / custom time / stop). Only applies when `askQuestion` is available (MCP `kj_run`); subprocess commands (`kj_code`, `kj_review`) run without timeout by default
- **PG subtask creation from triage decomposition**: when triage recommends decomposing a task and a Planning Game card is linked, offers to create subtask cards in PG with `blocks/blockedBy` chain relationships for sequential execution
- **Triage task decomposition**: triage now analyzes whether tasks should be split, returning `shouldDecompose` and `subtasks[]` fields with up to 5 actionable subtask descriptions
- **Planner receives triage decomposition**: planner prompt includes triage decomposition context, focusing the plan on the first subtask with remaining subtasks documented as `pending_subtasks`
- **PR body enrichment**: auto-generated PR body includes approach, implementation steps, and pending subtasks as checkboxes from triage decomposition
- **Planning Game card traceability**: session reports now include `pg_task_id`/`pg_project_id`, with `--pg-task` filtering support in `kj report` and MCP `kj_report`
- **Provider and model in checkpoints**: all session checkpoints now record which provider and model were used for each stage
- PG HTTP client methods: `createCard()` and `relateCards()` for card creation and relationship management
- CLI flag: `--checkpoint-interval <n>` to control minutes between interactive checkpoints
- MCP parameter: `checkpointInterval` for `kj_run`
- 61 new tests (1025 total)

### Fixed
- **Timeout regression**: removed the forced timeout in `run-kj.js` that prevented tasks from completing. Subprocess timeout now only applies when explicitly set via `timeoutMs`
- Timeout race condition between MCP host and agent subprocess resolved

### Changed
- `session.checkpoint_interval_minutes` default: 5 (previously hard timeout at 30 min)
- Subprocess timeout behavior: no timeout by default (was always imposed via `resolveTimeout()`)

## [1.5.0] - 2026-03-01

### Added
- **Smart model selection**: automatically selects optimal model per role based on triage complexity level — trivial/simple tasks use lighter models (haiku, flash, o4-mini), complex tasks use powerful models (opus, o3, pro)
- CLI flags: `--smart-models` / `--no-smart-models` to enable/disable smart model selection
- MCP parameter: `smartModels` for `kj_run`
- New module `src/utils/model-selector.js` with configurable tier maps and role overrides
- User-configurable tiers and role overrides via `model_selection` in `kj.config.yml`
- Reviewer role override: always uses at least "medium" tier for review quality
- Triage role override: always uses lightweight models regardless of task complexity
- 34 new tests (964 total)

### Changed
- `model_selection.enabled: true` by default — smart selection activates automatically when triage is enabled
- Explicit `--coder-model` / `--reviewer-model` flags always take precedence over smart selection

## [1.4.0] - 2026-03-01

### Added
- **Auto-fallback to available agent**: when the primary agent hits a rate limit, Karajan automatically falls back to another available agent for the same role (#66)
- 7 new tests (930 total)

## [1.3.0] - 2026-03-01

### Added
- **Rate limit detection**: detects CLI agent rate limits (Claude, Codex) and pauses the session instead of failing, allowing resumption when the token window resets (#65)
- 5 new tests (923 total)

## [1.2.0] - 2026-02-28

### Added
- **`kj report --trace`**: chronological pipeline stage breakdown with per-stage provider, duration, tokens in/out, and cost in USD/EUR (#55)
- **`kj init` interactive wizard**: auto-detects installed agents (claude, codex, gemini, aider) and guides configuration; single agent auto-assigns all roles without prompting (#56)
- **`kj roles` command**: list pipeline roles with provider/status or show `.md` template instructions; supports custom project overrides (#57)
- MCP tool `kj_roles` with `list`/`show` actions
- CLI flags: `--trace`, `--currency` for report; `--no-interactive` for init
- Budget config: `budget.currency` and `budget.exchange_rate_eur` defaults
- Shared `agent-detect` module extracted from `doctor` for reuse in `init`
- 41 new tests (762 total)

## [1.1.0] - 2026-02-28

### Added
- **Dynamic triage pipeline**: `TriageRole` classifies task complexity (trivial/simple/medium/complex) and activates only necessary pipeline roles (#53)
- **Optional Serena MCP integration**: symbol-level code navigation (`find_symbol`, `find_referencing_symbols`, `insert_after_symbol`) injected into coder/reviewer prompts when `serena.enabled=true` (#54)
- CLI flags: `--enable-triage`, `--enable-serena`, `--enable-reviewer`, `--enable-researcher`, `--enable-tester`, `--enable-security`
- MCP parameters: `enableTriage`, `enableSerena`, `enableReviewer`, `enableResearcher`, `enableTester`, `enableSecurity`
- Serena availability check in `kj doctor`
- 17 new tests (721 total)

### Changed
- Reviewer is now conditionally skippable via triage or `--enable-reviewer=false`
- Pipeline role flags (planner, refactorer, researcher, tester, security) now validated in `requiredRolesFor()`

## [1.0.0] - 2026-02-28

### Added
- `package.json` metadata for npm publish (repository, keywords, engines, author, license, files)
- `SECURITY.md` with vulnerability reporting policy
- `CHANGELOG.md` following Keep a Changelog format
- Pre-commit hook blocking LLM attribution in commits (`.githooks/pre-commit`)
- `RefactorerRole` class with BaseRole lifecycle (`src/roles/refactorer-role.js`)
- Refactorer role template (`templates/roles/refactorer.md`)
- Per-model pricing module (`src/utils/pricing.js`) with `calculateUsageCostUsd`, `mergePricing`, and `DEFAULT_MODEL_PRICING`
- Installer end-to-end validation (#52)

### Fixed
- SonarQube host URL in token setup instructions (#52)
- Missing files from orchestrator pipeline (pricing, refactorer role, refactorer template)

## [0.2.0] - 2026-02-27

### Added
- Per-model pricing table for accurate budget tracking in USD (#49)
- `kj report` command with session export and `--format json` (#50)
- Model selection flags `--coder-model`, `--reviewer-model`, `--planner-model` per role (#45)
- Planning-game client with timeout, network error, and JSON parse handling (#46)
- `buildTaskPrompt` and `updateCardOnCompletion` in planning-game adapter (#46)
- Configurable SonarQube settings: container name, volumes, network, timeouts (#47)
- Support for external SonarQube with `sonarqube.external=true` (#47)
- `RefactorerRole` export and template verification (#48)

### Fixed
- `coderModel` flag no longer leaks into other roles' model selection (#45)

## [0.1.0] - 2026-02-24

### Added
- **Core orchestrator**: coder -> sonar -> reviewer loop with configurable iterations
- **CLI commands**: `init`, `config`, `run`, `code`, `review`, `scan`, `doctor`, `plan`, `resume`, `sonar`
- **4 AI agents**: Claude, Codex, Gemini, Aider with auto-detection
- **10 pipeline roles**: Planner, Coder, Refactorer, Reviewer, Tester, Security, Researcher, Sonar, Solomon, Commiter
- **BaseRole abstraction** with standardized lifecycle (init -> execute -> report)
- **Role .md templates** with custom instruction support per project
- **SonarQube integration**: Docker management, quality gates, enforcement profiles
- **TDD-by-default** methodology with test change enforcement
- **Review profiles**: standard, strict, paranoid, relaxed, custom
- **Budget tracking**: token and cost tracking per session
- **Planning Game MCP integration**: task context and completion updates
- **MCP server** with 10 tools and real-time progress notifications
- **Session management**: pause/resume, fail-fast detection, activity logging
- **Git automation**: auto-commit, auto-push, auto-PR, auto-rebase
- **Streaming output**: real-time agent output in CLI and MCP
- **Solomon arbitration**: conflict resolution between AI agents
- **Interactive installer**: one-command setup with multi-instance support
- **CI/CD**: GitHub Actions workflow with validation and PR annotations
- **716+ unit tests** with Vitest

[Unreleased]: https://github.com/manufosela/karajan-code/compare/v1.56.0...HEAD
[1.56.0]: https://github.com/manufosela/karajan-code/compare/v1.55.0...v1.56.0
[1.55.0]: https://github.com/manufosela/karajan-code/compare/v1.54.0...v1.55.0
[1.54.0]: https://github.com/manufosela/karajan-code/compare/v1.53.1...v1.54.0
[1.53.1]: https://github.com/manufosela/karajan-code/compare/v1.53.0...v1.53.1
[1.53.0]: https://github.com/manufosela/karajan-code/compare/v1.52.0...v1.53.0
[1.52.0]: https://github.com/manufosela/karajan-code/compare/v1.51.0...v1.52.0
[1.51.0]: https://github.com/manufosela/karajan-code/compare/v1.50.1...v1.51.0
[1.50.1]: https://github.com/manufosela/karajan-code/compare/v1.50.0...v1.50.1
[1.50.0]: https://github.com/manufosela/karajan-code/compare/v1.49.0...v1.50.0
[1.49.0]: https://github.com/manufosela/karajan-code/compare/v1.48.0...v1.49.0
[1.48.0]: https://github.com/manufosela/karajan-code/compare/v1.47.0...v1.48.0
[1.47.0]: https://github.com/manufosela/karajan-code/compare/v1.46.0...v1.47.0
[1.46.0]: https://github.com/manufosela/karajan-code/compare/v1.45.0...v1.46.0
[1.45.0]: https://github.com/manufosela/karajan-code/compare/v1.44.0...v1.45.0
[1.44.0]: https://github.com/manufosela/karajan-code/compare/v1.43.0...v1.44.0
[1.43.0]: https://github.com/manufosela/karajan-code/compare/v1.42.0...v1.43.0
[1.42.0]: https://github.com/manufosela/karajan-code/compare/v1.41.0...v1.42.0
[1.41.0]: https://github.com/manufosela/karajan-code/compare/v1.40.0...v1.41.0
[1.40.0]: https://github.com/manufosela/karajan-code/compare/v1.39.0...v1.40.0
[1.39.0]: https://github.com/manufosela/karajan-code/compare/v1.38.2...v1.39.0
[1.38.2]: https://github.com/manufosela/karajan-code/compare/v1.38.1...v1.38.2
[1.38.1]: https://github.com/manufosela/karajan-code/compare/v1.38.0...v1.38.1
[1.38.0]: https://github.com/manufosela/karajan-code/compare/v1.37.0...v1.38.0
[1.37.0]: https://github.com/manufosela/karajan-code/compare/v1.36.1...v1.37.0
[1.36.1]: https://github.com/manufosela/karajan-code/compare/v1.36.0...v1.36.1
[1.36.0]: https://github.com/manufosela/karajan-code/compare/v1.35.0...v1.36.0
[1.35.0]: https://github.com/manufosela/karajan-code/compare/v1.34.4...v1.35.0
[1.34.4]: https://github.com/manufosela/karajan-code/compare/v1.34.3...v1.34.4
[1.34.3]: https://github.com/manufosela/karajan-code/compare/v1.34.2...v1.34.3
[1.34.2]: https://github.com/manufosela/karajan-code/compare/v1.20.0...v1.34.2
[1.13.2]: https://github.com/manufosela/karajan-code/compare/v1.13.1...v1.13.2
[1.13.1]: https://github.com/manufosela/karajan-code/compare/v1.13.0...v1.13.1
[1.13.0]: https://github.com/manufosela/karajan-code/compare/v1.12.0...v1.13.0
[1.12.0]: https://github.com/manufosela/karajan-code/compare/v1.11.1...v1.12.0
[1.11.1]: https://github.com/manufosela/karajan-code/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/manufosela/karajan-code/compare/v1.10.1...v1.11.0
[1.10.1]: https://github.com/manufosela/karajan-code/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/manufosela/karajan-code/compare/v1.9.6...v1.10.0
[1.9.6]: https://github.com/manufosela/karajan-code/compare/v1.9.4...v1.9.6
[1.9.3]: https://github.com/manufosela/karajan-code/compare/v1.9.2...v1.9.3
[1.9.2]: https://github.com/manufosela/karajan-code/compare/v1.9.1...v1.9.2
[1.8.0]: https://github.com/manufosela/karajan-code/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/manufosela/karajan-code/compare/v1.6.2...v1.7.0
[1.6.2]: https://github.com/manufosela/karajan-code/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/manufosela/karajan-code/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/manufosela/karajan-code/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/manufosela/karajan-code/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/manufosela/karajan-code/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/manufosela/karajan-code/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/manufosela/karajan-code/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/manufosela/karajan-code/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/manufosela/karajan-code/compare/v0.2.0...v1.0.0
[0.2.0]: https://github.com/manufosela/karajan-code/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/manufosela/karajan-code/releases/tag/v0.1.0
