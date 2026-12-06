// HU-5350: only a token kj pinned is blamed, and only on 401 / Bad credentials.
import { beforeEach, describe, expect, it, vi } from "vitest";

let pin;
beforeEach(async () => {
  vi.resetModules();
  pin = await import("../../src/utils/gh-pin.js");
});

describe("explainGhError", () => {
  it("leaves the message alone when kj pinned no token", () => {
    expect(pin.explainGhError("gh: Bad credentials (HTTP 401)")).toBe("gh: Bad credentials (HTTP 401)");
  });

  it("names the pinned account, its gh config dir and a copyable renewal on bad credentials", () => {
    pin.notePinnedGh("dev-ox", { GH_CONFIG_DIR: "/cfg/gh-ox" });
    const [raw, why, command, how] = pin.explainGhError("GraphQL: Bad credentials").split("\n");
    expect(raw).toBe("GraphQL: Bad credentials");
    expect(why).toMatch(/^the token gh stores for dev-ox in \/cfg\/gh-ox is stale or revoked/);
    expect(command.trim()).toBe("GH_CONFIG_DIR='/cfg/gh-ox' gh auth login --hostname github.com");
    expect(how).toMatch(/^and sign in as dev-ox when the browser asks/);
  });

  it("single-quotes the gh config dir in the command, escaping a quote inside it", () => {
    pin.notePinnedGh("dev", { GH_CONFIG_DIR: "/cfg/it's gh" });
    expect(pin.explainGhError("gh pr view 1 failed: HTTP 401").split("\n")[2].trim()).toBe(String.raw`GH_CONFIG_DIR='/cfg/it'\''s gh' gh auth login --hostname github.com`);
  });

  it("does not blame the token for other gh errors", () => {
    pin.notePinnedGh("dev-ox", { GH_CONFIG_DIR: "/cfg/gh-ox" });
    expect(pin.explainGhError("HTTP 403: Resource not accessible")).toBe("HTTP 403: Resource not accessible");
  });

  it("does not blame the gh token for another service's 401, such as Sonar's", () => {
    pin.notePinnedGh("dev-ox", { GH_CONFIG_DIR: "/cfg/gh-ox" });
    const sonar = "SonarQube authentication failed (HTTP 401) even after auto-recovery.";
    expect(pin.explainGhError(sonar)).toBe(sonar);
  });

  it("falls back to gh's default config dir like gh does", () => {
    pin.notePinnedGh("dev", { XDG_CONFIG_HOME: "/xdg" });
    expect(pin.explainGhError("gh pr view 1 failed: HTTP 401")).toContain("for dev in /xdg/gh is stale");
  });
});
