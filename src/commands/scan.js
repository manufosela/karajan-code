import { getOpenIssues, getQualityGateStatus } from "../sonar/api.js";
import { runSonarScan } from "../sonar/scanner.js";
import { summarizeIssues } from "../sonar/enforcer.js";
import { sonarKeyMoveNotice } from "../sonar/key-move.js";

export async function scanCommand({ config }) {
  const scan = await runSonarScan(config);
  if (!scan.ok) {
    throw new Error(`Sonar scan failed: ${scan.stderr || scan.stdout}`);
  }

  const moved = await sonarKeyMoveNotice(config, scan);
  if (moved) console.log(moved);

  const gate = await getQualityGateStatus(config, scan.projectKey);
  const issues = await getOpenIssues(config, scan.projectKey);

  console.log(`Project key: ${scan.projectKey}`);
  console.log(`Quality Gate: ${gate.status}`);
  console.log(`Open issues: ${issues.total}`);
  console.log(`By severity: ${summarizeIssues(issues.issues) || "none"}`);
}
