// KJC-TSK-1862: which Claude account each session runs on. Claude Code keeps one <pid>.json per
// session in the sessions folder of its home (~/.claude, ~/.claude-<name> or the folder
// registered with kj account). Read only.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getKarajanHome } from 'karajan-core/paths';

const CLAUDE_HOME = /^\.claude(-[\w.-]+)?$/;
const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
const isOwnFolder = (dir) => { try { return lstatSync(dir).isDirectory(); } catch { return false; } }; // a link is another home's

function recordOf(file) {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'));
    return typeof record?.sessionId === 'string' && typeof record.updatedAt === 'number' ? record : null;
  } catch { return null; }
}

function recordsOf(dir) {
  if (!isOwnFolder(dir)) return [];
  return list(dir).filter((n) => n.endsWith('.json')).map((n) => recordOf(join(dir, n))).filter(Boolean);
}

const isClaudeAccount = (a) => a?.provider === 'claude' && typeof a.id === 'string' && typeof a.dir === 'string';

/** The Claude accounts of kj account; none when the store is missing or cannot be read. */
export function registeredAccounts(file = join(getKarajanHome(), 'accounts.json')) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).accounts.filter(isClaudeAccount).map(({ id, dir }) => ({ id, dir }));
  } catch { return []; }
}

/** The Claude homes first, then the registered folders that are none of them. */
function accountFolders(home, accounts) {
  const homes = list(home).filter((n) => CLAUDE_HOME.test(n)).map((n) => ({ account: n.slice(1), dir: resolve(home, n) }));
  const known = new Set(homes.map((h) => h.dir));
  const others = accounts.filter((a) => !known.has(resolve(a.dir))).map(({ id, dir }) => ({ account: id, dir }));
  return [...homes, ...others];
}

/** @returns {Map<string, string>} session id to account; in several homes, the one that wrote it last. */
export function sessionAccounts({ home = homedir(), accounts = registeredAccounts() } = {}) {
  const newest = new Map();
  for (const { account, dir } of accountFolders(home, accounts)) {
    for (const { sessionId, updatedAt } of recordsOf(join(dir, 'sessions'))) {
      const seen = newest.get(sessionId);
      if (!seen || seen.updatedAt < updatedAt) newest.set(sessionId, { updatedAt, account });
    }
  }
  return new Map([...newest].map(([id, { account }]) => [id, account]));
}

/** KJC-TSK-1865: `accountOf(id)`, a session's Claude account or null, from `read` done again at most every `ttlMs`. */
export function createSessionAccount({ read = sessionAccounts, now = Date.now, ttlMs = 30_000 } = {}) {
  let cache = { at: -Infinity, accounts: new Map() };
  return (id) => {
    if (now() - cache.at >= ttlMs) cache = { at: now(), accounts: read() };
    return cache.accounts.get(id) ?? null;
  };
}

/** KJC-TSK-1865: the live feed's, so a burst of tool events does not read the sessions folders each time. */
export const sessionAccount = createSessionAccount();

/** KJC-TSK-1865: each lane's sessions at work with their Claude account, when `accounts` knows it. Pure. */
export function withAccounts(lanes, accounts) {
  const withAccount = (w) => (w.role === 'host' && accounts.has(w.id) ? { ...w, account: accounts.get(w.id) } : w);
  return lanes.map((lane) => (lane.working ? { ...lane, working: lane.working.map(withAccount) } : lane));
}
