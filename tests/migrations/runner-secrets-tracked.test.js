// HU-5579 (ADR 0077, 0078): the project migration runner reports a tracked .karajan/kj.config.yml
// with HU-5564's untrack command without running it, and runs HU-5570's home and project secrets migrations.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getKjConfigHygieneChecks } from "../../src/checks/kj-config-hygiene.js";
import { runProjectMigrations } from "../../src/migrations/runner.js";

let tmp, home;
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text, "utf8"); return file; };
const ymlBlock = (section, entries) => `${section}:\n${entries.map(([k, v]) => `  ${k}: ${v}\n`).join("")}`;
const [HOME_ONE, REPO_A_TWO, FAIL_HOME, FAIL_REPO] = ["MARKER_HOME_ONE", "MARKER_REPO_A_TWO", "MARKER_FAIL_HOME", "MARKER_FAIL_REPO"]; // no literal reads as a hardcoded secret
const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const makeRepo = (name, gitignore) => {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q"); git(dir, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init");
  if (gitignore !== undefined) write(join(dir, ".gitignore"), gitignore);
  return dir;
};
const doctorUntrackCmd = async (projectDir) => {
  const { fix } = await getKjConfigHygieneChecks({ projectDir }).find((c) => c.name === "kj-config-git").detect();
  return fix?.match(/git -C [^\n]*rm --cached -- \.karajan\/kj\.config\.yml/)?.[0] ?? null;
};

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "kj-migrations-hu5579-")));
  home = join(tmp, "home"); mkdirSync(home, { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "KJ_SONARCLOUD_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(tmp, "gitconfig")); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1"); vi.stubEnv("XDG_CONFIG_HOME", tmp);
  return () => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); };
});

