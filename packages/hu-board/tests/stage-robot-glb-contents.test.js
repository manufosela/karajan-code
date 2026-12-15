// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): what assets/robot/build_robot.py leaves out of the pilot robot's
// glb. The stage page cannot compile WebAssembly, so no Draco nor meshopt; the stage brings its own camera,
// lights and gestures, so the glb carries none; the cast draws front faces only.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const GLB = new URL('../public/stage/board-only/robot.glb', import.meta.url);

/** The glb's JSON chunk: header (12 bytes), then the chunk's length and type, then the JSON. */
function gltfJson(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

describe('the pilot robot glb contents', () => {
  const gltf = gltfJson(readFileSync(GLB));

  it('carries no cameras, lights, animations nor extras', () => {
    expect(gltf.cameras).toBeUndefined();
    expect(gltf.animations).toBeUndefined();
    expect(gltf.extensions?.KHR_lights_punctual).toBeUndefined();
    expect(gltf.nodes.filter((n) => n.extras || n.camera !== undefined)).toEqual([]);
  });

  it('is not compressed with anything the stage would need WebAssembly to decode', () => {
    expect(gltf.extensionsUsed ?? []).not.toContain('KHR_draco_mesh_compression');
    expect(gltf.extensionsUsed ?? []).not.toContain('EXT_meshopt_compression');
    expect(gltf.extensionsUsed?.toSorted()).toEqual(['KHR_materials_clearcoat', 'KHR_materials_emissive_strength']);
  });

  it('keeps normals and skinning on every mesh, and draws front faces only', () => {
    for (const { primitives } of gltf.meshes) {
      for (const { attributes } of primitives) {
        expect(Object.keys(attributes).toSorted()).toEqual(['JOINTS_0', 'NORMAL', 'POSITION', 'WEIGHTS_0']);
      }
    }
    expect(gltf.materials.filter((m) => m.doubleSided)).toEqual([]);
    expect(gltf.skins).toHaveLength(1);
  });
});
