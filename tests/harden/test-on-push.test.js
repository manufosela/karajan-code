// KJC-TSK-0647: running the FULL suite on every push is redundant when CI
// already runs it per PR, and a source of false reds (suites unstable under
// local parallelism — reproduced in the field). When a CI workflow runs
// tests, harden drops the test command from pre-push unless the repo opts
// back in via package.json `kj.harden.test_on_push: true`.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ciRunsTests, LINE_CONTINUATION, ownTestWorkflow, resolveTestOnPush, runsTests } from "../../src/harden/test-on-push.js";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-top-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function writeWorkflow(content) {
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), content);
}

describe("package manager test scripts (HU-6336)", () => {
  it.each([
    "pnpm run test", "pnpm run test:unit", "pnpm run -s test:unit",
    "pnpm --filter web run test:unit", "yarn run test:unit", "bun run test",
    "bun run test:unit", "pnpm run test:ci", "npm run test:unit", "pnpm test:unit",
    "pnpm test:coverage", "yarn test:cov", "bun test:integration", "pnpm run test:coverage",
    "npm run -w web test", "npm run test -w web", "pnpm -w test", "pnpm -w run test:unit",
    "pnpm run test:unit && echo ok", "pnpm run test -- --coverage",
  ])("recognises the own CI command %s", (cmd) => {
    writeWorkflow(`jobs:\n  t:\n    steps:\n      - run: ${cmd}\n`);
    expect(runsTests(cmd)).toBe(true);
    expect(ownTestWorkflow(dir)).toBe("ci.yml");
  });

  it.each(["pnpm run test:e2e", "yarn run test:watch", "pnpm test:e2e", "yarn test:watch",
    "pnpm test:ui", "pnpm run test:types", "pnpm run build:test", "pnpm run latest", "pnpm add test:unit",
    "pnpm run test.e2e", "pnpm run test/e2e", "yarn run test@web", "npm run -w web test.e2e",
    "npm run -w test", "npm -w test run"])(
    "does not count %s", (cmd) => {
      writeWorkflow(`jobs:\n  t:\n    steps:\n      - run: ${cmd}\n`);
      expect(runsTests(cmd)).toBe(false);
      expect(ownTestWorkflow(dir)).toBeNull();
    },
  );
});

describe("LINE_CONTINUATION", () => {
  it.each(["\\\n", "\\  \t\n", "\\\r\n"])("removes a shell line continuation %j", (continuation) => {
    expect(`MARKER_BEFORE${continuation}MARKER_AFTER`.replaceAll(LINE_CONTINUATION, ""))
      .toBe("MARKER_BEFOREMARKER_AFTER");
  });

  it("leaves ordinary newlines and backslashes intact", () => {
    expect("MARKER_BEFORE\nMARKER_MIDDLE\\x".replaceAll(LINE_CONTINUATION, ""))
      .toBe("MARKER_BEFORE\nMARKER_MIDDLE\\x");
  });
});

describe("ciRunsTests", () => {
  it("true when a workflow runs a test command", () => {
    writeWorkflow("jobs:\n  test:\n    steps:\n      - run: npm test\n");
    expect(ciRunsTests(dir)).toBe(true);
  });

  it("false without workflows or without test steps", () => {
    expect(ciRunsTests(dir)).toBe(false);
    writeWorkflow("jobs:\n  lint:\n    steps:\n      - run: npm run lint\n");
    expect(ciRunsTests(dir)).toBe(false);
  });
});