describe("runProjectMigrations — tracked kj.config.yml and Sonar secrets (HU-5579)", () => {
  it("reports a tracked .karajan/kj.config.yml with kj doctor's untrack command without running it, and stays silent when untracked or outside git", async () => {
    const repo = makeRepo("it's repo", ".karajan/*\n"), body = "coder: claude\n# MARKER_TRACKED_CFG\n";
    const cfg = write(join(repo, ".karajan", "kj.config.yml"), body);
    git(repo, "add", ".gitignore"); git(repo, "add", "-f", ".karajan/kj.config.yml"); git(repo, "commit", "-q", "--no-gpg-sign", "-m", "track");
    const headBefore = git(repo, "rev-parse", "HEAD"), expectedCmd = await doctorUntrackCmd(repo);

    const res = await runProjectMigrations(repo);
    expect([Boolean(expectedCmd), res.failures]).toEqual([true, []]);
    expect(res.reports).toEqual([expect.stringContaining(expectedCmd)]);
    expect([git(repo, "ls-files", "--", ".karajan/kj.config.yml").trim(), git(repo, "status", "--porcelain"), git(repo, "rev-parse", "HEAD"), readFileSync(cfg, "utf8")])
      .toEqual([".karajan/kj.config.yml", "", headBefore, body]);

    const untracked = makeRepo("untracked", ".karajan/*\n"), plain = join(tmp, "plain");
    write(join(untracked, ".karajan", "kj.config.yml"), "coder: claude\n"); write(join(plain, ".karajan", "kj.config.yml"), "coder: claude\n");
    expect([await runProjectMigrations(untracked), await runProjectMigrations(plain)]).toEqual([{ reports: [], failures: [] }, { reports: [], failures: [] }]);
  });

  it("reports a tracked .karajan/kj.config.yml alongside retiring !.karajan/kj.config.yml in .gitignore, leaving the config tracked", async () => {
    const repo = makeRepo("both", ".karajan/*\n!.karajan/kj.config.yml\n");
    write(join(repo, ".karajan", "kj.config.yml"), "coder: claude\n");
    git(repo, "add", ".gitignore"); git(repo, "add", "-f", ".karajan/kj.config.yml"); git(repo, "commit", "-q", "--no-gpg-sign", "-m", "both");
    const expectedCmd = await doctorUntrackCmd(repo), res = await runProjectMigrations(repo);

    expect([Boolean(expectedCmd), res.failures, readFileSync(join(repo, ".gitignore"), "utf8"), git(repo, "ls-files", "--", ".karajan/kj.config.yml").trim()])
      .toEqual([true, [], ".karajan/*\n", ".karajan/kj.config.yml"]);
    expect(res.reports).toHaveLength(2);
    expect(res.reports).toEqual(expect.arrayContaining([expect.stringContaining(".gitignore"), expect.stringContaining(expectedCmd)]));
  });

  it("runs migrateHomeSecrets() once for the home and migrateProjectSecrets(projectDir) once per project, recording both in the ledger and returning every line", async () => {
    const globalYml = write(join(home, "kj.config.yml"), `# MARKER_HOME_COMMENT\ncoder: claude\n${ymlBlock("sonarqube", [["host", "http://localhost:9000"], ["token", "MARKER_HOME_ONE"]])}`);
    const repoA = makeRepo("repo-a", ".karajan/*\n"), repoB = makeRepo("repo-b", ".karajan/*\n");
    const aProj = write(join(repoA, ".karajan", "kj.config.yml"), ymlBlock("sonarcloud", [["token", "MARKER_REPO_A_ONE"]]));
    const aLocal = write(join(repoA, ".karajan", "kj.config.local.yml"), ymlBlock("sonarqube", [["admin_password", "MARKER_REPO_A_TWO"]]));
    const bProjText = ymlBlock("sonarqube", [["token", "MARKER_REPO_B_ONE"]]);
    const bProj = write(join(repoB, ".karajan", "kj.config.yml"), bProjText);
    const bLocal = write(join(repoB, ".karajan", "kj.config.local.yml"), ymlBlock("sonarcloud", [["token", "MARKER_REPO_B_TWO"]]));

    const resA = await runProjectMigrations(repoA);
    expect([resA.failures, resA.reports.length]).toEqual([[], 3]);
    expect(resA.reports).toEqual(expect.arrayContaining([
      `${globalYml}: sonarqube.token moved to the Karajan home`,
      `${aProj}: sonarcloud.token moved to the Karajan home`,
      `${aLocal}: sonarqube.admin_password moved to the Karajan home`,
    ]));
    expect([readJson(join(home, "sonar-credentials.json")), existsSync(join(home, "sonarcloud.token")) ? readFileSync(join(home, "sonarcloud.token"), "utf8").trim() : null, readFileSync(globalYml, "utf8")])
      .toEqual([{ token: HOME_ONE, password: REPO_A_TWO }, "MARKER_REPO_A_ONE", "# MARKER_HOME_COMMENT\ncoder: claude\nsonarqube:\n  host: http://localhost:9000\n"]);
    const ledgerA = readJson(join(home, "migrations.json")), keyA = realpathSync(join(repoA, ".git")), withoutA = structuredClone(ledgerA);
    delete withoutA?.projects?.[keyA];
    const hasHomeRecord = Object.values(withoutA?.projects ?? {}).some((v) => v && Object.keys(v).length > 0)
      || Object.entries(withoutA ?? {}).some(([k, v]) => k !== "projects" && v && Object.keys(v).length > 0);
    expect([Boolean(ledgerA?.projects?.[keyA]), hasHomeRecord]).toEqual([true, true]);

    const lateHome = ymlBlock("sonarqube", [["admin_password", "MARKER_LATE_HOME"]]);
    write(globalYml, lateHome);
    const resB = await runProjectMigrations(repoB);
    expect([resB.failures, resB.reports.length]).toEqual([[], 2]);
    expect(resB.reports).toEqual(expect.arrayContaining([
      `${bProj}: sonarqube.token stays, it differs from the one in effect (ADR 0078)`,
      `${bLocal}: sonarcloud.token stays, it differs from the one in effect (ADR 0078)`,
    ]));
    expect([readFileSync(globalYml, "utf8"), readFileSync(bProj, "utf8"), readJson(join(home, "sonar-credentials.json")), existsSync(join(home, "sonarcloud.token")) ? readFileSync(join(home, "sonarcloud.token"), "utf8").trim() : null])
      .toEqual([lateHome, bProjText, { token: HOME_ONE, password: REPO_A_TWO }, "MARKER_REPO_A_ONE"]);

    const laneA = join(tmp, "lane-a"), lateProj = ymlBlock("sonarcloud", [["token", "MARKER_LATE_REPO"]]);
    git(repoA, "worktree", "add", "-q", laneA);
    const laneProj = write(join(laneA, ".karajan", "kj.config.yml"), lateProj);
    expect([await runProjectMigrations(laneA), readFileSync(laneProj, "utf8")]).toEqual([{ reports: [], failures: [] }, lateProj]);
  });

  it("does not record a failed secrets migration, leaks no file content or secret, and retries once the failure is cleared", async () => {
    write(join(home, "migrations.json"), JSON.stringify({ projects: {} }));
    const creds = write(join(home, "sonar-credentials.json"), "not json MARKER_CORRUPT_BODY");
    const globalText = ymlBlock("sonarqube", [["token", "MARKER_FAIL_HOME"]]), globalYml = write(join(home, "kj.config.yml"), globalText);
    const repo = makeRepo("fail-secrets", ".karajan/*\n"), projText = ymlBlock("sonarqube", [["admin_password", "MARKER_FAIL_REPO"]]);
    const projYml = write(join(repo, ".karajan", "kj.config.yml"), projText);

    const first = await runProjectMigrations(repo), failureText = first.failures.join("\n");
    expect([first.failures.length > 0, ["MARKER_CORRUPT_BODY", "MARKER_FAIL_HOME", "MARKER_FAIL_REPO"].some((m) => failureText.includes(m))]).toEqual([true, false]);
    expect([readFileSync(globalYml, "utf8"), readFileSync(projYml, "utf8")]).toEqual([globalText, projText]);

    rmSync(creds);
    const second = await runProjectMigrations(repo);
    expect([second.failures, second.reports.length]).toEqual([[], 2]);
    expect(second.reports).toEqual(expect.arrayContaining([
      `${globalYml}: sonarqube.token moved to the Karajan home`,
      `${projYml}: sonarqube.admin_password moved to the Karajan home`,
    ]));
    expect([readJson(creds), await runProjectMigrations(repo)]).toEqual([{ token: FAIL_HOME, password: FAIL_REPO }, { reports: [], failures: [] }]);
  });
});
