// KJC-TSK-1598: a host is a little bigger and its label names its owner.
// KJC-TSK-2022: it has no hologram or chest plate.
import { describe, expect, it } from 'vitest';

import { HOST_SCALE, hostLabel, laptopLift, ownerOf } from '../public/stage/host-look.js';
import * as hostLook from '../public/stage/host-look.js';

const own = { emblem: 'owl', color: '#123456', login: 'manufosela' };
const mine = { agent: 'claude', role: 'host', lane: 'main', name: null, tool: 'Edit' };
const jorges = { agent: 'codex', role: 'host', lane: 'feat@jorge', owner: 'jorge', avatar: { emblem: 'fox', color: null }, tool: null };

describe('a host\'s look', () => {
  it('is a little bigger than any other robot', () => {
    expect(HOST_SCALE).toBeGreaterThan(1);
    expect(HOST_SCALE).toBeLessThan(1.5);
  });

  it('says whose it is: a teammate\'s by its owner, the own one by the own login, none without it', () => {
    expect(ownerOf(jorges, own)).toBe('jorge');
    expect(ownerOf(mine, own)).toBe('manufosela');
    expect(ownerOf(mine, { ...own, login: null })).toBeNull();
  });

  it('its label starts with its owner, then what it said before', () => {
    expect(hostLabel(mine, own)).toBe('manufosela · claude · Edit');
    expect(hostLabel(jorges, own)).toBe('jorge · codex');
    expect(hostLabel(mine, null)).toBe('claude · Edit');
  });

  it('exports no host emblem helpers', () => {
    expect(hostLook).not.toHaveProperty('hostColor');
    expect(hostLook).not.toHaveProperty('hologramOf');
    expect(hostLook).not.toHaveProperty('chestOf');
  });

  it('its laptop is drawn back to the height and reach every other robot\'s has, over its desk', () => {
    const plain = { up: 0.62, ahead: 1.05 };
    expect(laptopLift(1)).toEqual({ ...plain, scale: 1 });
    const lifted = laptopLift(HOST_SCALE);
    expect(HOST_SCALE * (0.1 + lifted.up)).toBeCloseTo(0.1 + plain.up);
    expect(HOST_SCALE * lifted.ahead).toBeCloseTo(plain.ahead);
    expect(HOST_SCALE * lifted.scale).toBeCloseTo(1);
  });
});

it('places every host label at the same head height as other robots', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../public/stage/agents-floor.js', import.meta.url), 'utf8');
  const head = source.match(/const head = .*;/)?.[0] ?? '';
  expect(head).toMatch(/3\.6\s*\*\s*scaleOf\(worker\)/);
  expect(head).not.toMatch(/HALO_Y|worker\.role/);
});

it('removes the hologram module and its imports', async () => {
  const { existsSync, readdirSync, readFileSync } = await import('node:fs');
  const stage = new URL('../public/stage/', import.meta.url);
  expect(existsSync(new URL('hologram.js', stage))).toBe(false);
  const imports = readdirSync(stage, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => readFileSync(`${entry.parentPath}/${entry.name}`, 'utf8'));
  expect(imports.join('\n')).not.toMatch(/(?:from\s*|import\s*\()\s*['"][^'"]*hologram\.js['"]/);
});
