// HU-5150 (KJC-TSK-1855): one developer uses kj in a repo of a team that does not. In personal mode
// kj harden changes nothing the team versions or sees.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeStackProject } from "./helpers/stack-project.js";

let p;
beforeAll(() => {
  p = makeStackProject({
    files: {
      "package.json": '{"name":"team","scripts":{"test":"true"}}\n',
      "CLAUDE.md": "# The team's own rules\n",
      ".husky/pre-commit": "#!/bin/sh\necho team >> .git/team-hook.log\n",
    },
  });
  fs.chmodSync(path.join(p.dir, ".husky/pre-commit"), 0o755);
  p.git("commit", "-q", "-am", "chore: executable hook");
  p.git("config", "core.hooksPath", ".husky");
  fs.writeFileSync(path.join(p.kjHome, "kj.config.yml"), "harden:\n  personal: true\n");
  p.git("checkout", "-q", "-b", "feat/HU-0001-team");
});
afterAll(() => p?.cleanup());

describe("scenario: personal mode in a repo of a team that does not use kj", () => {
  it("kj harden changes no tracked file and leaves nothing for git status", () => {
    const head = p.git("rev-parse", "HEAD");
    const r = p.harden();
    expect(r.status, r.output).toBe(0);
    expect(r.output).toContain("personal mode");
    expect(p.git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(p.git("rev-parse", "HEAD")).toBe(head);
  });

  // HU-5180: kj harden replaces the clone's core.hooksPath (.husky) with .karajan/hooks, and leaves a shim in .git/hooks.
  it("the team's own hook still runs on a commit", () => {
    expect(p.run("git", ["commit", "-q", "--allow-empty", "-m", "feat: a change"])).toMatchObject({ status: 0 });
    expect(p.read(".git/team-hook.log")).toBe("team\n");
  });
});
