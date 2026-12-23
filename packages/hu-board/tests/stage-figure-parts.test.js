// KJC-TSK-1944 (ADR 0081 phase 2): the agent figure (agent-figure.js, the hosts and their robots) goes
// through the pilot's pipeline: figureParts lists what bpy needs from a figure, as robotParts does for the
// family robot: the same nine bones the stage poses, every mesh's triangles with the bone that carries it,
// and the look of each of its eight materials by role (paint and trim in the agent's colour, the dark
// screen and hands, the lit eyes and mouth).
import { describe, expect, it } from 'vitest';

import { createAgentFigure } from '../public/stage/agent-figure.js';
import { figureParts } from '../scripts/robot-parts.mjs';
import * as THREE from '../public/stage/three-stage.min.js';

const look = { color: 0xd97757, name: 'claude' };
const BONES = ['hover', 'head', 'eyes', 'armL', 'armLSwing', 'armLHand', 'armR', 'armRSwing', 'armRHand'];
const trianglesOf = (mesh) => (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3;

describe('figureParts', () => {
  it('names the bones the stage poses, each under its parent, at its rest place', () => {
    const figure = createAgentFigure(look);
    const { bones } = figureParts(figure);
    expect(bones.map((b) => b.name).toSorted()).toEqual([...BONES, 'legL', 'legR'].toSorted());
    const byName = Object.fromEntries(bones.map((b) => [b.name, b]));
    expect(byName.hover.parent).toBeNull();
    expect(byName.head.parent).toBe('hover');
    expect(byName.head.position[1]).toBeCloseTo(figure.head.position.y);
    expect(byName.eyes.parent).toBe('head');
    expect(byName.armRHand.parent).toBe('armRSwing');
    expect(byName.armRHand.position[1]).toBeCloseTo(-0.9);
  });

  it('keeps every mesh of the figure but its contact shadow, each on the bone that carries it', () => {
    const figure = createAgentFigure(look);
    const meshes = [];
    figure.hover.traverse((o) => { if (o.isMesh) meshes.push(o); });
    const { parts } = figureParts(figure);
    expect(parts).toHaveLength(meshes.length);
    const triangles = parts.reduce((sum, p) => sum + p.index.length / 3, 0);
    expect(triangles).toBe(meshes.reduce((sum, m) => sum + trianglesOf(m), 0));
    const bonesOf = new Set(parts.map((p) => p.bone));
    for (const bone of ['hover', 'head', 'eyes', 'armLSwing', 'armRHand']) expect(bonesOf, bone).toContain(bone);
  });

  it('gives each of its eight materials its role and look', () => {
    const figure = createAgentFigure(look);
    const { parts, materials } = figureParts(figure);
    expect(Object.keys(materials).toSorted()).toEqual(['dark', 'frame', 'glow', 'led', 'metal', 'paint', 'rubber', 'trim']);
    expect(materials.paint.color).toBe(look.color);
    expect(materials.trim.color).toBe(new THREE.Color(look.color).multiplyScalar(0.62).getHex());
    expect(materials.dark.color).toBe(0x1b2029);
    expect(materials.glow.emissiveIntensity).toBeCloseTo(1.6);
    expect(materials.metal.metalness).toBeCloseTo(0.75);
    expect(materials.rubber.roughness).toBeCloseTo(0.85);
    expect(materials.led.emissive).toBe(0x43f08a);
    expect(materials.paint.clearcoat).toBeCloseTo(0.8);
    expect(new Set(parts.map((p) => p.material))).toEqual(new Set(['paint', 'trim', 'dark', 'glow', 'metal', 'rubber', 'frame', 'led']));
  });

  it('places the head and the hands where the figure has them', () => {
    const figure = createAgentFigure(look);
    figure.root.updateMatrixWorld(true);
    const { parts } = figureParts(figure);
    const highest = Math.max(...parts.flatMap((p) => p.positions.filter((_, i) => i % 3 === 1)));
    const box = new THREE.Box3().setFromObject(figure.hover);
    expect(highest).toBeCloseTo(box.max.y, 3);
  });
});
