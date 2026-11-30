// HU-5157: an expired or missing token is renewed with the saved credentials.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { resolveSonarCredentials, resolveSonarToken, resolveSonarTokenAsync, __resetRenewedSonarTokensForTests } from "../../src/sonar/config-resolver.js";
import { resolveSonarTokenWithFallback } from "../../src/sonar/scanner.js";
import { HOST, VALID, answer, inHome, sonar, tokenIs, useFakeSonar } from "./_fake-sonar.js";

useFakeSonar();
const resolve = (sonarqube = {}) => resolveSonarTokenWithFallback({ sonarqube }, HOST);

describe("sonar token renewal", () => {
  it("uses a valid token as it is", async () => {
    expect(await resolve(tokenIs("good"))).toBe("good");
    expect(sonar.calls).toEqual(["/api/authentication/validate good:"]);
  });

  it.each([["valid:false", answer(200, { valid: false })], ["401", answer(401, {})]])("renews a token rejected with %s, persists it and outranks KJ_SONAR_TOKEN", async (_, rejection) => {
    sonar.logins["stale:"] = rejection;
    Object.assign(process.env, { KJ_SONAR_TOKEN: "stale", SONAR_TOKEN: "stale" });
    expect(await resolve(tokenIs("stale"))).toBe("fresh");
    expect(resolveSonarToken({ sonarqube: tokenIs("stale") })).toBe("fresh");
    expect(JSON.parse(fs.readFileSync(inHome("sonar-credentials.json"), "utf8")).token).toBe("fresh");
    expect(fs.readFileSync(inHome("sonar.token"), "utf8")).toBe("fresh");
    if (process.platform !== "win32") expect(fs.statSync(inHome("sonar.token")).mode & 0o077).toBe(0);
    for (const k of ["KJ_SONAR_TOKEN", "SONAR_TOKEN"]) delete process.env[k];
    __resetRenewedSonarTokensForTests();
    expect(await resolveSonarTokenAsync({})).toBe("fresh"); // the next process
  });

  it("a renewed token belongs to its host and never reaches another one", async () => {
    process.env.KJ_SONAR_TOKEN = "stale";
    const other = { sonarqube: { host: "http://localhost:9001", ...tokenIs("good") } };
    expect(await resolve()).toBe("fresh");
    expect(resolveSonarToken({ sonarqube: { host: "http://host.docker.internal:9000/" } })).toBe("fresh");
    expect(await resolveSonarTokenAsync(other)).toBe("stale");
    delete process.env.KJ_SONAR_TOKEN;
    expect([resolveSonarToken(other), resolveSonarToken()]).toEqual(["good", "fresh"]);
    expect(await resolveSonarTokenWithFallback({ sonarqube: tokenIs("good") }, other.sonarqube.host)).toBe("good"); // a reused server
    expect(sonar.calls).not.toContain("/api/authentication/validate fresh:");
  });

  it("a renewed token belongs to its context path, however the URL is written", async () => {
    const at = (url) => resolveSonarToken({ sonarqube: { host: `https://${url}`, ...tokenIs("good") } });
    expect(await resolveSonarTokenWithFallback({}, "https://example.test/sonar-a")).toBe("fresh");
    expect(["example.test/sonar-a/", "u:p@example.test/sonar-a/?q=1#f", "example.test/sonar-b", "example.test"].map(at)).toEqual(["fresh", "fresh", "good", "good"]);
  });

  it("a missing token is created with the password kj rotated admin to, before the default one", async () => {
    expect((await resolveSonarCredentials({})).passwords).toEqual(["rotated", "admin"]);
    expect(await resolve()).toBe("fresh");
    expect(sonar.calls.at(-1)).toBe("/api/user_tokens/generate admin:rotated");
  });

  it("rotates the default password before creating the token", async () => {
    sonar.logins = { "admin:admin": VALID };
    expect(await resolve(tokenIs("stale"))).toBe("fresh");
    const rotated = fs.readFileSync(inHome("sonar.admin-password"), "utf8");
    expect(rotated).not.toMatch(/^(rotated|admin)\s*$/);
    expect(sonar.calls).toContain("/api/users/change_password admin:admin");
    expect(sonar.calls.filter((c) => c.includes("generate"))).toEqual([`/api/user_tokens/generate admin:${rotated}`]);
  });

  it("reuses the persisted token instead of creating one per process", async () => {
    fs.writeFileSync(inHome("sonar.token"), "good");
    expect(await resolve(tokenIs("stale"))).toBe("good");
    expect(sonar.calls.some((c) => c.includes("generate"))).toBe(false);
  });

  it.each([["a server error", answer(503, {})], ["no answer", "down"], ["an unreadable answer", answer(200, "<html>")]])("keeps the configured token on %s", async (_, doubt) => {
    sonar.logins["mine:"] = doubt;
    expect(await resolve(tokenIs("mine"))).toBe("mine");
    expect(sonar.calls).toHaveLength(1);
  });

  it("an external server gets no credentials: the rejection and one step", async () => {
    await expect(resolve({ ...tokenIs("stale"), external: true })).rejects.toThrow(/external SonarQube at \S+ rejects the Sonar token\. Fix: create one at/);
    await expect(resolve({ external: true })).rejects.toThrow(/none is configured/);
    expect(sonar.calls).toEqual(["/api/authentication/validate stale:"]);
    const under = resolveSonarTokenWithFallback({ sonarqube: { external: true } }, "https://example.com/sonar/?q=1#f");
    await expect(under).rejects.toThrow("create one at https://example.com/sonar/account/security and");
  });

  it("says the real cause and one step, never a secret", async () => {
    sonar.logins["admin:rotated"] = answer(200, { valid: false });
    const error = await resolve(tokenIs("stale")).catch((e) => e);
    expect(error.message).toMatch(/rejects every admin password kj knows\. Fix: set KJ_SONAR_ADMIN_PASSWORD/);
    expect(error.message).not.toMatch(/stale|rotated/);
    sonar.logins["admin:rotated"] = "down";
    await expect(resolve()).rejects.toThrow(/did not answer.*kj sonar start/);
    sonar.logins["admin:rotated"] = VALID;
    sonar.generated =answer(403, {});
    await expect(resolve()).rejects.toThrow(/created no token \(HTTP 403\)/);
  });
});
