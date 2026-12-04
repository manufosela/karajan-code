// The method's pieces as characters of the orchestra: each kj stage character
// (stage-characters.js) stands on a plinth that carries its number and name,
// and lights up like the crates did.
// 'three' is the landing's trimmed bundle (public/lib/three.min.js).
import * as THREE from 'three';
import { labelTexture, KINDS, RED, DIFF_SIZE } from './props.js';

/** The plinth's size, and the height of the diff's centre as it rests on a character. */
export const PIECE = { w: 1, plinth: 0.3, d: 0.62, catchY: 1.66 };

/**
 * A piece on the staff. `kind` is 'method' or 'tool'; `character` is a stage
 * character { group, height, setLight, catch, shake }, scaled so its top (at rest) meets the
 * bottom of the diff centred at PIECE.catchY: the diff rests on it and the arms rise around it.
 * KJC-TSK-1713: `tint`, when given, paints the plinth (its drone's colour) and darkens the plate's ink.
 */
export function createPiece(index, name, { kind, character, tint = null }) {
  const look = KINDS[kind];
  if (!look) throw new Error(`piece "${name}": unknown kind "${kind}"`);
  const group = new THREE.Group();
  const stone = new THREE.MeshPhysicalMaterial({
    color: tint ?? look.body, roughness: 0.45, metalness: 0.2, clearcoat: 0.6, emissive: new THREE.Color(0x000000),
  });
  const plinth = new THREE.Mesh(new THREE.RoundedBoxGeometry(PIECE.w, PIECE.plinth, PIECE.d, 3, 0.05), stone);
  plinth.position.y = PIECE.plinth / 2;
  const plateMaterial = new THREE.MeshBasicMaterial({
    map: labelTexture([String(index + 1).padStart(2, '0'), name], { color: tint === null ? look.ink : '#10161f', height: 170 }),
    transparent: true, toneMapped: false,
  });
  // The plate keeps the label's 512x170 proportions across the plinth's front.
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(PIECE.w * 0.9, PIECE.w * 0.3), plateMaterial);
  plate.position.set(0, PIECE.plinth / 2, PIECE.d / 2 + 0.003);
  character.group.scale.setScalar((PIECE.catchY - DIFF_SIZE / 2 - PIECE.plinth) / character.height);
  character.group.position.y = PIECE.plinth;
  group.add(plinth, plate, character.group);
  return {
    group,
    /** gold: earned light (0..1), in the piece's own colour; red: refusal flash (0..1); busy: work under way (0..1). */
    setLight(gold, red = 0, busy = 0) {
      stone.emissive.copy(look.glow).multiplyScalar(gold * 0.16).lerp(RED.clone().multiplyScalar(0.55), red);
      plateMaterial.color.setScalar(0.55 + 0.45 * Math.max(gold, red));
      character.setLight(gold, red, busy);
    },
    /** Raises the character's hands (0..1) to catch or hold the diff. */
    catch(level) { character.catch(level); },
    /** Shakes its head no (amount 0..1 at film time t). */
    shake(amount, t) { character.shake(amount, t); },
  };
}
