// A fake `kj` on the PATH of a generated-hook run, so the test does not depend on kj being
// installed on the machine (a CI runner has none). Returns the PATH to run the hook with.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SYSTEM_PATH = "/usr/bin:/bin";

const REAL_DATE = ["/usr/bin/date", "/bin/date"].find((p) => fs.existsSync(p));
if (!REAL_DATE) throw new Error("date binary not found in /usr/bin or /bin");
const USES_BSD_DATE = spawnSync(REAL_DATE, ["-d", "@0", "+%Y"]).status !== 0;

// A fake `date` pinned to `isoTimestamp`, first on PATH so tests do not depend on the machine clock.
export const datePath = (parentDir, isoTimestamp, basePath = SYSTEM_PATH) => {
  const epoch = Math.floor(Date.parse(isoTimestamp) / 1000);
  const bin = fs.mkdtempSync(path.join(parentDir, "bin-date-"));
  const flag = USES_BSD_DATE ? `-r ${epoch}` : `-d "@${epoch}"`;
  fs.writeFileSync(path.join(bin, "date"), `#!/bin/sh\nexec "${REAL_DATE}" ${flag} "$@"\n`, { mode: 0o755 });
  return `${bin}:${basePath}`;
};

// A PATH holding only the basics a generated hook needs. A CI runner has go, gofmt and the like
// in /usr/bin, so a test of "tool not installed" cannot lean on the system PATH.
export const bareToolsPath = (parentDir, tools = ["sh", "git", "grep", "sed", "head", "dirname"]) => {
  const bin = fs.mkdtempSync(path.join(parentDir, "bin-bare-"));
  for (const tool of tools) {
    const real = SYSTEM_PATH.split(":").map((dir) => path.join(dir, tool)).find((file) => fs.existsSync(file));
    if (!real) throw new Error(`${tool} not found on ${SYSTEM_PATH}`);
    fs.symlinkSync(real, path.join(bin, tool));
  }
  return bin;
};

// `says`: a line the fake prints first, as kj says why it refuses (HU-4338).
export const fakeKjPath =(parentDir, { exitCode = 0, basePath = SYSTEM_PATH, says = "" } = {}) => {
  const bin = fs.mkdtempSync(path.join(parentDir, "bin-kj-"));
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n${says ? `echo '${says}'\n` : ""}exit ${exitCode}\n`, { mode: 0o755 });
  return `${bin}:${basePath}`;
};
