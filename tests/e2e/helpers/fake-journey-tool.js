import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const [name, ...argv] = process.argv.slice(2);
const { KJ_JOURNEY_FILES: filesDir, KJ_JOURNEY_LOG: logFile, KJ_POLICY_ROLE: role } = process.env;
const read = (file) => fs.readFileSync(path.join(filesDir, file), "utf8");
const writeTarget = (rel, src) => {
  const dst = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, read(src));
};

if (argv[0] === "--version" && !["curl", "wget"].includes(name)) {
  console.log(`${name} 1.0.0`);
  process.exit(0);
}
fs.appendFileSync(logFile, `${JSON.stringify({ name, role: role ?? null, argv, cwd: process.cwd() })}\n`);

if (name === "curl" || name === "wget") {
  const urls = argv.filter((arg) => /^https?:\/\//i.test(arg));
  if (name === "curl" && urls.length === 1 && urls[0].startsWith(`${process.env.KJ_FAKE_ORIGIN}/`)) {
    const result = spawnSync(process.env.KJ_REAL_CURL, argv, { stdio: "inherit" });
    process.exit(result.status ?? 1);
  }
  console.error(`${name}: (6) Could not resolve host`);
  process.exit(6);
} else if (name === "claude") {
  if (role === "commiter") console.log(JSON.stringify({ type: "result", result: read("commit-msg.json") }));
  else if (argv[0] === "mcp") process.exit(0);
  else {
    writeTarget("src/add.js", "add.js");
    console.log(JSON.stringify({ type: "result", result: "wrote src/add.js" }));
  }
} else if (name === "agy") {
  writeTarget("tests/add.test.js", "add.test.js");
  console.log(JSON.stringify({ status: "SUCCESS", response: "wrote tests/add.test.js" }));
} else if (name === "codex") {
  process.stdout.write(read("review.json"));
} else if (name === "gh") {
  if (argv[0] === "pr" && argv[1] === "view") process.stderr.write("no pull requests found for branch\n");
  process.exitCode = 1;
}
