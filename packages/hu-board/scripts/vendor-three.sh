#!/usr/bin/env bash
# KJC-TSK-1938, ADR 0082: rebuilds public/stage/three-stage.min.js, kj stage's own
# three.js bundle: all of three plus the film's addons and what the glTF robots
# need (GLTFLoader, SkeletonUtils, BufferGeometryUtils). No MeshoptDecoder nor any
# WebAssembly decoder: the stage page's CSP (script-src without wasm-unsafe-eval)
# forbids compiling WebAssembly and the whole bundle would fail to load.
# public/stage/three.min.js stays the film's checked copy (ADR 0046): not touched.
# Usage: bash packages/hu-board/scripts/vendor-three.sh [version]
set -euo pipefail

VERSION="${1:-0.187.0}"
BOARD="$(cd "$(dirname "$0")/.." && pwd)"
ESBUILD="$BOARD/../../node_modules/.bin/esbuild"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

npm pack --silent --pack-destination "$WORK" "three@$VERSION" >/dev/null
mkdir -p "$WORK/node_modules/three"
tar -xzf "$WORK/three-$VERSION.tgz" -C "$WORK/node_modules/three" --strip-components=1

JSM=./node_modules/three/examples/jsm
cat > "$WORK/entry.js" <<EOF
export * from 'three';
export { RoundedBoxGeometry } from '$JSM/geometries/RoundedBoxGeometry.js';
export { RoomEnvironment } from '$JSM/environments/RoomEnvironment.js';
export { EffectComposer } from '$JSM/postprocessing/EffectComposer.js';
export { RenderPass } from '$JSM/postprocessing/RenderPass.js';
export { UnrealBloomPass } from '$JSM/postprocessing/UnrealBloomPass.js';
export { OutputPass } from '$JSM/postprocessing/OutputPass.js';
export { GLTFLoader } from '$JSM/loaders/GLTFLoader.js';
export * as SkeletonUtils from '$JSM/utils/SkeletonUtils.js';
export * as BufferGeometryUtils from '$JSM/utils/BufferGeometryUtils.js';
EOF

mkdir -p "$BOARD/public/stage"
cd "$WORK"
"$ESBUILD" entry.js --bundle --format=esm --minify --legal-comments=inline --outfile="$BOARD/public/stage/three-stage.min.js"
echo "three $VERSION vendored into $BOARD/public/stage/three-stage.min.js"
