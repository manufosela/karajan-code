// HU-5157: the recovery of a 401 renews with the saved credentials, against the fake server.
import { beforeEach, describe, expect, it } from "vitest";
import { resolveSonarToken } from "../../src/sonar/config-resolver.js";
import { recoverSonarToken, __resetSonarRecoveryLatchForTests } from "../../src/sonar/token-recovery.js";
import { HOST, VALID, inHome, sonar, tokenIs, useFakeSonar } from "./_fake-sonar.js";

useFakeSonar();
beforeEach(__resetSonarRecoveryLatchForTests);

describe("recoverSonarToken (KJC-BUG-0057)", () => {
  it.each([
    ["the saved password", "admin:rotated", () => ({})],
    ["the bootstrap", "admin:admin", () => ({ savedTo: inHome("sonar.token"), passwordRotated: true })],
  ])("renews with %s and the retry reads the NEW token", async (_, login, extra) => {
    process.env.KJ_SONAR_TOKEN = "stale";
    sonar.logins = { [login]: VALID };
    const config = { sonarqube: { host: HOST, ...tokenIs("stale") } };
    expect(await recoverSonarToken(config)).toEqual({ ok: true, newToken: "fresh", ...extra() });
    expect([resolveSonarToken(config), config.sonarqube.token, process.env.KJ_SONAR_TOKEN]).toEqual(["fresh", "fresh", "stale"]);
    expect((await recoverSonarToken(config)).reason).toMatch(/already attempted/); // latch
  });

  it("when neither works it gives the cause and ONE step, the renewal's", async () => {
    sonar.logins = {};
    const reason = expect.stringMatching(/^admin\/admin login failed; SonarQube at http:\/\/localhost:9000 rejects every .* Fix: set KJ_SONAR_ADMIN_PASSWORD to its current admin password and run kj again$/);
    expect(await recoverSonarToken({})).toEqual({ ok: false, reason });
  });

  it("an external server gets no credentials: the rejection and one step", async () => {
    const recovery = await recoverSonarToken({ sonarqube: { ...tokenIs("stale"), external: true } });
    expect(recovery).toEqual({ ok: false, reason: expect.stringMatching(/rejects the Sonar token\. Fix/) });
    expect(sonar.calls).toEqual([]);
  });
});
