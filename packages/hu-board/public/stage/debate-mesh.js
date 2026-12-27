// HU-6189: what does not talk at a debate's round table (metres, the block's frame, camera at +z).
import * as THREE from 'three';
import { accentOf } from './agent-colours.js';
import { DEBATE } from './debate.js';
import { mergeByRole } from './role-merge.js';
const TONE = { debating: 0x4fb3e8, signed: 0x43f08a, stopped: 0xffb347 };
const MARK = { adds: [0xffb347, '+'], agrees: [0x43f08a, '✓'] };
const SIGN = { width: 2.5, height: 1.18, px: 1024 };
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
function buildStatic() { // one mesh coloured by role: all its parts cost one draw, and one more for their shadow
  const group = new THREE.Group();
  const materials = new Map();
  const add = (geometry, hex, [x, y, z], tilt = 0) => {
    if (!materials.has(hex)) materials.set(hex, new THREE.MeshStandardMaterial({ color: hex }));
    const mesh = Object.assign(new THREE.Mesh(geometry, materials.get(hex)), { castShadow: true, receiveShadow: true });
    mesh.position.set(x, y, z);
    mesh.rotation.z = tilt;
    group.add(mesh);
  };
  add(new THREE.CylinderGeometry(DEBATE.radius, DEBATE.radius, 0.04, 48), 0x24364d, [0, 0.02, 0]);
  add(new THREE.CylinderGeometry(0.62, 0.62, 0.07, 32), 0x7a4a22, [0, 0.56, 0]);
  add(new THREE.CylinderGeometry(0.08, 0.1, 0.52, 12), 0x2b313a, [0, 0.26, 0]);
  for (const side of [-1, 1]) {
    add(new THREE.BoxGeometry(0.3, 0.02, 0.4), 0xf4efe2, [side * 0.15, 0.62, 0], side * 0.12);
    add(new THREE.CylinderGeometry(0.04, 0.04, 2.3, 8), 0x2b313a, [side * 1.1, 1.15, -1.42]);
  }
  mergeByRole(group, [group]);
  return group;
}

// `max` squeezes the text so it never runs over its neighbour.
function say(ctx, text, x, y, { size, color, bold = false, align = 'left', max }) {
  Object.assign(ctx, { font: `${bold ? 'bold ' : ''}${size}px sans-serif`, fillStyle: color, textAlign: align, textBaseline: 'middle' });
  ctx.fillText(String(text), x, y, max);
}
function paintSign(ctx, card, look, height) {
  const tone = css(TONE[look.tone]);
  Object.assign(ctx, { fillStyle: '#10161f', strokeStyle: tone, lineWidth: 14 });
  ctx.fillRect(0, 0, SIGN.px, height);
  ctx.strokeRect(7, 7, SIGN.px - 14, height - 14);
  say(ctx, card, 40, 100, { size: 74, color: '#e2e8f0', bold: true, max: 420 });
  say(ctx, look.title, SIGN.px - 40, 100, { size: 60, color: tone, bold: true, align: 'right', max: 500 });
  const disc = (x, y, hex, glyph) => {
    ctx.fillStyle = css(hex);
    ctx.beginPath();
    ctx.arc(x, y, 30, 0, Math.PI * 2);
    ctx.fill();
    if (glyph) say(ctx, glyph, x, y, { size: 40, color: '#10161f', bold: true, align: 'center', max: 50 });
  };
  look.rows.forEach(({ role, agent, marks }, i) => {
    const y = 200 + 92 * i;
    disc(56, y, accentOf(agent));
    say(ctx, role, 100, y, { size: 56, color: '#e2e8f0', max: 420 });
    marks.forEach((mark, m) => disc(560 + 130 * m, y, ...(MARK[mark] ?? [0x3a4657])));
  });
}
/** One block's fixed things; `show(card, look)` tones the ring and paints the sign only when it changed. */
export function createDebateBlock() {
  const group = buildStatic();
  const height = Math.round((SIGN.px * SIGN.height) / SIGN.width);
  const canvas = Object.assign(document.createElement('canvas'), { width: SIGN.px, height });
  const texture = Object.assign(new THREE.CanvasTexture(canvas), { colorSpace: THREE.SRGBColorSpace });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(SIGN.width, SIGN.height), new THREE.MeshBasicMaterial({ map: texture }));
  const ring = new THREE.Mesh(new THREE.TorusGeometry(DEBATE.radius, 0.03, 8, 64), new THREE.MeshStandardMaterial({ emissiveIntensity: 1.2 }));
  sign.position.set(0, 2.75, -1.35);
  ring.position.y = 0.05;
  [sign.rotation.x, ring.rotation.x] = [-0.12, Math.PI / 2];
  group.add(sign, ring);
  let painted = null;
  return {
    group,
    show(card, look) {
      ring.material.color.setHex(TONE[look.tone]);
      ring.material.emissive.setHex(TONE[look.tone]);
      if (painted === JSON.stringify([card, look])) return;
      painted = JSON.stringify([card, look]);
      paintSign(canvas.getContext('2d'), card, look, height);
      texture.needsUpdate = true;
    },
    // Frees what the block owns; its robots go first (agents-floor.js dispose).
    dispose: () => group.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }),
  };
}
