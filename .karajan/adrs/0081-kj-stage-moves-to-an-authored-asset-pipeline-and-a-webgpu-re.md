# kj stage moves to an authored asset pipeline and a WebGPU renderer for performance and realism

Status: accepted
Date: 2026-12-14

## Context

On 2026-12-14 the maintainer asked to weigh Blender, Three.js, WebGPU, custom shaders, inverse kinematics, advanced physics and all the computing power at hand for kj stage, for more performance and realism, even if it means a rewrite. Measured in Chromium on the karajan-code factory: a trimmed three.js r187 (WebGL2 only), every robot and the hall built from primitives in code (about 215 geometry constructors), no instancing or merging, 940 draw calls and about 304k triangles a frame with the PCF soft shadow pass, 16 programs, 65 textures, 25 MB of heap, 8.5 ms of CPU a frame (median). The frame pacing of KJC-TSK-1893 already holds. The bottleneck is the CPU submitting draw calls, not pixels or shaders. ADR 0046 (the cast is a checked copy of the landing film) and ADR 0048 (nothing moves without a real event) bind the stage.

## Decision

Accepted by the maintainer on 2026-12-14, starting with phases 0 and 1 (KJC-TSK-1934); proposed in KJC-TSK-1933. Approach B, staged so each phase is measured: (0) a reproducible benchmark (npm run bench:stage) with a budget of at most 150 draw calls, 150k triangles and 4 ms of CPU a frame on an integrated GPU; (1) instance and merge the static hall in the current code; (2) a Blender pilot: bpy scripts in the repo build rigged glTF robots (meshopt, KTX2) headless, with baked light and occlusion; (3) three.js WebGPURenderer with TSL materials (PBR with image-based light, AgX tone mapping, rim and outline, GTAO and bloom) behind a switch, falling back to WebGL2; (4) skeletal rigs with inverse kinematics and one animation clip per real event, so feet plant, hands take the piece and the Sentinel looks at the lane, never inventing motion (ADR 0048); (5) rendering in a worker with OffscreenCanvas; (6) optional Rapier physics in a worker, only for the consequences of real events. The landing film consumes the same glTF assets, which replaces the checked copy of ADR 0046. Rejected: evolving the primitives only (approach A: faster but caps realism), and another engine (Babylon.js, PlayCanvas, Godot or Unity web exports: a second rewrite of the film and packages of 10 to 30 MB).

## Consequences

The kj package grows by the glTF assets (an estimated 1 to 3 MB) and, with phase 6, by about 1.5 MB of WASM; the cap is the maintainer's call. Assets stay reviewable because they are built from bpy scripts, never hand-made binaries without a source, and Blender becomes a build tool for the stage. The pure, tested logic (layout, live, director, census) is kept. The landing lane takes the shared assets in its own work. The frame pacing stays: more power is spent only while something real moves.