describe("runsTests: make, docker and other runners (HU-5885)", () => {
  it.each([
    "make test",
    "make check",
    "docker compose run --rm app make test",
    "composer test",
    "./gradlew test",
    "bundle exec rspec",
    "mvn verify",
    "dotnet test",
    "ctest",
    "tox",
  ])("recognises %s", (cmd) => {
    writeWorkflow(`jobs:\n  t:\n    steps:\n      - run: ${cmd}\n`);
    expect(ciRunsTests(dir)).toBe(true);
    expect(runsTests(cmd)).toBe(true);
  });

  it.each(["make test-data", "make latest", "run contest", "latest"])("does not recognise %s", (cmd) => {
    expect(runsTests(cmd)).toBe(false);
  });

  it("still matches pytest-cov when it is run (word boundary at the dash)", () => {
    expect(runsTests("pytest-cov")).toBe(true);
  });

  it.each([
    "pip install nox",
    "pip install tox pytest",
    "pip install pytest",
    "gem install rspec",
    "composer require --dev pestphp/pest",
    "dotnet tool install -g nox",
    "pip install pytest # install; run pytest later",
    "pip install pytest;# install; run pytest later",
  ])("does not treat the install line %s as running tests", (cmd) => {
    writeWorkflow(`jobs:\n  t:\n    steps:\n      - run: ${cmd}\n`);
    expect(runsTests(cmd)).toBe(false);
    expect(ciRunsTests(dir)).toBe(false);
    expect(ownTestWorkflow(dir)).toBeNull();
  });

  it.each(["rm -rf .tox", "echo pytest", "cat rspec.log", "ls vendor/bin/pest"])(
    "does not count a runner name used as an argument: %s", (cmd) => {
      expect(runsTests(cmd)).toBe(false);
    },
  );

  it.each([
    "./vendor/bin/phpunit", "npx vitest run", "CI=1 npm test", "python -m pytest", "poetry run pytest",
    "make test", "./gradlew test", "go test ./...", "cargo test", "sudo env FOO=1 bin/rspec",
  ])("recognises %s in command position", (cmd) => {
    expect(runsTests(cmd)).toBe(true);
  });

  it.each(["FOO=/tmp/pytest npm install", "CACHE=./tox ls", "env FOO=/tmp/pytest ls", "PYTEST_BIN=./venv/bin/pytest"])(
    "does not read an assignment's value as the command: %s", (cmd) => {
      expect(runsTests(cmd)).toBe(false);
    },
  );

  it.each(["CI=1 ./vendor/bin/pest", "FOO=bar bundle exec rspec"])("recognises %s after an assignment", (cmd) => {
    expect(runsTests(cmd)).toBe(true);
  });

  it.each(["nox -s tests", "tox -e py312", "bundle exec rspec", "vendor/bin/pest"])("still recognises %s", (cmd) => {
    expect(runsTests(cmd)).toBe(true);
  });

  it.each(["npm ci && npm test", "pip install -e . && pytest", "pip install nox; nox -s tests"])(
    "recognises the one-liner %s", (cmd) => {
      expect(runsTests(`- run: ${cmd}`)).toBe(true);
    },
  );

  it.each(["# run: npm test", "steps:\n  # - run: npm test\n  - run: npm run lint\n"])(
    "does not count the commented-out step %j", (body) => {
      writeWorkflow(body);
      expect(runsTests(body)).toBe(false);
      expect(ciRunsTests(dir)).toBe(false);
    },
  );

  it.each(["npm test # run the suite", "echo issue#3 && npm test", "curl -fsS https://example.com/#top && npm test"])(
    "recognises %s: only a comment is dropped, never a # inside a word", (cmd) => {
      expect(runsTests(cmd)).toBe(true);
    },
  );

  it("does not count an install chained with a non-test command", () => {
    expect(runsTests("- run: pip install nox && echo done")).toBe(false);
  });

  it("recognises a workflow that installs nox on one line and runs it on the next", () => {
    writeWorkflow("jobs:\n  t:\n    steps:\n      - run: pip install nox\n      - run: nox -s tests\n");
    expect(ciRunsTests(dir)).toBe(true);
    expect(ownTestWorkflow(dir)).toBe("ci.yml");
  });

  it("does not count a multiline install whose continuation line names a runner", () => {
    writeWorkflow("steps:\n  - run: |\n      pip install \\\n        pytest pytest-cov\n");
    expect(runsTests("pip install \\\n  pytest pytest-cov")).toBe(false);
    expect(ciRunsTests(dir)).toBe(false);
    expect(ownTestWorkflow(dir)).toBeNull();
  });

  it.each(["pip install \\  \t\n  pytest", "pip install \\\r\n  pytest"])(
    "joins the continuation in %j (trailing blanks, CRLF)", (body) => {
      expect(runsTests(body)).toBe(false);
    },
  );

  it.each(["pytest \\\n  --cov", "make \\\ntest"])("recognises the continued test command %j", (body) => {
    expect(runsTests(body)).toBe(true);
  });
});

describe("runsTests: only the run of a job step is a command (HU-5885)", () => {
  const wf = (step) => `jobs:\n  t:\n    steps:\n${step}`;

  it.each([
    "      - uses: actions/cache@v4\n        with:\n          path: .tox\n",
    "      - name: run pytest later\n        run: echo hi\n",
  ])("does not count a runner named outside a run: %j", (step) => {
    writeWorkflow(wf(step));
    expect(runsTests(wf(step))).toBe(false);
    expect(ciRunsTests(dir)).toBe(false);
    expect(ownTestWorkflow(dir)).toBeNull();
  });

  it("recognises a tox run and a block run with install then test", () => {
    expect(runsTests(wf("      - run: tox -e py312\n"))).toBe(true);
    expect(runsTests(wf("      - run: |\n          npm ci\n          npm test\n"))).toBe(true);
  });

  it("does not count a workflow that does not parse", () => {
    expect(runsTests("jobs:\n  t: [\n  - run: npm test\n")).toBe(false);
  });
});

