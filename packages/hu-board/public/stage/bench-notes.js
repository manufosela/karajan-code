// KJC-TSK-1462 (ADR 0050, point 3): a card in progress stays in its lane's workshop while
// the work lasts, once the robot that fetched it has arrived. bench-notes-layout.js says where.
import { BENCH_NOTE, benchSpots } from './bench-notes-layout.js';
import { cardNote } from './wall-drone-mesh.js';

/** The notes of the workshops of one factory, mounted on `scene` (the factory's group on the map). */
export function createBenchNotes(scene) {
  const notes = new Map();
  return {
    /** Puts each card in progress at the front of its pad (KJC-TSK-1860); `carried` are the ids a robot still holds. */
    frame(cards, xOf, carried, zOf, waiting) {
      const spots = benchSpots(cards, xOf, carried, zOf, waiting);
      const here = new Set(spots.map((s) => s.id));
      for (const [id, note] of notes) {
        if (here.has(id)) continue;
        scene.remove(note);
        note.geometry.dispose();
        note.material.map.dispose();
        note.material.dispose();
        notes.delete(id);
      }
      for (const { id, x, z } of spots) {
        if (!notes.has(id)) {
          const note = cardNote(id);
          note.scale.setScalar(BENCH_NOTE.size);
          note.rotation.x = BENCH_NOTE.tilt; // tilted up towards the camera
          scene.add(note);
          notes.set(id, note);
        }
        notes.get(id).position.set(x, BENCH_NOTE.y, z);
      }
    },
  };
}
