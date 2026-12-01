// KJC-TSK-1862: which Claude account each session runs on. Claude Code keeps one <pid>.json per
// session in the sessions folder of its home (~/.claude or ~/.claude-<name>). Read only.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

/** @returns {Map<string, string>} session id to account; in several homes, the one that wrote it last. */
export function sessionAccounts({ home = homedir() } = {}) {
  const newest = new Map();
  for (const folder of list(home).filter((n) => CLAUDE_HOME.test(n))) {
    for (const { sessionId, updatedAt } of recordsOf(join(home, folder, 'sessions'))) {
      if (!(newest.get(sessionId)?.updatedAt >= updatedAt)) newest.set(sessionId, { updatedAt, account: folder.slice(1) });
    }
  }
  return new Map([...newest].map(([id, { account }]) => [id, account]));
}
