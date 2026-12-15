// KJC-TSK-1950 (ADR 0081 phase 2; the maintainer, 2026-12-15): the small meshes of the factory (the stand's
// legs and arms, the costumed pieces' props) cast no shadow; each one was a draw call more in the shadow pass.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { SHADOW_MIN_RADIUS, castLargeShadows } from '../public/stage/shadow-casters.js';

const ball = (radius) => new THREE.Mesh(new THREE.SphereGeometry(radius, 8, 6), new THREE.MeshBasicMaterial());

describe('castLargeShadows', () => {
  it('casts from the meshes at least 0.35 across in world radius, scale included, and from no other', () => {
    expect(SHADOW_MIN_RADIUS).toBe(0.35);
    const root = new THREE.Group();
    root.scale.setScalar(0.5);
    const big = ball(1);
    const small = ball(0.6);
    const inner = new THREE.Group();
    inner.scale.set(1, 3, 1);
    const tall = ball(0.3);
    inner.add(tall);
    root.add(big, small, inner);
    castLargeShadows(root);
    expect(big.castShadow).toBe(true);
    expect(small.castShadow).toBe(false);
    expect(tall.castShadow).toBe(true);
  });

  it('counts the scale of what already holds the object, and switches off a small mesh that was casting', () => {
    const holder = new THREE.Group();
    holder.scale.setScalar(0.1);
    const root = new THREE.Group();
    holder.add(root);
    const once = ball(2);
    once.castShadow = true;
    root.add(once);
    castLargeShadows(root);
    expect(once.castShadow).toBe(false);
  });

  it('a mesh exactly at the limit casts', () => {
    const edge = ball(SHADOW_MIN_RADIUS);
    edge.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), SHADOW_MIN_RADIUS);
    castLargeShadows(edge);
    expect(edge.castShadow).toBe(true);
  });
});

describe('the factory places its crew, stand and pieces with castLargeShadows', () => {
  it('place() in crew.js casts only the large meshes', () => {
    const crew = readFileSync(new URL('../public/stage/crew.js', import.meta.url), 'utf8');
    const place = crew.slice(crew.indexOf('const place = '), crew.indexOf('};', crew.indexOf('const place = ')));
    expect(place).toMatch(/castLargeShadows\(object\)/);
    expect(place).not.toMatch(/castShadow = true/);
  });
});
