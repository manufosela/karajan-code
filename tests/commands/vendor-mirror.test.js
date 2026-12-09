// HU-5614: the copy of the base gets a vendor/ whose Composer files (autoload.php, composer/, bin/) are real copies, so the autoloader computes the project root from the copy, and whose packages link to the working tree's.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mirrorVendor } from "../../src/commands/vendor-mirror.js";

let projectDir, wt, dumped;
const mirror = (dumpAutoload = dumped) => mirrorVendor({ projectDir, wt, dumpAutoload });
const put = (root, path, text) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };
const link = (root, target, path) => { mkdirSync(join(root, path, ".."), { recursive: true }); symlinkSync(target, join(root, path)); };
const composer = (config) => { const text = JSON.stringify({ "require-dev": { "phpunit/phpunit": "^10.5" }, ...(config && { config }) }); put(projectDir, "composer.json", text); put(wt, "composer.json", text); };
const LOCK = JSON.stringify({ packages: [{ name: "phpunit/phpunit", version: "10.5.2" }, { name: "sebastian/diff", version: "5.1.0" }] });
const installVendor = (dir = "vendor") => { // equal locks in both trees, and an installed.json (Composer 2's shape) naming the same packages
  for (const [root, path] of [[projectDir, "composer.lock"], [wt, "composer.lock"], [projectDir, `${dir}/composer/installed.json`]]) put(root, path, LOCK);
  put(projectDir, `${dir}/autoload.php`, "<?php require_once __DIR__ . '/composer/autoload_real.php';\n");
  put(projectDir, `${dir}/README.txt`, "top-level plain file\n");
  put(projectDir, `${dir}/composer/autoload_real.php`, "<?php // AUTOLOAD_REAL\n");
  put(projectDir, `${dir}/composer/nested/deep.php`, "<?php // DEEP\n");
  put(projectDir, `${dir}/bin/phpunit`, "<?php include __DIR__ . '/..'.'/phpunit/phpunit/phpunit';\n");
  put(projectDir, `${dir}/phpunit/phpunit/phpunit`, "<?php // PHPUNIT\n");
  put(projectDir, `${dir}/sebastian/diff/src/Diff.php`, "<?php // DIFF\n");
};
const isLink = (path) => lstatSync(path).isSymbolicLink();
const created = () => readdirSync(wt).filter((name) => name !== "composer.lock").toSorted(); // the base copy's lock is committed, never created
const PHPUNIT = { "require-dev": { "phpunit/phpunit": "^10.5" } };
const apart = (base, working) => { put(wt, "composer.json", JSON.stringify({ ...PHPUNIT, ...base })); put(projectDir, "composer.json", JSON.stringify({ ...PHPUNIT, ...working })); };
const DUMP_FAILED = "composer dump-autoload failed in the base copy";

beforeEach(() => { [projectDir, wt] = [mkdtempSync(join(tmpdir(), "kj-vendor-wt-")), mkdtempSync(join(tmpdir(), "kj-vendor-copy-"))]; dumped = vi.fn(() => ({ status: 0, stderr: "" })); });
afterEach(() => { rmSync(projectDir, { recursive: true, force: true }); rmSync(wt, { recursive: true, force: true }); });

