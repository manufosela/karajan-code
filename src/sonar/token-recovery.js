// Sonar 401 auto-recovery — KJC-BUG-0057 / v2.19.2.
//
// When the Sonar API returns 401 (token missing / invalid / expired / revoked)
// and we still have admin/admin (or a user/pass we saved at `kj init` time),
// regenerate the analysis token VIA THE REST API and persist it. The caller
// retries the original request once with the new token.
//
// Programmatic, no LLM involvement. The whole point of the user feedback was
// that this is plumbing, not a decision: Karajan has the credentials to
// re-bootstrap and should do it without asking.

import { bootstrapSonarToken } from "./token-bootstrap.js";
import { saveSonarToken } from "./credentials.js";
import { rememberRenewedToken, resolveSonarHost, resolveSonarqubeToken, serverAddress } from "./config-resolver.js";
import { externalTokenReason, renewSonarToken } from "./token-renewal.js";

// Per-process latch: a single Sonar run that 401s on every endpoint must
// only trigger ONE bootstrap attempt — not one per endpoint. The latch
// resets when the process exits.
let _recoveryAttempted = false;

/**
 * @internal Reset the latch between tests (mirrors __resetKjHomeWarningForTests).
 */
export function __resetSonarRecoveryLatchForTests() {
  _recoveryAttempted = false;
}

/**
 * Attempt to re-bootstrap the Sonar token after a 401. Mutates `config`
 * in place when successful so the immediate retry picks up the new token.
 *
 * @param {object} config       Karajan config (will be mutated on success).
 * @param {object} [logger]
 * @returns {Promise<{ ok: boolean, reason?: string, newToken?: string, savedTo?: string, passwordRotated?: boolean }>}
 */
export async function recoverSonarToken(config, logger = null) {
  if (_recoveryAttempted) {
    return { ok: false, reason: "recovery already attempted in this process" };
  }
  _recoveryAttempted = true;

  const host = resolveSonarHost(config?.sonarqube?.host);
  if (config?.sonarqube?.external === true) return { ok: false, reason: externalTokenReason(host, resolveSonarqubeToken(config)) };
  logger?.warn?.(`[sonar-recovery] 401 from ${serverAddress(host)}, attempting token re-bootstrap`);

  const boot = await bootstrapSonarToken({ host });
  const result = boot.ok ? await adoptBootstrap(boot, logger) : await renewInstead(config, host, boot.reason);
  if (!result.ok) return result;

  // The caller's retry sees the new token, even with KJ_SONAR_TOKEN set (it outranks config).
  rememberRenewedToken(host, result.newToken);
  config.sonarqube = config.sonarqube || {};
  config.sonarqube.token = result.newToken;
  logger?.info?.("[sonar-recovery] new token in force, retrying original request");
  return result;
}

// token-bootstrap.js wrote sonar.token; the resolver also reads the structured credentials file.
async function adoptBootstrap(boot, logger) {
  if (boot.passwordRotationError) logger?.warn?.("[sonar-recovery] admin password NOT rotated: admin/admin is still active");
  try {
    await saveSonarToken(boot.token);
  } catch (err) {
    logger?.warn?.(`[sonar-recovery] persist to sonar-credentials.json failed (non-blocking): ${err.message}`);
  }
  return { ok: true, newToken: boot.token, savedTo: boot.savedTo, passwordRotated: boot.passwordRotated };
}

// HU-5157: the saved password. Of the bootstrap's reason only the login cause is safe and not a second step.
async function renewInstead(config, host, bootReason) {
  try {
    return { ok: true, newToken: await renewSonarToken(config, host, resolveSonarqubeToken(config)) };
  } catch (err) {
    const login = bootReason.match(/^admin\/admin login failed/)?.[0];
    return { ok: false, reason: login ? `${login}; ${err.message}` : err.message };
  }
}
