import { createServer } from "node:http";
import { PassThrough, Readable } from "node:stream";
import { expect, it } from "vitest";
import { loginLinear } from "../../packages/board-linear/src/index.js";
import { askAtTty, browserCommand } from "../../src/cli/register-login.js";
const login = (openBrowser) => loginLinear({ clientId: `made-up-${process.pid}`, env: {}, fetch: async () => new Response("", { status: 500 }), openBrowser, print: () => {}, timeoutMs: 3000, port: 41916 });
it("answers 400 to a malformed target and to another state, keeps waiting for its own, whose page sends the person back to the terminal, and never awaits the launcher", async () => {
  const answers = [], openBrowser = async (url) => { for (const path of ["//[", "/callback?code=c&state=other", `/callback?code=c&state=${new URL(url).searchParams.get("state")}`]) answers.push(await fetch(`http://127.0.0.1:41916${path}`).then(async (res) => [res.status, await res.text()])); await new Promise(() => {}); }; // a launcher that never returns
  await expect(login(openBrowser)).rejects.toThrow(/token exchange \(HTTP 500\)/);
  await expect.poll(() => answers).toEqual([[400, ""], [400, expect.stringMatching(/not from the sign-in in progress/)], [200, expect.stringMatching(/authorization received.*return to the terminal/i)]]);
});
it("starts no login while another process holds [::1] on its port, so the browser never opens and 127.0.0.1 stays free for the next login, which takes its callback on [::1]", async ({ skip }) => {
  const opened = [], squatter = await new Promise((done, fail) => { const server = createServer().once("error", fail).listen({ port: 41916, host: "::1", ipv6Only: true }, () => done(server)); }).catch((err) => skip(["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(err.code), "this host has no IPv6 loopback") ?? Promise.reject(err));
  await expect(login((url) => opened.push(url)).finally(() => squatter.close()).catch((err) => ({ refusal: err.message, opened }))).resolves.toEqual({ refusal: expect.stringMatching(/port 41916 on ::1 is not free.*EADDRINUSE/), opened: [] });
  await expect(login((url) => fetch(`http://[::1]:41916/callback?code=c&state=${new URL(url).searchParams.get("state")}`))).rejects.toThrow(/token exchange \(HTTP 500\)/);
});
it("takes stdin ending at the client id prompt (Ctrl+D, an empty file) as no answer, so the login stops saying how to give it", () => expect(loginLinear({ env: { KARAJAN_HOME: `${import.meta.dirname}/no-karajan-home` }, isTTY: true, prompt: (q) => askAtTty(q, { input: Readable.from([]), output: new PassThrough() }), openBrowser: () => {} })).rejects.toThrow(/LINEAR_CLIENT_ID.*--client-id/));
it.each(["https://linear.app/oauth/authorize?client_id=c&response_type=code&state=s"])("hands %s to rundll32 whole on Windows, never to cmd.exe", (url) => expect(browserCommand(url, "win32")).toEqual({ command: "rundll32", args: ["url.dll,FileProtocolHandler", url] }));
