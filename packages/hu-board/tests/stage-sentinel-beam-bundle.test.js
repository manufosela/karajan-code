// KJC-TSK-1843: the stage's three bundle is trimmed. Every THREE.* the Sentinel's beam builds
// must be exported by it, or the stage breaks with "THREE.X is not a constructor".
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STAGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'stage');
const read = (file) => readFileSync(join(STAGE, file), 'utf8');

const exported = () => new Set([...read('three.min.js').matchAll(/ as (\w+)[,}]/g)].map((m) => m[1]));
const used = (file) => new Set([...read(file).matchAll(/THREE\.(\w+)/g)].map((m) => m[1]));

describe('sentinel beam against the trimmed three bundle', () => {
  it('uses only names the bundle exports', () => {
    const names = exported();
    expect([...used('sentinel-beam-mesh.js')].filter((name) => !names.has(name))).toEqual([]);
  });

  it('builds its floor ring with a torus, the ring geometry the bundle has', () => {
    expect(used('sentinel-beam-mesh.js').has('TorusGeometry')).toBe(true);
  });
});
