// KJC-TSK-1623: the stack of finished workshops by the "Ready to release" table: one block per
// lane, its HU on its faces. finished-stack.js says which blocks and where each one stands.
import * as THREE from 'three';
import { STACK, stackSpot } from './finished-stack.js';
import { labelAtlas, toCell } from './label-atlas.js';
import { concatenate } from './merge-static.js';

const CELL = { width: 128, height: 128 };

/** Paints `label` in the cell (x, y, w, h) of the atlas, in the workshop pad's colours. */
function paintBlock(ctx, label, x, y, w, h) {
  const k = w / 128;
  ctx.fillStyle = '#243244';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#8cb4c9';
  ctx.lineWidth = 6 * k;
  ctx.strokeRect(x + 3 * k, y + 3 * k, 122 * k, 122 * k);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = `700 ${26 * k}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, y + h / 2, 116 * k);
}

/** The whole stack as one mesh: every block's box at its spot, its faces mapped to its own atlas cell. */
function stackMesh(blocks, n) {
  const atlas = labelAtlas(blocks.map((b) => b.label), CELL, paintBlock);
  const boxes = blocks.map((_, i) => {
    const at = stackSpot(i, n);
    const box = new THREE.BoxGeometry(STACK.size, STACK.size, STACK.size).translate(at.x, at.y, at.z);
    return toCell(box, atlas.cellOf(i));
  });
  const geometry = concatenate(boxes);
  for (const box of boxes) box.dispose();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: atlas.texture, roughness: 0.7 }));
  mesh.castShadow = true;
  return mesh;
}

/** Mounts the stack on `scene`; `show(blocks, n)` restacks it, for `n` lanes, only when its blocks or `n` changed. */
export function createStack(scene) {
  const group = new THREE.Group();
  scene.add(group);
  let shown = '';
  return {
    show(blocks, n = 1) {
      const key = `${n}:${blocks.map((b) => b.lane).join('|')}`;
      if (key === shown) return;
      shown = key;
      for (const child of group.children) {
        child.geometry.dispose();
        child.material.map.dispose();
        child.material.dispose();
      }
      group.clear();
      if (blocks.length) group.add(stackMesh(blocks, n));
    },
  };
}
