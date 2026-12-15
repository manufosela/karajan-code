// KJC-TSK-1938, ADR 0082: `node --import ./scripts/three-alias.mjs <script>` lets a Node script import the
// stage's modules, which load the bare `three` (scripts/three-hooks.mjs resolves it to the stage's bundle).
import { register } from 'node:module';

register('./three-hooks.mjs', import.meta.url);