describe("runsTests: a run step with a heredoc never counts (HU-5885)", () => {
  const step = (lines) => `      - run: |\n${lines.map((l) => `          ${l}`).join("\n")}\n`;
  const wf = (...steps) => `jobs:\n  t:\n    steps:\n${steps.join("")}`;
  const heredocStep = step(["cat > req.txt <<'EOF'", "tox", "EOF"]);

  it.each([
    ["a heredoc payload that names a runner", ["cat > req.txt <<'EOF'", "tox", "EOF"]],
    ["several heredocs on one line", ["cat <<A <<B", "tox", "A", "tox", "B"]],
    ["a delimiter with a dash", ["cat <<EOF-END", "EOF", "tox", "EOF-END"]],
  ])("does not recognise a run step with %s", (_, lines) => {
    writeWorkflow(wf(step(lines)));
    expect(runsTests(wf(step(lines)))).toBe(false);
    expect(ciRunsTests(dir)).toBe(false);
  });

  it("recognises the workflow by its other step, run: tox -e py", () => {
    const body = wf(heredocStep, "      - run: tox -e py\n");
    writeWorkflow(body);
    expect(runsTests(body)).toBe(true);
    expect(ownTestWorkflow(dir)).toBe("ci.yml");
  });
});

describe("runsTests: kj reads only plain commands (HU-5885)", () => {
  const wf = (cmd) => `jobs:\n  t:\n    steps:\n      - run: |\n          ${cmd}\n`;

  it.each([
    'echo "Available runners; tox or nox"',
    "echo 'a; pytest'",
    'bash -c "npm test"',
    "npm test > out.log",
    "$(which tox)",
    "npm test \\$X",
    "(npm test)",
    "npm test && echo `date`",
  ])("does not recognise %j", (cmd) => {
    expect(runsTests(wf(cmd))).toBe(false);
  });

  it.each([
    "npm test", "npm ci && npm test", "CI=1 npm test", "bundle exec rspec", "./vendor/bin/pest",
    "python -m pytest", "tox -e py312", "make test", "go test ./...", "npm run test:unit",
    "pytest --cov=src", "pytest tests/unit/a.py",
  ])("recognises the plain command %j", (cmd) => {
    expect(runsTests(wf(cmd))).toBe(true);
  });
});

describe("runsTests: a runner in a mode that runs no tests never counts (HU-5896)", () => {
  const wf = (cmd) => `jobs:\n  t:\n    steps:\n      - run: ${cmd}\n`;

  it.each([
    "tox --notest", "nox --list-sessions", "nox -l", "pytest --collect-only",
    "jest --listTests", "go test -list .", "vitest --help", "pytest -q --co",
  ])("does not recognise %j", (cmd) => {
    expect(runsTests(wf(cmd))).toBe(false);
  });

  it.each(["go test -list=Test ./...", "pytest --co=x"])("does not recognise the option with its value after = (%j)", (cmd) => {
    expect(runsTests(wf(cmd))).toBe(false);
  });

  it.each([
    "tox -e py312", "nox -s tests", "pytest -q", "go test ./...", "go test -run=TestX ./...",
  ])("still recognises %j", (cmd) => {
    expect(runsTests(wf(cmd))).toBe(true);
  });
});

describe("resolveTestOnPush", () => {
  it("CI runs tests → pre-push drops the test command (with reason)", () => {
    writeWorkflow("jobs:\n  t:\n    steps:\n      - run: vitest run\n");
    const res = resolveTestOnPush({ projectDir: dir, repoCfg: {}, testCmd: "npm test" });
    expect(res.testCmd).toBeNull();
    expect(res.reason).toMatch(/CI/);
  });

  it("explicit opt-in keeps tests on push even with CI", () => {
    writeWorkflow("jobs:\n  t:\n    steps:\n      - run: vitest run\n");
    const res = resolveTestOnPush({ projectDir: dir, repoCfg: { test_on_push: true }, testCmd: "npm test" });
    expect(res.testCmd).toBe("npm test");
  });

  it("no CI → tests stay on push (last safety net)", () => {
    const res = resolveTestOnPush({ projectDir: dir, repoCfg: {}, testCmd: "npm test" });
    expect(res.testCmd).toBe("npm test");
  });
});