describe("mirrorVendor (HU-5614)", () => {
  it("copies autoload.php, the top-level files, composer/ and bin/ as real files, and links each package to the working tree's", () => {
    composer(); installVendor();
    expect(mirror()).toBeNull();
    for (const file of ["vendor", "vendor/autoload.php", "vendor/README.txt", "vendor/composer", "vendor/composer/autoload_real.php", "vendor/composer/nested/deep.php", "vendor/bin", "vendor/bin/phpunit", "vendor/phpunit", "vendor/sebastian"]) expect(isLink(join(wt, file))).toBe(false);
    expect(readFileSync(join(wt, "vendor/composer/autoload_real.php"), "utf8")).toBe("<?php // AUTOLOAD_REAL\n");
    expect(readFileSync(join(wt, "vendor/bin/phpunit"), "utf8")).toContain("/phpunit/phpunit/phpunit");
    expect(readlinkSync(join(wt, "vendor/phpunit/phpunit"))).toBe(join(projectDir, "vendor/phpunit/phpunit"));
    expect(readlinkSync(join(wt, "vendor/sebastian/diff"))).toBe(join(projectDir, "vendor/sebastian/diff"));
    expect(readFileSync(join(wt, "vendor/sebastian/diff/src/Diff.php"), "utf8")).toBe("<?php // DIFF\n");
  });
  it("mirrors a custom vendor-dir from composer.json's config", () => {
    composer({ "vendor-dir": "lib/deps" }); installVendor("lib/deps");
    expect(mirror()).toBeNull();
    expect(isLink(join(wt, "lib/deps/composer/autoload_real.php"))).toBe(false);
    expect(readlinkSync(join(wt, "lib/deps/phpunit/phpunit"))).toBe(join(projectDir, "lib/deps/phpunit/phpunit"));
    expect(existsSync(join(wt, "vendor"))).toBe(false);
  });
  it.each([["../shared"], ["/abs/vendor"], ["lib/../../out"]])("refuses a vendor-dir %s that leaves the project, creating nothing", (dir) => {
    composer({ "vendor-dir": dir }); installVendor();
    expect(mirror()).toBe("composer's vendor-dir points outside the project");
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a vendor-dir that goes through a link in the base copy, creating nothing outside it", () => {
    const outside = mkdtempSync(join(tmpdir(), "kj-vendor-out-"));
    composer({ "vendor-dir": "deps/vendor" }); installVendor("deps/vendor"); link(wt, outside, "deps");
    expect(mirror()).toBe("composer's vendor-dir goes through a link in the base copy (deps)");
    expect(readdirSync(outside)).toEqual([]);
    rmSync(outside, { recursive: true, force: true });
  });
  it.each([
    ["into another directory of the project", "vendor", ["vendor", "deps"], "deps", "(vendor) into the project (deps)"],
    ["into a nested directory of the project", "vendor", ["vendor", "lib/deps"], "lib/deps", "(vendor) into the project (lib/deps)"],
    ["into the project through a parent directory", "lib/deps", ["lib", "src"], "src/deps", "(lib) into the project (src/deps)"],
    ["onto the project root", "vendor", ["vendor", "."], ".", "(vendor) into the project (.)"],
    ["onto a directory that holds the project", "vendor", ["vendor", ".."], "deps", "(vendor) onto a directory that holds the project"],
  ])("refuses a working-tree vendor-dir that a link redirects %s, despite equal locks and installed packages, creating nothing", (_, dir, [path, target], installed, why) => {
    composer({ "vendor-dir": dir }); installVendor(installed); link(projectDir, target, path);
    expect(mirror()).toBe(`composer's vendor-dir goes through a link in the working tree ${why}`);
    expect(created()).toEqual(["composer.json"]);
    expect(dumped).not.toHaveBeenCalled();
  });
  it("mirrors a working-tree vendor that links outside the project, like a shared cache", () => {
    const outside = mkdtempSync(join(tmpdir(), "kj-vendor-out-"));
    composer(); installVendor(); renameSync(join(projectDir, "vendor"), join(outside, "vendor")); link(projectDir, join(outside, "vendor"), "vendor");
    expect(mirror()).toBeNull();
    expect(realpathSync(join(wt, "vendor/phpunit/phpunit"))).toBe(realpathSync(join(outside, "vendor/phpunit/phpunit")));
    rmSync(outside, { recursive: true, force: true });
  });
  it("refuses a copy whose vendor-dir is a tracked file, not a directory, creating nothing", () => {
    composer({ "vendor-dir": "lib/deps" }); installVendor("lib/deps"); put(wt, "lib/deps", "# TRACKED FILE\n");
    expect(mirror()).toBe("kj could not mirror Composer's vendor into the base copy: ENOTDIR");
    expect(readFileSync(join(wt, "lib/deps"), "utf8")).toBe("# TRACKED FILE\n");
    expect(readdirSync(join(wt, "lib"))).toEqual(["deps"]);
  });
  it("refuses a vendor-dir build/vendor whose build is a tracked file in the copy, creating nothing", () => {
    composer({ "vendor-dir": "build/vendor" }); installVendor("build/vendor"); put(wt, "build", "# TRACKED FILE\n");
    expect(mirror()).toBe("kj could not mirror Composer's vendor into the base copy: ENOTDIR");
    expect(readFileSync(join(wt, "build"), "utf8")).toBe("# TRACKED FILE\n");
  });
  it("does nothing without a composer.json in the copy", () => {
    installVendor();
    expect(mirror()).toBeNull();
    expect(created()).toEqual([]);
  });
  it("leaves a committed vendor in the copy as it is", () => {
    composer(); installVendor(); put(wt, "vendor/autoload.php", "<?php // COMMITTED\n");
    expect(mirror()).toBeNull();
    expect(readdirSync(join(wt, "vendor"))).toEqual(["autoload.php"]);
    expect(readFileSync(join(wt, "vendor/autoload.php"), "utf8")).toBe("<?php // COMMITTED\n");
  });
  it("refuses a copy whose vendor/autoload.php links to the working tree's: it would load the working tree's classes", () => {
    composer(); installVendor(); link(wt, join(projectDir, "vendor/autoload.php"), "vendor/autoload.php");
    expect(mirror()).toBe("the base copy tracks a link inside vendor (autoload.php)");
    expect(readdirSync(join(wt, "vendor"))).toEqual(["autoload.php"]);
  });
  it("refuses a committed vendor that tracks a link: its composer/ would load the working tree's classes", () => {
    composer(); installVendor(); put(wt, "vendor/autoload.php", "<?php // COMMITTED\n"); link(wt, join(projectDir, "vendor/composer"), "vendor/composer");
    expect(mirror()).toBe("the base copy tracks a link inside vendor (composer)");
  });
  it("mirrors into a copy whose vendor holds only a tracked placeholder, keeping the placeholder as it is", () => {
    composer(); installVendor(); put(projectDir, "vendor/.gitignore", "*\n"); put(wt, "vendor/.gitignore", "# TRACKED\n");
    expect(mirror()).toBeNull();
    expect(readFileSync(join(wt, "vendor/.gitignore"), "utf8")).toBe("# TRACKED\n");
    for (const file of ["vendor/autoload.php", "vendor/composer/autoload_real.php", "vendor/bin/phpunit"]) expect(isLink(join(wt, file))).toBe(false);
    expect(readlinkSync(join(wt, "vendor/phpunit/phpunit"))).toBe(join(projectDir, "vendor/phpunit/phpunit"));
    expect(readlinkSync(join(wt, "vendor/sebastian/diff"))).toBe(join(projectDir, "vendor/sebastian/diff"));
  });
  it("merges composer/ into a copy that tracks vendor/composer/.gitignore, keeping the placeholder", () => {
    composer(); installVendor(); put(projectDir, "vendor/composer/.gitignore", "*\n"); put(wt, "vendor/composer/.gitignore", "# TRACKED\n");
    expect(mirror()).toBeNull();
    expect(readFileSync(join(wt, "vendor/composer/.gitignore"), "utf8")).toBe("# TRACKED\n");
    expect(readFileSync(join(wt, "vendor/composer/autoload_real.php"), "utf8")).toBe("<?php // AUTOLOAD_REAL\n");
    expect(isLink(join(wt, "vendor/composer/autoload_real.php"))).toBe(false);
  });
  it("links phpunit/phpunit into a copy that tracks vendor/phpunit/.gitkeep, keeping the placeholder", () => {
    composer(); installVendor(); put(projectDir, "vendor/phpunit/.gitkeep", ""); put(wt, "vendor/phpunit/.gitkeep", "# TRACKED\n");
    expect(mirror()).toBeNull();
    expect(readFileSync(join(wt, "vendor/phpunit/.gitkeep"), "utf8")).toBe("# TRACKED\n");
    expect(readlinkSync(join(wt, "vendor/phpunit/phpunit"))).toBe(join(projectDir, "vendor/phpunit/phpunit"));
  });
  it("refuses a package directory tracked in the copy, creating nothing", () => {
    composer(); installVendor(); put(wt, "vendor/sebastian/diff/README.md", "# TRACKED\n");
    expect(mirror()).toBe("vendor/sebastian/diff is tracked in the base copy; kj cannot tell its files from the installed ones");
    expect(readdirSync(join(wt, "vendor"))).toEqual(["sebastian"]);
  });
  it("refuses a link inside the copy's vendor dir, writing nothing through it", () => {
    const outside = mkdtempSync(join(tmpdir(), "kj-vendor-out-"));
    composer(); installVendor(); link(wt, outside, "vendor/composer");
    expect(mirror()).toBe("the base copy tracks a link inside vendor (composer)");
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(join(wt, "vendor"))).toEqual(["composer"]);
    rmSync(outside, { recursive: true, force: true });
  });
  it("does nothing when the working tree has no vendor", () => {
    composer();
    expect(mirror()).toBeNull();
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a link in bin/: through it PHPUnit would load the working tree's autoloader", () => {
    composer(); installVendor(); rmSync(join(projectDir, "vendor/bin/phpunit")); link(projectDir, "../phpunit/phpunit/phpunit", "vendor/bin/phpunit");
    expect(mirror()).toBe("vendor/bin/phpunit is a link: through it PHPUnit would load the working tree's autoloader");
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a Composer path repository in the project: its working-tree code would run", () => {
    composer(); installVendor(); put(projectDir, "packages/lib/src/Lib.php", "<?php // LIB\n"); link(projectDir, "../../packages/lib", "vendor/acme/lib");
    expect(mirror()).toBe("the Composer package acme/lib is a path repository in the project (packages/lib), its working-tree code would run");
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a package whose real path is the project root: its working-tree code would run", () => {
    composer(); installVendor(); link(projectDir, "../..", "vendor/acme/app");
    expect(mirror()).toBe("the Composer package acme/app is a path repository in the project (.), its working-tree code would run");
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a real package directory whose src links into the working tree: its working-tree code would run", () => {
    composer(); installVendor(); put(projectDir, "src/App.php", "<?php // APP\n"); link(projectDir, "../../../src", "vendor/acme/module/src");
    expect(mirror()).toBe("vendor/acme/module has a link out of vendor (src)");
    expect(created()).toEqual(["composer.json"]);
  });
  it("refuses a package whose link goes to an external directory: a cache there could lead back to the working tree", () => {
    const outside = mkdtempSync(join(tmpdir(), "kj-vendor-out-"));
    composer(); installVendor(); link(projectDir, outside, "vendor/acme/module/lib");
    expect(mirror()).toBe("vendor/acme/module has a link out of vendor (lib)");
    expect(created()).toEqual(["composer.json"]);
    rmSync(outside, { recursive: true, force: true });
  });
  it("refuses a package link to the working tree's vendor/autoload.php: the base copy would load the live autoloader", () => {
    composer(); installVendor(); link(projectDir, "../../autoload.php", "vendor/acme/module/autoload.php");
    expect(mirror()).toBe("vendor/acme/module has a link out of vendor (autoload.php)");
  });
  it("links a package whose inner link stays within vendor", () => {
    composer(); installVendor(); link(projectDir, "../../sebastian/diff", "vendor/acme/module/diff");
    expect(mirror()).toBeNull();
    expect(isLink(join(wt, "vendor/acme/module"))).toBe(true);
  });
  it.each([["the working tree's vendor", "vendor"], ["vendor/bin", "vendor/bin"]])("gives a reason, never throws, for a regular file at %s", (_, path) => {
    composer(); installVendor(); rmSync(join(projectDir, path), { recursive: true }); put(projectDir, path, "# FILE\n");
    expect(mirror()).toBe("kj could not mirror Composer's vendor into the base copy: ENOTDIR");
    expect(dumped).not.toHaveBeenCalled();
  });
  it("links a package whose real path is outside the project", () => {
    const outside = mkdtempSync(join(tmpdir(), "kj-vendor-out-"));
    composer(); installVendor(); link(projectDir, outside, "vendor/acme/ext");
    expect(mirror()).toBeNull();
    expect(realpathSync(join(wt, "vendor/acme/ext"))).toBe(realpathSync(outside));
    rmSync(outside, { recursive: true, force: true });
  });
  it("gives a reason, never throws, when the base copy tracks a directory where Composer installed a file, and runs no Composer", () => {
    composer(); installVendor(); mkdirSync(join(wt, "vendor/composer/installed.json"), { recursive: true });
    expect(mirror()).toMatch(/^kj could not mirror Composer's vendor into the base copy: \S/);
    expect(dumped).not.toHaveBeenCalled();
  });
});

