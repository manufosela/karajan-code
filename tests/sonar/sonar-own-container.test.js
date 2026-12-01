import { describe, expect, it, vi } from "vitest";
import { kjContainerUrl } from "../../src/sonar/own-container.js";

const settings = (hostIp = "127.0.0.1", networks = { karajan_sonar_net: {} }) => ({
  exitCode: 0,
  stdout: JSON.stringify({ Ports: { "9000/tcp": [{ HostIp: hostIp, HostPort: "9000" }] }, Networks: networks }),
});
const ask = (answer, host = "http://localhost:9000") =>
  kjContainerUrl({ host, name: "karajan-sonarqube", network: "karajan_sonar_net", run: vi.fn().mockResolvedValue(answer) });

describe("kjContainerUrl (HU-5199)", () => {
  it("names the container on kj's network, keeping the context path", async () => {
    expect(await ask(settings())).toBe("http://karajan-sonarqube:9000");
    expect(await ask(settings("0.0.0.0"), "http://host.docker.internal:9000/sonar/")).toBe("http://karajan-sonarqube:9000/sonar");
  });

  it.each([
    ["another port", settings(), "http://localhost:9001"],
    ["a remote host", settings(), "http://sonar.internal:9000"],
    ["a host that is not a URL", settings(), "not a url"],
    ["a container outside kj's network", settings("127.0.0.1", { sonarnet: {} })],
    ["a stopped container", { exitCode: 0, stdout: '{"Ports":{},"Networks":{"karajan_sonar_net":{}}}' }],
    ["no such container", { exitCode: 1, stdout: "" }],
    ["unreadable output", { exitCode: 0, stdout: "<none>" }],
  ])("cannot tell it is kj's with %s", async (_, answer, host) => {
    expect(await ask(answer, host)).toBeNull();
  });
});
