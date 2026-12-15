# kj stage loads its own full three.js bundle, amending ADR 0046 point 2

Status: accepted
Date: 2026-12-15

## Context

ADR 0081 phase 2 loads rigged glTF robots built by bpy. The stage imports the trimmed three bundle of the landing film, a checked copy (ADR 0046 point 2): it exports 46 names and has no GLTFLoader, AnimationMixer, Bone, Skeleton, SkinnedMesh, InstancedMesh nor loaders. Phases 3 and 4 need them too. The landing factory page (ADR 0052) runs the copied stage scene with the landing bundle.

## Decision

Accepted by the maintainer on 2026-12-15 (delegated: do what you recommend), proposed in KJC-TSK-1938. (1) The stage builds its own bundle, public/stage/three-stage.min.js, with esbuild from three@0.187.0, the film version: all of three plus the addons the film uses and those the asset pipeline needs (GLTFLoader, SkeletonUtils, BufferGeometryUtils; not MeshoptDecoder nor any WebAssembly decoder, which the stage page's CSP refuses to compile: meshopt and KTX2 wait for a decision on wasm-unsafe-eval), from a vendor script in packages/hu-board/scripts. The stage import map and the hu-board tests resolve three to it. (2) public/stage/three.min.js stays the checked copy of the landing bundle, only for the landing, until the landing serves the stage bundle on its factory page and takes the glTF assets (a task for the landing lane). (3) Until then, stage code that needs a name the film bundle lacks is loaded only on the board, by a dynamic import behind a switch, so the landing factory page keeps working.

## Consequences

The kj package grows by the stage bundle (about 700 KB, 180 KB compressed). The stage and the film may differ in three until the landing follows. A new three version is a vendor script run plus a check of the film copy. ADR 0046 point 1 (the cast copy) stays until the robots are glTF.
