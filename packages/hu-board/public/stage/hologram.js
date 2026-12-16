// KJC-TSK-1601 (the maintainer, 2026-11-13): over a host's head, instead of a halo, a hologram of its
// glyph in its colour on a small base of light, with its beam; agents-floor.js turns it slowly.
// KJC-TSK-1974 (ADR 0081): base and beam are one mesh, each vertex coloured by its part's colour times
// its old opacity, which additive blending turns into the same light.
import * as THREE from 'three';
import { concatenate } from './merge-static.js';

// Just over the helmet, in the robot's own frame.
export const HALO_Y = 3.75;

const BASE_GLOW = 0.9;
const BEAM_GLOW = 0.12;

/** KJC-TSK-1601: what the hologram shows, drawn once in light on a see-through canvas. */
function glyphTexture(glyph, color) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const ctx = canvas.getContext('2d');
  ctx.font = '700 170px system-ui, "Noto Color Emoji", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = `#${color.toString(16).padStart(6, '0')}`;
  ctx.shadowBlur = 28;
  ctx.fillStyle = ctx.shadowColor;
  ctx.fillText(glyph, 128, 140);
  // Scan lines, as a projection has.
  ctx.globalCompositeOperation = 'destination-out';
  for (let y = 0; y < 256; y += 6) ctx.fillRect(0, y, 256, 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Gives every vertex of `geometry` the colour `color` dimmed to `glow`, and drops its unused uv. */
function glowing(geometry, color, glow) {
  const rgb = new THREE.Color(color).multiplyScalar(glow).toArray();
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  for (let at = 0; at < colors.length; at += 3) colors.set(rgb, at);
  geometry.deleteAttribute('uv');
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** A copy of an indexed `geometry` facing the other way: winding reversed, normals negated. */
function flipped(geometry) {
  const copy = geometry.clone();
  const index = copy.index.array;
  for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  const normals = copy.attributes.normal.array;
  for (let i = 0; i < normals.length; i++) normals[i] = -normals[i];
  return copy;
}

/** The base and its beam, which was seen from both sides, so it is there both ways round. */
function glowGeometry(color) {
  const base = glowing(new THREE.CylinderGeometry(0.32, 0.36, 0.05, 32), color, BASE_GLOW);
  const beam = glowing(new THREE.CylinderGeometry(0.5, 0.28, 0.9, 32, 1, true).translate(0, 0.47, 0), color, BEAM_GLOW);
  const parts = [base, beam, flipped(beam)];
  // concatenate() carries position, normal and uv; the colours are appended here, in the same order.
  const merged = concatenate(parts);
  const colors = parts.flatMap((part) => [...part.attributes.color.array]);
  merged.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  for (const part of parts) part.dispose();
  return merged;
}

/** A host's hologram of `glyph` in `color`, standing at HALO_Y. */
export function createHologram(glyph, color) {
  const group = new THREE.Group();
  group.position.y = HALO_Y;
  // Front side only (the material's default): the beam's inner faces are in the geometry.
  const glow = new THREE.Mesh(glowGeometry(color), new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), new THREE.MeshBasicMaterial({
    map: glyphTexture(glyph, color), transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  face.position.y = 0.6;
  group.add(glow, face);
  return group;
}
