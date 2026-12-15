// KJC-TSK-1938 (the maintainer, 2026-12-15, ADR 0082): the stage loads its own three bundle, all of three
// r187 plus the film's addons and what the glTF pipeline needs, because the film's trimmed copy cannot load
// rigged robots. three.min.js stays the film's checked copy, and what the landing factory page runs with it
// must keep to its names: only modules under board-only/, reached by a dynamic import, may use more.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLookout } from '../public/stage/lookout.js';
import * as film from '../public/stage/three.min.js';
import * as own from '../public/stage/three-stage.min.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STAGE = join(ROOT, 'public', 'stage');
const read = (...path) => readFileSync(join(ROOT, ...path), 'utf8');

/** The stage's modules, not the bundles, as [path relative to public/stage, source]. */
const modules = () => readdirSync(STAGE, { recursive: true })
  .filter((f) => f.endsWith('.js') && !/(^|\/)three[^/]*\.min\.js$/.test(f))
  .map((f) => [f, readFileSync(join(STAGE, f), 'utf8')]);

/** Every three name a module uses: THREE.X and named imports from 'three'. */
const namesUsed = (source) => [
  ...[...source.matchAll(/\bTHREE\.(\w+)/g)].map(([, name]) => name),
  ...[...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'three'/g)]
    .flatMap(([, list]) => list.split(','))
    .map((entry) => entry.split(' as ')[0].trim())
    .filter(Boolean),
];

describe("the stage's own three bundle", () => {
  it('is three r187, keeping its MIT licence', () => {
    expect(own.REVISION).toBe('187');
    expect(read('public', 'stage', 'three-stage.min.js')).toMatch(/@license[\s\S]*SPDX-License-Identifier: MIT/);
  });

  it("exports every name of the film's copy, so nothing the stage builds today goes missing", () => {
    expect(Object.keys(film).filter((name) => !(name in own))).toEqual([]);
  });

  it('exports what the glTF robots need', () => {
    for (const name of ['GLTFLoader', 'AnimationMixer', 'AnimationClip', 'SkinnedMesh', 'Bone', 'Skeleton', 'InstancedMesh']) {
      expect(own[name], name).toBeTypeOf('function');
    }
    expect(own.SkeletonUtils.clone).toBeTypeOf('function');
    expect(own.BufferGeometryUtils.mergeGeometries).toBeTypeOf('function');
  });

  it('compiles no WebAssembly when it loads: the stage page forbids it (script-src without wasm-unsafe-eval)', () => {
    expect(read('public', 'stage', 'three-stage.min.js')).not.toContain('WebAssembly');
  });

  it('is what the stage page and the tests resolve three to', () => {
    expect(read('public', 'stage.html')).toContain('"three": "/stage/three-stage.min.js"');
    // A stage module's bare `three` is this bundle under vitest too.
    expect(createLookout()).toBeInstanceOf(own.Group);
  });

  it('is rebuilt by the vendor script from three 0.187.0', () => {
    const script = read('scripts', 'vendor-three.sh');
    expect(script).toContain('0.187.0');
    expect(script).toContain('three-stage.min.js');
    expect(script).toContain('GLTFLoader');
  });
});

describe('the landing factory page keeps working with the film copy (ADR 0082 point 3)', () => {
  const outside = () => modules().filter(([file]) => !file.startsWith('board-only/'));

  it('uses, outside board-only/, only names the film copy exports', () => {
    const missing = outside().flatMap(([file, source]) => namesUsed(source).filter((name) => !(name in film)).map((name) => `${file}: ${name}`));
    expect(missing).toEqual([]);
  });

  it('never imports board-only/ statically', () => {
    const static_ = outside().filter(([, source]) => /from\s*'[^']*board-only\//.test(source)).map(([file]) => file);
    expect(static_).toEqual([]);
  });
});
