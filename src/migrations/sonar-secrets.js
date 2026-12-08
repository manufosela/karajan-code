// HU-5579 (ADR 0077, 0078): HU-5570's Sonar secrets migration, once for the home and once per project.
import { migrateHomeSecrets, migrateProjectSecrets } from "../sonar/migrate-secrets.js";

/** @type {import("./runner.js").Migration} */
export const homeSonarSecrets = { id: "2026-12-sonar-secrets-home", run: () => migrateHomeSecrets() };
/** @type {import("./runner.js").Migration} */
export const projectSonarSecrets = { id: "2026-12-sonar-secrets-project", run: (projectDir) => migrateProjectSecrets(projectDir) };
