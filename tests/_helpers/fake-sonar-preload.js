// HU-6387: preloaded (--import) in a kj child: a fetch to Sonar's port is answered here, never by a real server.
import { buildResponse } from "../e2e/fixtures/fake-sonar-server.js";
import { fakeToken, userRoutes } from "../scenarios/helpers/sonar-project.js";

const routes = {
  ...userRoutes({ scans: 0, failedScans: 0, issues: [] }),
  "/api/authentication/validate": () => ({ status: 200, body: '{"valid":true}' }),
  "/api/user_tokens/generate": () => ({ status: 200, body: JSON.stringify({ token: fakeToken("good") }) }),
};
const real = globalThis.fetch;

globalThis.fetch = async (input, options) => {
  const url = new URL(input?.url ?? input);
  if (url.port !== "9000" || !["localhost", "127.0.0.1"].includes(url.hostname)) return real(input, options);
  const { status, body } = routes[url.pathname]?.(url.searchParams.get("id")) ?? buildResponse("ok", url);
  return new Response(body, { status });
};
