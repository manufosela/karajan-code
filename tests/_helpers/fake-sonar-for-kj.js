/**
 * HU-6387: what a kj child process needs to end its Sonar step with no machine involved. Its bin folder gets a
 * docker that starts nothing, a curl that answers for the Sonar server and a scanner; a preload answers kj's
 * fetches to port 9000. The real docker and the real server are out of reach, and nothing is left running.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { removeFolder } from "./remove-folder.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCANNER = path.resolve(HERE, "..", "scenarios", "helpers", "fake-sonar-scanner.js");
export const SONAR_PRELOAD = pathToFileURL(path.join(HERE, "fake-sonar-preload.js")).href;

const realCurl = () => (process.env.PATH ?? "").split(path.delimiter)
  .map((dir) => path.join(dir, "curl")).find((file) => fs.existsSync(file));

// The two probes of kj: the HTTP code alone (`-w %{http_code}`) or the status body. Other hosts are not Sonar's.
const curlScript = () => {
  const real = realCurl();
  return `#!/bin/sh
case "$*" in
  *%{http_code}*/api/system/status*) printf 200 ;;
  */api/system/status*) printf '{"status":"UP"}' ;;
  *:9000*) exit 7 ;;
  *) ${real ? `exec "${real}" "$@"` : "exit 7"} ;;
esac
`;
};

/** Writes the fakes in `bin`, which must come first in the child's PATH. */
export function addFakeSonarTools(bin) {
  const tools = {
    docker: "#!/bin/sh\nexit 1\n",
    curl: curlScript(),
    "sonar-scanner": `#!/bin/sh\nNODE_OPTIONS= exec "${process.execPath}" --import "${SONAR_PRELOAD}" "${SCANNER}" "$@"\n`,
  };
  for (const [name, script] of Object.entries(tools)) fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
}

/** The env of a child that uses the fakes: the machine's Sonar settings go, the preload comes. */
export function fakeSonarEnv(env) {
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(KJ_)?SONAR_/.test(name)));
  return { ...own, NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${SONAR_PRELOAD}`].filter(Boolean).join(" ") };
}

let shared;
/** One bin folder for the children that have no project of their own (runKj). */
export function sharedFakeSonarBin() {
  if (!shared) {
    shared = fs.mkdtempSync(path.join(os.tmpdir(), "kj-fake-sonar-"));
    process.once("exit", () => removeFolder(shared));
    addFakeSonarTools(shared);
  }
  return shared;
}
