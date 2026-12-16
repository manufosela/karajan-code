// KJC-TSK-1975 (ADR 0081): the rest of what keeps a physical material out of the role merge, beyond the
// transmission, sheen and iridescence of stage-role-merge-physical.test.js.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';

import { mergeByRole } from '../public/stage/role-merge.js';

const coat = (extra) => new THREE.MeshPhysicalMaterial({ clearcoat: 1, ...extra });

describe('mergeByRole leaves apart a physical material', () => {
  it.each([
    ['anisotropy', { anisotropy: 0.5 }],
    ['dispersion', { dispersion: 1 }],
    ['its own ior', { ior: 2 }],
    ['its own specular intensity', { specularIntensity: 0.5 }],
    ['its own specular colour', { specularColor: new THREE.Color(0xff0000) }],
    ['transparency', { transparent: true, opacity: 0.5 }],
    ['vertex colours', { vertexColors: true }],
    ['a texture', { map: new THREE.Texture() }],
  ])('with %s', (_, extra) => {
    const root = new THREE.Group();
    const odd = coat(extra);
    const materials = [odd, coat({}), new THREE.MeshStandardMaterial()];
    root.add(...materials.map((m) => new THREE.Mesh(new THREE.BoxGeometry(), m)));
    expect(mergeByRole(root, [...root.children])).toBe(1);
    expect(root.children.filter((m) => m.material === odd)).toHaveLength(1);
  });
});

// codex on the review of KJC-TSK-1975: the merged material draws with three's default render state, so a
// part drawn any other way (two-sided, wireframe, flat, alpha-tested, blended, without depth) keeps its own.
describe('mergeByRole leaves apart a part drawn with its own render state', () => {
  const STATES = [
    ['two-sided', { side: THREE.DoubleSide }],
    ['back-sided', { side: THREE.BackSide }],
    ['wireframe', { wireframe: true }],
    ['flat-shaded', { flatShading: true }],
    ['alpha-tested', { alphaTest: 0.5 }],
    ['additive', { blending: THREE.AdditiveBlending }],
    ['without depth test', { depthTest: false }],
    ['without depth write', { depthWrite: false }],
    ['with polygon offset', { polygonOffset: true, polygonOffsetFactor: -1 }],
  ];
  const kinds = { physical: coat, standard: (extra) => new THREE.MeshStandardMaterial(extra) };
  it.each(Object.keys(kinds).flatMap((kind) => STATES.map(([name, extra]) => [kind, name, extra])))('a %s material %s', (kind, _, extra) => {
    const root = new THREE.Group();
    const odd = kinds[kind](extra);
    const materials = [odd, coat({}), new THREE.MeshStandardMaterial()];
    root.add(...materials.map((m) => new THREE.Mesh(new THREE.BoxGeometry(), m)));
    expect(mergeByRole(root, [...root.children])).toBe(1);
    expect(root.children.filter((m) => m.material === odd)).toHaveLength(1);
  });
});
