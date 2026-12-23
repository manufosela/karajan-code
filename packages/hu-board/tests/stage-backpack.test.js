// KJC-TSK-1569, KJC-TSK-2022: each robot carries a plain backpack in its owner's colour.
import { describe, expect, it } from 'vitest';
import * as THREE from '../public/stage/three-stage.min.js';
import { carry } from '../public/stage/backpack.js';

import { avatarFor, ownerColor } from '../public/stage/avatars.js';

// KJC-TSK-1603 (the maintainer, 2026-11-13): one colour per person, which marks all their robots.
const own = { emblem: 'fox', color: '#ffcc00' };

describe('avatarFor', () => {
  it('is the own avatar for an own robot, the one it brings for a teammate\'s', () => {
    expect(avatarFor({ agent: 'claude' }, own)).toBe(own);
    const theirs = { color: '#22aa66' };
    expect(avatarFor({ agent: 'claude', avatar: theirs }, own)).toEqual(theirs);
  });

  it('cleans what a teammate\'s robot brings, and is none without any', () => {
    expect(avatarFor({ avatar: { emblem: 'dragon', color: 'red' } }, own)).toEqual({ color: null });
    expect(avatarFor({ agent: 'claude' }, null)).toBeNull();
  });
});

describe('ownerColor', () => {
  it('is the owner\'s colour as a number, none without one', () => {
    expect(ownerColor(own)).toBe(0xffcc00);
    expect(ownerColor({ emblem: 'fox', color: null })).toBeNull();
    expect(ownerColor(null)).toBeNull();
  });
});


describe('carry', () => {
  it('wears one untextured box in the owner colour', () => {
    const robot = { hover: new THREE.Group() };
    carry(robot, 0x123456);
    const meshes = [];
    robot.hover.traverse((object) => { if (object.isMesh) meshes.push(object); });
    expect(meshes).toHaveLength(1);
    expect(meshes[0].geometry.type).toBe('BoxGeometry');
    expect(meshes[0].material.color.getHex()).toBe(0x123456);
    expect(meshes[0].material.map).toBeNull();
  });

  it('does nothing for the same colour, replaces another, and removes it without a colour', () => {
    const robot = { hover: new THREE.Group() };
    carry(robot, 0x123456);
    const first = robot.backpack.group;
    carry(robot, 0x123456);
    expect(robot.backpack.group).toBe(first);
    carry(robot, 0xabcdef);
    expect(robot.backpack.group).not.toBe(first);
    expect(first.parent).toBeNull();
    expect(robot.hover.children).toHaveLength(1);
    carry(robot, null);
    expect(robot.hover.children).toHaveLength(0);
    expect(robot.backpack).toBeFalsy();
  });
});
