// KJC-TSK-1857: each column of the rack gets its own shelves. three.js only loads in the browser, so it is faked here.
import { describe, expect, it, vi } from 'vitest';

vi.mock('three', () => {
  class Node {
    children = [];
    position = { set: (x, y, z) => Object.assign(this.position, { x, y, z }) };
    add(...nodes) { this.children.push(...nodes); }
    clear() { this.children = []; }
    traverse(visit) { visit(this); for (const child of this.children) child.traverse?.(visit); }
  }
  class Box { constructor(w, h, d) { this.d = d; } dispose() {} }
  class Material { dispose() {} }
  class Mesh extends Node { constructor(geometry) { super(); this.geometry = geometry; } }
  return { Group: Node, Mesh, BoxGeometry: Box, MeshStandardMaterial: Material };
});
vi.mock('../public/stage/cast/props.js', () => ({ labelTexture: () => null }));

const { createRack } = await import('../public/stage/warehouse-rack.js');
const { RACK, rackDepth, rackSpot } = await import('../public/stage/warehouse.js');

describe('the shelves of the warehouse columns', () => {
  it('builds one set per column, the last one only as deep as the bays it holds', () => {
    const scene = { add(group) { this.group = group; } };
    const slabs = rackDepth(1) * RACK.high + 1; // a full column and one slab more
    createRack(scene).show(Array.from({ length: slabs }, (_, i) => `HU-${i}`), 1);
    const [shelves] = scene.group.children;
    const planks = shelves.children.filter((m) => m.position.x === rackSpot(0, 1).x || m.position.x === rackSpot(slabs - 1, 1).x);
    const depthsAt = (x) => planks.filter((m) => m.position.x === x).map((m) => m.geometry.d);
    expect(depthsAt(rackSpot(0, 1).x)).toEqual(Array(RACK.high).fill(rackDepth(1) * RACK.bay));
    expect(depthsAt(rackSpot(slabs - 1, 1).x)).toEqual(Array(RACK.high).fill(RACK.bay));
    expect(shelves.children).toHaveLength(2 * (RACK.high + 2)); // planks and two side panels each
  });
});
