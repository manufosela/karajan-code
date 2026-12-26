// HU-5937: withholdBlocked redacts every blocked line in a full patch (context, added, deleted, headers) before it leaves to a reviewer.
import { describe, expect, it } from "vitest";
import { withholdBlocked } from "../../src/commands/privacy.js";

const WITHHELD = "[line withheld: personal data or a credential]";
const emptyList = { personal: [], allow: [], present: false };

describe("withholdBlocked", () => {
  it("keeps clean lines and non-blocking warnings intact", () => {
    const warnLine = [" const auth", ': "abc1234"'].join("");
    const patch = [
      "diff --git a/src/a.js b/src/a.js",
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "@@ -1,2 +1,2 @@",
      warnLine,
      "-const oldVal = 1;",
      "+const newVal = 2;",
    ].join("\n");

    const res = withholdBlocked(patch, { list: emptyList, config: {} });
    expect(res.text).toBe(patch);
    expect(res.withheld).toEqual([]);
  });

  it("withholds denylisted values and credential shapes across context, added, deleted, and header lines while keeping diff signs", () => {
    const marker = "MARKER_WITHHOLD_CTX";
    const cred = ["sk", "live", "a1B2c3D4".repeat(3)].join("_");
    const patch = [
      `diff --git a/${marker}.js b/${marker}.js`,
      `--- a/${marker}.js`,
      `+++ b/${marker}.js`,
      "@@ -1,4 +1,4 @@",
      ` // ${cred}`,
      `-const oldItem = "${marker}";`,
      `+const newItem = "${cred}";`,
      " const ok = true;",
    ].join("\n");

    const res = withholdBlocked(patch, { list: { personal: [marker], allow: [], present: true }, config: {} });
    const lines = res.text.split("\n");
    expect(lines[0]).toBe(WITHHELD);
    expect(lines[1]).toBe(`-${WITHHELD}`);
    expect(lines[2]).toBe(`+${WITHHELD}`);
    expect(lines[4]).toBe(` ${WITHHELD}`);
    expect(lines[5]).toBe(`-${WITHHELD}`);
    expect(lines[6]).toBe(`+${WITHHELD}`);
    expect(lines[7]).toBe(" const ok = true;");
    expect(res.text).not.toContain(marker);
    expect(res.text).not.toContain(cred);
    expect(JSON.stringify(res.withheld)).not.toContain(marker);
    expect(JSON.stringify(res.withheld)).not.toContain(cred);
    expect(res.withheld).toHaveLength(6);
    expect(res.withheld.find((w) => w.line === 5)?.type).toBe("stripe-key");
  });

  it("respects guards.output.non_secret_assignments and list.allow", () => {
    const jwt = [`eyJ${"a1b2c3d4e5"}`, `eyJ${"f6g7h8i9j0"}`, "sigAbCdEfGhIj"].join(".");
    const cacheLine = [' const cacheNamespace', 'Key = "handoff-cache-namespace-v1";'].join("");
    const patch = [
      "diff --git a/src/cache.js b/src/cache.js",
      "+++ b/src/cache.js",
      "@@ -1,2 +1,2 @@",
      cacheLine,
      ` const allowed = "${jwt}";`,
    ].join("\n");

    const blocked = withholdBlocked(patch, { list: emptyList, config: {} });
    expect(blocked.withheld.map((w) => w.line)).toEqual([4, 5]);
    expect(blocked.text).not.toContain("handoff-cache-namespace-v1");
    expect(blocked.text).not.toContain(jwt);

    const allowed = withholdBlocked(patch, {
      list: { personal: [], allow: [jwt], present: true },
      config: { guards: { output: { non_secret_assignments: ["src/cache.js:cacheNamespaceKey"] } } },
    });
    expect(allowed.withheld).toEqual([]);
    expect(allowed.text).toBe(patch);
  });

  it("withholds a private key block through its END line and stops at the next file header if unclosed", () => {
    const begin = ["-----BEGIN", "RSA PRIVATE", "KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE", "KEY-----"].join(" ");
    const patch = [
      "diff --git a/a.pem b/a.pem",
      "+++ b/a.pem",
      "@@ -1,4 +1,4 @@",
      ` ${begin}`,
      " MIIBOgIBAAJBALeakBodyLineOne",
      ` ${end}`,
      " after-key",
      "diff --git a/b.pem b/b.pem",
      "+++ b/b.pem",
      "@@ -1,2 +1,2 @@",
      `+${begin}`,
      "+UnclosedBodyLineTwo",
      "diff --git a/c.js b/c.js",
      "+++ b/c.js",
      "@@ -1,1 +1,1 @@",
      " const clean = 1;",
    ].join("\n");

    const res = withholdBlocked(patch, { list: emptyList, config: {} });
    const lines = res.text.split("\n");
    expect(lines[3]).toBe(` ${WITHHELD}`);
    expect(lines[4]).toBe(` ${WITHHELD}`);
    expect(lines[5]).toBe(` ${WITHHELD}`);
    expect(lines[6]).toBe(" after-key");
    expect(lines[10]).toBe(`+${WITHHELD}`);
    expect(lines[11]).toBe(`+${WITHHELD}`);
    expect(lines[15]).toBe(" const clean = 1;");
    expect(res.text).not.toContain("MIIBOgIBAAJBALeakBodyLineOne");
    expect(res.text).not.toContain("UnclosedBodyLineTwo");
    expect(res.withheld.filter((w) => w.type === "private-key").map((w) => w.line)).toEqual([4, 5, 6, 11, 12]);
  });

  it("combines multiple blocking types on the same line into one withheld entry", () => {
    const marker = "MARKER_DOUBLE_HIT";
    const cred = ["sk", "live", "a1B2c3D4".repeat(3)].join("_");
    const patch = [
      "diff --git a/src/d.js b/src/d.js",
      "+++ b/src/d.js",
      "@@ -1,1 +1,1 @@",
      ` ${marker} ${cred}`,
    ].join("\n");

    const res = withholdBlocked(patch, { list: { personal: [marker], allow: [], present: true }, config: {} });
    expect(res.withheld).toHaveLength(1);
    expect(res.withheld[0].line).toBe(4);
    expect(res.withheld[0].type).toContain("stripe-key");
    expect(res.withheld[0].type).toContain("denylist");
    expect(res.text).not.toContain(marker);
    expect(res.text).not.toContain(cred);
  });
});