describe("mirrorVendor regenerates the autoloader in the base copy from the copy's own composer.json (HU-5614)", () => {
  it("runs composer dump-autoload once, in the copy, after composer/ is copied and the packages are linked", () => {
    composer(); installVendor();
    const seen = [];
    const dump = (cwd) => { seen.push({ cwd, copied: !isLink(join(cwd, "vendor/composer")) && existsSync(join(cwd, "vendor/autoload.php")), linked: isLink(join(cwd, "vendor/sebastian/diff")) }); return { status: 0, stderr: "" }; };
    expect(mirror(dump)).toBeNull();
    expect(seen).toEqual([{ cwd: wt, copied: true, linked: true }]);
  });
  it("runs Composer with the copy's composer.json and vendor dir, never the live tree's from kj's environment", () => {
    composer({ "vendor-dir": "lib/deps" }); installVendor("lib/deps");
    vi.stubEnv("COMPOSER", join(projectDir, "composer.json")); vi.stubEnv("COMPOSER_VENDOR_DIR", join(projectDir, "lib/deps")); vi.stubEnv("COMPOSER_BIN_DIR", join(projectDir, "bin"));
    try { expect(mirror()).toBeNull(); } finally { vi.unstubAllEnvs(); }
    const env = dumped.mock.calls[0][1];
    expect([env.COMPOSER, env.COMPOSER_VENDOR_DIR, "COMPOSER_BIN_DIR" in env, env.PATH]).toEqual([join(wt, "composer.json"), join(wt, "lib/deps"), false, process.env.PATH]);
  });
  it("leaves a stale PSR-4 mapping of the working tree's generated files behind: the dump rewrites them in the copy", () => {
    apart({ autoload: { "psr-4": { "App\\": "src/" } } }, { autoload: { "psr-4": { "App\\": "lib/" } } }); installVendor();
    put(projectDir, "vendor/composer/autoload_psr4.php", "<?php return array('App\\\\' => array($baseDir . '/lib'));\n");
    const rewrite = (cwd) => { writeFileSync(join(cwd, "vendor/composer/autoload_psr4.php"), "<?php return array('App\\\\' => array($baseDir . '/src'));\n"); return { status: 0, stderr: "" }; };
    expect(mirror(rewrite)).toBeNull();
    expect(readFileSync(join(wt, "vendor/composer/autoload_psr4.php"), "utf8")).toContain("$baseDir . '/src'");
    expect(readFileSync(join(projectDir, "vendor/composer/autoload_psr4.php"), "utf8")).toContain("$baseDir . '/lib'");
  });
  it.each([
    ["a non-zero exit, naming stderr's first line", { status: 1, stderr: "\n  Composer could not find a composer.json file\nmore\n" }, "Composer could not find a composer.json file"],
    ["a non-zero exit with no stderr", { status: 2, stderr: "" }, "exit code 2"],
    ["composer missing from the PATH", { error: Object.assign(new Error("spawnSync composer ENOENT"), { code: "ENOENT" }), status: null }, "composer is not installed or not on the PATH"],
  ])("stays unverified on %s, what it made staying inside the copy", (_, result, why) => {
    composer(); installVendor();
    expect(mirror(() => result)).toBe(`${DUMP_FAILED}: ${why}`);
    expect(created()).toEqual(["composer.json", "vendor"]);
  });
  it("never runs composer when there is nothing to mirror or a check refuses", () => {
    composer();
    expect(mirror()).toBeNull();
    installVendor(); link(projectDir, "../..", "vendor/acme/app");
    expect(mirror()).toMatch(/is a path repository in the project/);
    expect(dumped).not.toHaveBeenCalled();
  });
});

