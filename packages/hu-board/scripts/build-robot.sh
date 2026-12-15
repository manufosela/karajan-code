#!/usr/bin/env bash
# KJC-TSK-1938 / KJC-TSK-1944, ADR 0081 phase 2: builds public/stage/board-only/robot.glb (the pilot robot) and
# public/stage/board-only/agent-figure.glb (the agent figure), each a rigged glb, with Blender's Python module
# (bpy) from the stage's own geometry (scripts/robot-parts.mjs).
# Needs uv on PATH (it fetches bpy headless, no Blender install; the first run downloads ~350 MB).
# Usage: bash packages/hu-board/scripts/build-robot.sh
set -euo pipefail

BOARD="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cd "$BOARD"
node --import ./scripts/three-alias.mjs scripts/robot-parts.mjs "$WORK/parts.json"
mkdir -p public/stage/board-only
uv run --no-project --python 3.11 --with bpy==5.0.1 \
  python assets/robot/build_robot.py "$WORK/parts.json" public/stage/board-only/robot.glb
node --import ./scripts/three-alias.mjs scripts/robot-parts.mjs "$WORK/figure.json" figure
uv run --no-project --python 3.11 --with bpy==5.0.1 \
  python assets/robot/build_robot.py "$WORK/figure.json" public/stage/board-only/agent-figure.glb
