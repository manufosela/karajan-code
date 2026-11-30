// HU-5147 (#5068): a Laravel-like repo whose Makefile runs PHP in Docker through make variables. The
// hooks must use its targets, never PHP on the host, and say what a hook with no TTY needs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { makeStackProject } from "./helpers/stack-project.js";

const makefile = (dce) => [
  "DC = docker compose",
  `DCE = ${dce}`,
  "lint:", "\t${DCE} vendor/bin/pint --test",
  "test:", "\t${DCE} php artisan test",
  "format-check:", "\t${DCE} vendor/bin/pint --test",
  "",
].join("\n");
const FILES = {
  "composer.json": JSON.stringify({ name: "acme/shop", "require-dev": { "laravel/pint": "^1.0" } }),
  "artisan": "#!/usr/bin/env php\n",
  ".gitignore": "/vendor\n",
  "Makefile": makefile("${DC} exec app"),
};
const PINT = ["vendor/bin/pint", "--test"];
let p;
const hostCalls = () => p.calls().filter(({ name }) => !name.startsWith("docker"));
beforeAll(() => { p = makeStackProject({ files: FILES }); });
afterAll(() => p?.cleanup());

describe("scenario: a PHP repo whose Makefile runs its tools in Docker", () => {
  it("kj harden uses the make targets, warns of each one that needs -T and writes no host PHP step", () => {
    const r = p.harden();
    expect(r.status, r.output).toBe(0);
    const hooks = p.read(".karajan/hooks/pre-commit") + p.read(".karajan/hooks/pre-push");
    const used = ["lint", "format-check", "test"].filter((target) => hooks.includes(`make ${target}`));
    expect(used).toEqual(expect.arrayContaining(["lint", "format-check"]));
    for (const target of used) expect(r.output).toContain(`add -T to \`docker compose exec\` in the ${target} target`);
    expect(hooks).not.toContain("vendor/bin/");
    expect(p.calls()).toEqual([]);
  });

  it("without -T the commit is refused, Docker's own error is visible and no host PHP runs", () => {
    p.git("checkout", "-q", "-b", "feat/HU-0001-shop");
    p.write("app/Shop.php", "<?php\n");
    const r = p.commit("feat: shop");
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("the input device is not a TTY");
    expect(p.calls()).toEqual([{ name: "docker", argv: ["compose", "exec", "app", ...PINT], cwd: fs.realpathSync(p.dir), tty: false }]);
    expect(hostCalls()).toEqual([]);
  });

  it("with -T in the Makefile and kj harden again, the commit passes inside Docker", () => {
    p.write("Makefile", makefile("${DC} exec -T app"));
    const hardened = p.harden();
    expect(hardened.status, hardened.output).toBe(0);
    expect(hardened.output).not.toContain("add -T to");
    p.clearCalls();
    const r = p.commit("feat: shop");
    expect(r.status, r.output).toBe(0);
    expect(p.git("log", "-1", "--format=%s")).toContain("feat: shop");
    // lint, then format-check
    expect(p.calls().map(({ argv }) => argv)).toEqual(Array(2).fill(["compose", "exec", "-T", "app", ...PINT]));
    expect(hostCalls()).toEqual([]);
  });
});
