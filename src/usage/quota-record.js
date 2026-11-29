// KJC-TSK-1840: the last quota report each provider sent, kept as the provider gave it.
import fs from "node:fs";
import path from "node:path";
import { getKarajanHome } from "../utils/paths.js";

const PROVIDER = /^[a-z][a-z0-9-]*$/;

function quotaFile(provider, home) {
  if (!PROVIDER.test(provider)) throw new Error(`Invalid provider name: ${provider}`);
  return path.join(home, "quota", `${provider}.json`);
}

export function recordQuota(provider, info, { home = getKarajanHome(), now = new Date() } = {}) {
  const file = quotaFile(provider, home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ at: now.toISOString(), info }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readQuota(provider, { home = getKarajanHome() } = {}) {
  try {
    return JSON.parse(fs.readFileSync(quotaFile(provider, home), "utf8"));
  } catch {
    return null;
  }
}
