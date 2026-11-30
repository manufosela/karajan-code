/**
 * HU-5178: the sonar-scanner on a Sonar scenario's PATH. Names the files it indexes in sonar.sources
 * (-D first, then the repo's properties) and submits to the fake server, which accepts its token or not.
 */
import fs from "node:fs";
import path from "node:path";

const { SONAR_HOST_URL: host, SONAR_TOKEN: token, SONAR_SCANNER_OPTS: opts = "" } = process.env;
const properties = fs.existsSync("sonar-project.properties") ? fs.readFileSync("sonar-project.properties", "utf8") : "";
const sources = /-Dsonar\.sources=(\S+)/.exec(opts)?.[1] ?? /^sonar\.sources=(.+)$/m.exec(properties)?.[1] ?? ".";

const filesIn = (entry) => (fs.statSync(entry).isFile()
  ? [path.normalize(entry)]
  : fs.readdirSync(entry).filter((name) => !name.startsWith(".")).flatMap((name) => filesIn(path.join(entry, name))));

const indexed = sources.split(",").flatMap(filesIn).filter((file) => file.endsWith(".js"));
for (const file of indexed) console.log(`DEBUG: '${file}' indexed with language 'js'`);
const res = await fetch(`${host}/api/ce/submit`, { method: "POST", headers: { Authorization: `Basic ${btoa(`${token}:`)}` } });
if (res.ok) console.log(`INFO: More about the report processing at ${host}/api/ce/task?id=${(await res.json()).taskId}`);
else console.error(`ERROR: Error during SonarScanner execution: HTTP ${res.status}`);
process.exitCode = res.ok ? 0 : 2;
