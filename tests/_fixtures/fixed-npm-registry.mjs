// HU-5891: a preload (`node --import`) that makes every kj subprocess read the same npm registry answer.
// The live registry changes between two passes (a release published meanwhile, CDN nodes out of sync), and a
// pin that follows it makes an e2e test flaky. A request to registry.npmjs.org answers a packument holding the
// repo's own version plus two older stable ones; any other URL goes to the original fetch.
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const OLDER = ["1.0.0", "1.1.0"];
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : (input?.url ?? String(input));
  if (new URL(url).hostname !== "registry.npmjs.org") return realFetch(input, init);
  const versions = Object.fromEntries([...OLDER, version].map((v) => [v, {}]));
  return Promise.resolve(new Response(JSON.stringify({ versions }), { status: 200, headers: { "content-type": "application/json" } }));
};
