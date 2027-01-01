// HU-6232: says once that a clone's Sonar key moved from its local key (HU-6231) to its origin remote's.
// The only state is one empty file per local key that has had a good analysis.
import fs from "node:fs";
import path from "node:path";

import { getKarajanHome } from "../utils/paths.js";
import { derivedSonarqubeKeys } from "./project-key.js";
import { isSonarcloudEnabled } from "./sonarcloud.js";

/**
 * The line to say after a scan that ended well, or null. A caller with nobody to say it to passes `canSay: false`:
 * the notice then waits for a later scan. It never throws: this notice cannot block a review.
 */
export async function sonarKeyMoveNotice(config, { projectKey, cwd }, { canSay = true } = {}) {
  if (isSonarcloudEnabled(config)) return null;
  try {
    const { localKey, remoteKey } = await derivedSonarqubeKeys(config, cwd);
    if (!localKey) return null;
    const marker = path.join(getKarajanHome(), "sonar-local-keys", localKey);
    if (projectKey === localKey) {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, "");
      return null;
    }
    if (projectKey !== remoteKey || !canSay) return null;
    // Whoever deletes the file says the line, so two lanes at once say it once; with no file this throws.
    fs.unlinkSync(marker);
    return `sonar: this project is now analysed as ${projectKey}, from its origin remote; its earlier analyses stay under ${localKey}`;
  } catch {
    return null;
  }
}