describe("mirrorVendor reuses the working tree's installed packages only where the base would install the same ones (HU-5614)", () => {
  const entries = (pkgs) => pkgs.map(([name, version, reference]) => ({ name, version, ...(reference && { source: { reference } }) }));
  const lock = (root, ...pkgs) => put(root, "composer.lock", JSON.stringify({ packages: entries(pkgs) }));
  const installed = (...pkgs) => put(projectDir, "vendor/composer/installed.json", JSON.stringify({ packages: entries(pkgs) })); // Composer 2's shape
  const LOCK_DIFFERS = "the working tree's Composer dependencies differ from the base copy's (composer.lock)";
  const INSTALLED_DIFFERS = "the working tree's installed Composer packages differ from the base copy's composer.lock (run composer install)";
  it.each([
    ["a lockfile-only version change", () => { lock(wt, ["phpunit/phpunit", "10.5.1"]); lock(projectDir, ["phpunit/phpunit", "10.5.2"]); }],
    ["a changed source reference", () => { lock(wt, ["acme/lib", "dev-main", "aaa"]); lock(projectDir, ["acme/lib", "dev-main", "bbb"]); }],
    ["a changed dist reference of a dist-only package", () => { for (const [root, reference] of [[wt, "aaa"], [projectDir, "bbb"]]) put(root, "composer.lock", JSON.stringify({ packages: [{ name: "acme/lib", version: "1.0.0", dist: { reference } }] })); }],
    ...[["url", "https://example.com/fork/lib.zip"], ["shasum", "bbb"]].map(([key, value]) => [`a changed dist ${key} of the same name and version`, () => { for (const [root, dist] of [[wt, {}], [projectDir, { [key]: value }]]) put(root, "composer.lock", JSON.stringify({ packages: [{ name: "acme/lib", version: "1.0.0", dist: { type: "zip", url: "https://example.com/base/lib.zip", shasum: "aaa", ...dist } }] })); }]),
    ["a changed autoload.psr-4 of the same name, version and references", () => { for (const [root, dir] of [[wt, "src/"], [projectDir, "lib/"]]) put(root, "composer.lock", JSON.stringify({ packages: [{ name: "acme/lib", version: "1.0.0", source: { reference: "aaa" }, autoload: { "psr-4": { "Acme\\": dir } } }] })); }],
  ])("refuses %s, creating nothing", (_, locks) => {
    composer(); installVendor(); locks();
    expect(mirror()).toBe(LOCK_DIFFERS);
    expect(existsSync(join(wt, "vendor"))).toBe(false);
  });
  it("mirrors equal locks whose packages come in a different order", () => {
    composer(); installVendor(); lock(wt, ["phpunit/phpunit", "10.5.2", "abc"], ["sebastian/diff", "5.1.0"]); lock(projectDir, ["sebastian/diff", "5.1.0"], ["phpunit/phpunit", "10.5.2", "abc"]);
    installed(["sebastian/diff", "5.1.0"], ["phpunit/phpunit", "10.5.2", "abc"]);
    expect(mirror()).toBeNull();
    expect(readlinkSync(join(wt, "vendor/phpunit/phpunit"))).toBe(join(projectDir, "vendor/phpunit/phpunit"));
  });
  it.each([
    ["installs another version than both locks say (a branch switch without composer install)", () => installed(["phpunit/phpunit", "10.5.1"])],
    ["has no installed.json", () => rmSync(join(projectDir, "vendor/composer/installed.json"))],
    ["has an unreadable installed.json", () => put(projectDir, "vendor/composer/installed.json", "{ not json")],
  ])("refuses a working tree that %s, creating nothing", (_, setup) => {
    composer(); installVendor(); lock(wt, ["phpunit/phpunit", "10.5.2"]); lock(projectDir, ["phpunit/phpunit", "10.5.2"]); setup();
    expect(mirror()).toBe(INSTALLED_DIFFERS);
    expect(existsSync(join(wt, "vendor"))).toBe(false);
  });
  it("mirrors a Composer 1 installed.json, a bare array, equal to the base lock's packages and packages-dev", () => {
    composer(); installVendor();
    for (const root of [wt, projectDir]) put(root, "composer.lock", JSON.stringify({ packages: entries([["acme/lib", "2.0.0"]]), "packages-dev": entries([["phpunit/phpunit", "10.5.2", "abc"]]) }));
    put(projectDir, "vendor/composer/installed.json", JSON.stringify(entries([["phpunit/phpunit", "10.5.2", "abc"], ["acme/lib", "2.0.0"]])));
    expect(mirror()).toBeNull();
  });
  it.each([["base copy's", () => wt], ["working tree's", () => projectDir]])("refuses an unreadable composer.lock in the %s tree, naming it", (owner, root) => {
    composer(); installVendor(); put(root(), "composer.lock", "{ not json");
    expect(mirror()).toBe(`the ${owner} composer.lock is unreadable: kj cannot tell whether the working tree's Composer dependencies fit the base copy`);
    expect(existsSync(join(wt, "vendor"))).toBe(false);
  });
  it.each([["both trees", () => [wt, projectDir]], ["the base copy", () => [wt]], ["the working tree", () => [projectDir]]])("no locks gives the reason: composer.lock missing from %s, equal requirements from another repository, creating nothing", (_, roots) => {
    apart({ repositories: [{ type: "vcs", url: "https://example.com/base/lib.git" }] }, { repositories: [{ type: "vcs", url: "https://example.com/fork/lib.git" }] }); installVendor();
    for (const root of roots()) rmSync(join(root, "composer.lock"));
    expect(mirror()).toBe("kj needs composer.lock in both the base copy and the working tree to reuse the installed Composer packages");
    expect(created()).toEqual(["composer.json"]);
  });
});
