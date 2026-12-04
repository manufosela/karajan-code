// KJC-TSK-1573 (ADR 0056): at start the board enters the room of each repository it shows, once
// per repository, and keeps its presence there; KJ_ROOM=off keeps it out of every room.
import { describe, expect, it } from 'vitest';

import { ownLogin, startRooms } from '../src/room/rooms.js';

const quiet = { log: () => {}, warn: () => {} };

/** Fakes of the session, the database and the presence; `peersOf` says who each room sees. */
function fakes(repos, peersOf = {}) {
  const opened = [];
  const open = async (dir) => {
    opened.push(dir);
    return repos[dir] ? { login: 'manufosela', room: repos[dir].replace('/', '~'), repo: repos[dir], idToken: async () => 'id' } : null;
  };
  const presence = (session, _rtdb, onPeers) => { onPeers(peersOf[session.repo] ?? []); return async () => {}; };
  const team = () => ({ peers: [], setPeers(p) { this.peers = p; }, stop() {} });
  return { opened, deps: { open, rtdbOf: () => ({}), presence, team, log: quiet } };
}

// HU-5313: rooms are entered only with KJ_ROOM=on and the repositories listed in KJ_ROOM_REPOS.
const ON = { KJ_ROOM: 'on', KJ_ROOM_REPOS: 'manufosela/karajan-code,manufosela/grebla' };

/** A log that keeps every line it is told. */
function said() {
  const lines = [];
  return { lines, log: (m) => lines.push(m), warn: (m) => lines.push(m) };
}

describe('startRooms', () => {
  it('enters each repository\'s room once, skipping folders off GitHub or refused', async () => {
    const { opened, deps } = fakes({ '/w/kc': 'manufosela/karajan-code', '/w/kc2': 'manufosela/karajan-code', '/w/gr': 'manufosela/grebla' });
    const rooms = await startRooms({ ...deps, targets: () => ['/w/kc', '/w/kc2', '/w/gr', '/w/off'], env: ON });
    expect(opened).toEqual(['/w/kc', '/w/kc2', '/w/gr', '/w/off']);
    expect([...rooms.byRepo.keys()]).toEqual(['manufosela/karajan-code', 'manufosela/grebla']);
  });

  it('keeps who is live in each room', async () => {
    const { deps } = fakes({ '/w/kc': 'manufosela/karajan-code' }, { 'manufosela/karajan-code': ['jorgecasar'] });
    const rooms = await startRooms({ ...deps, targets: () => ['/w/kc'], env: ON });
    const room = rooms.byRepo.get('manufosela/karajan-code');
    expect([room.peers, room.team.peers]).toEqual([['jorgecasar'], ['jorgecasar']]);
  });

  it('is off by default and for any value but on: opens nothing and says so once (HU-5313)', async () => {
    for (const KJ_ROOM of [undefined, 'off', 'OFF', '0', 'false', 'onn']) {
      const { opened, deps } = fakes({ '/w/kc': 'manufosela/karajan-code' });
      const log = said();
      const rooms = await startRooms({ ...deps, log, targets: () => ['/w/kc'], env: { KJ_ROOM, KJ_ROOM_REPOS: 'manufosela/karajan-code' } });
      expect(opened).toEqual([]);
      expect(rooms.byRepo.size).toBe(0);
      expect(log.lines).toEqual(['[room] rooms are off: no GitHub credential leaves this machine (KJ_ROOM=on turns them on)']);
    }
  });

  it('with KJ_ROOM=on but no KJ_ROOM_REPOS opens nothing and says why (HU-5313)', async () => {
    const { opened, deps } = fakes({ '/w/kc': 'manufosela/karajan-code' });
    const log = said();
    await startRooms({ ...deps, log, targets: () => ['/w/kc'], env: { KJ_ROOM: 'On' } });
    expect(opened).toEqual([]);
    expect(log.lines).toEqual(['[room] KJ_ROOM=on but KJ_ROOM_REPOS lists no owner/name: no room is entered, no token is sent']);
  });

  it('with KJ_ROOM=on says which repositories it will try (HU-5313)', async () => {
    const { deps } = fakes({});
    const log = said();
    await startRooms({ ...deps, log, targets: () => [], env: ON });
    expect(log.lines).toEqual(['[room] rooms are on: will try manufosela/karajan-code, manufosela/grebla']);
  });

  it('tries again later a folder that failed for a passing reason, not one refused (KJC-TSK-1579)', async () => {
    const { opened, deps } = fakes({ '/w/gr': 'manufosela/grebla' });
    let down = true;
    const open = async (dir) => {
      if (dir === '/w/kc' && down) { opened.push(dir); throw new Error('no network'); }
      if (dir === '/w/kc') { opened.push(dir); return { login: 'manufosela', room: 'manufosela~karajan-code', repo: 'manufosela/karajan-code', idToken: async () => 'id' }; }
      return deps.open(dir);
    };
    const rooms = await startRooms({ ...deps, open, retryMs: 5, targets: () => ['/w/kc', '/w/gr', '/w/off'], env: ON });
    expect([...rooms.byRepo.keys()]).toEqual(['manufosela/grebla']);
    down = false;
    await new Promise((r) => setTimeout(r, 30));
    expect([...rooms.byRepo.keys()]).toEqual(['manufosela/grebla', 'manufosela/karajan-code']);
    expect(rooms.byRepo.get('manufosela/karajan-code').team).toBeTruthy();
    expect(opened.filter((d) => d === '/w/off')).toHaveLength(1);
    await rooms.leave();
  });

  it('stops trying once it leaves', async () => {
    const { deps } = fakes({});
    let tries = 0;
    const open = async () => { tries += 1; throw new Error('no network'); };
    const rooms = await startRooms({ ...deps, open, retryMs: 5, targets: () => ['/w/kc'], env: ON });
    await rooms.leave();
    await new Promise((r) => setTimeout(r, 30));
    expect(tries).toBe(1);
  });

  it('enters no room with KJ_ROOM=off', async () => {
    const { opened, deps } = fakes({ '/w/kc': 'manufosela/karajan-code' });
    const rooms = await startRooms({ ...deps, targets: () => ['/w/kc'], env: { KJ_ROOM: 'off' } });
    expect(opened).toEqual([]);
    expect(rooms.byRepo.size).toBe(0);
  });

  // KJC-TSK-1597: the scene names the own host by this login, as a teammate's by theirs.
  it('remembers the login it entered with; none until it enters a room', async () => {
    const { deps } = fakes({ '/w/kc': 'manufosela/karajan-code' });
    await startRooms({ ...deps, targets: () => ['/w/kc'], env: { KJ_ROOM: 'off' } });
    expect(ownLogin()).toBeNull();
    await startRooms({ ...deps, targets: () => ['/w/off', '/w/kc'], env: ON });
    expect(ownLogin()).toBe('manufosela');
  });
});
