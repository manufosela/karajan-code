// HU-5996: kj stage as a workshop, 1: warm light, image-based light (RoomEnvironment) and soft shadows.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { createFactory } from '../public/stage/factory.js';
import { createLights, roomLight } from '../public/stage/light.js';

/** Plain snapshot of a Three.js light's configuration for structural comparison. */
const describeLight = (light) => ({
  type: light.type,
  color: light.color.getHex(),
  groundColor: light.groundColor?.getHex(),
  intensity: light.intensity,
  castShadow: light.castShadow,
  position: light.position.toArray(),
  shadow: light.shadow && {
    radius: light.shadow.radius,
    normalBias: light.shadow.normalBias,
    mapSize: light.shadow.mapSize.toArray(),
    camera: {
      left: light.shadow.camera.left,
      right: light.shadow.camera.right,
      top: light.shadow.camera.top,
      bottom: light.shadow.camera.bottom,
    },
  },
});

/** Extracts the argument expressions passed to every `signal.addEventListener('abort', ...)` call. */
function abortHandlers(source) {
  const handlers = [];
  for (const match of source.matchAll(/signal\.addEventListener\(\s*['"]abort['"]\s*,/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') depth -= 1;
      i += 1;
    }
    handlers.push(source.slice(start, i - 1));
  }
  return handlers;
}

/** Whether `source` invokes `roomLight` with the scene and a `PMREMGenerator` built from its renderer. */
function callsRoomLightWithRendererPmrem(source) {
  if (/(?:\w+\.)?roomLight\(\s*(?:scene\.)?scene\s*,\s*new\s+(?:THREE\.)?PMREMGenerator\(\s*(?:scene\.)?renderer\s*,?\s*\)\s*,?\s*\)/.test(source)) {
    return true;
  }
  for (const [, pmremVar] of source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*new\s+(?:THREE\.)?PMREMGenerator\(\s*(?:scene\.)?renderer\s*,?\s*\)/g)) {
    if (new RegExp(`(?:\\w+\\.)?roomLight\\(\\s*(?:scene\\.)?scene\\s*,\\s*${pmremVar}\\s*,?\\s*\\)`).test(source)) {
      return true;
    }
  }
  return false;
}

/** Whether `source` wires the disposer returned by `roomLight(...)` into a `signal` abort listener. */
function releasesRoomLightOnAbort(source) {
  const handlers = abortHandlers(source);
  if (handlers.some((h) => /\broomLight\(/.test(h))) return true;
  for (const [, name] of source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?roomLight\(/g)) {
    if (handlers.some((h) => new RegExp(`\\b${name}\\b`).test(h))) return true;
    for (const [, prop] of source.matchAll(new RegExp(`(\\w+)\\s*:\\s*${name}\\b`, 'g'))) {
      if (handlers.some((h) => new RegExp(`\\b${prop}\\b`).test(h))) return true;
    }
  }
  for (const [, prop] of source.matchAll(/(\w+)\s*:\s*(?:\w+\.)?roomLight\(/g)) {
    if (handlers.some((h) => new RegExp(`\\b${prop}\\b`).test(h))) return true;
  }
  return false;
}

describe('createLights', () => {
  it('returns one HemisphereLight cooler above than below and one warm shadow-casting DirectionalLight', () => {
    const lights = createLights();
    expect(Array.isArray(lights)).toBe(true);
    expect(lights).toHaveLength(2);

    const sky = lights.find((light) => light instanceof THREE.HemisphereLight);
    const sun = lights.find((light) => light instanceof THREE.DirectionalLight);

    expect(sky).toBeInstanceOf(THREE.HemisphereLight);
    expect(sky.color.getHex()).toBe(0xbfd6ee);
    expect(sky.groundColor.getHex()).toBe(0x3a2a1c);
    expect(sky.intensity).toBe(0.7);
    expect(sky.castShadow).toBe(false);

    expect(sun).toBeInstanceOf(THREE.DirectionalLight);
    expect(sun.color.getHex()).toBe(0xffe0b8);
    expect(sun.intensity).toBe(1.9);
    expect(sun.castShadow).toBe(true);
    expect(lights.filter((light) => light.castShadow)).toEqual([sun]);
  });

  it('gives the sun a soft shadow edge and normalBias while keeping today position, map size and shadow camera', () => {
    const sun = createLights().find((light) => light instanceof THREE.DirectionalLight);

    expect(sun.shadow.radius).toBe(4);
    expect(sun.shadow.normalBias).toBe(0.03);
    expect(sun.position.toArray()).toEqual([-6, 14, 9]);
    expect(sun.shadow.mapSize.toArray()).toEqual([2048, 2048]);
    expect({
      left: sun.shadow.camera.left,
      right: sun.shadow.camera.right,
      top: sun.shadow.camera.top,
      bottom: sun.shadow.camera.bottom,
    }).toEqual({ left: -30, right: 30, top: 14, bottom: -14 });
  });
});

describe('createFactory', () => {
  it('populates the scene with exactly the lights of createLights() and keeps today background and shadow type', () => {
    const renderer = { shadowMap: {} };
    const { scene } = createFactory(renderer, { floor: false });
    const expected = createLights();
    const lights = scene.children.filter((child) => child.isLight);

    expect(scene.children).toHaveLength(expected.length);
    expect(lights.map(describeLight)).toEqual(expected.map(describeLight));
    expect(scene.background).toBeInstanceOf(THREE.Color);
    expect(scene.background.getHex()).toBe(0x0f1520);
    expect(renderer.shadowMap.type).toBe(THREE.PCFShadowMap);
  });

  it('uses createLights() from light.js instead of defining its own', () => {
    const factory = readFileSync(new URL('../public/stage/factory.js', import.meta.url), 'utf8');
    expect(factory).toMatch(/from\s+['"]\.\/light\.js['"]/);
    expect(factory).not.toMatch(/\bfunction\s+createLights\b/);
  });
});

describe('roomLight', () => {
  it('sets scene.environment from RoomEnvironment with sigma 0.04, sets intensity 0.28 and disposes the generator', () => {
    const scene = new THREE.Scene();
    const texture = new THREE.Texture();
    const target = { texture, dispose: vi.fn() };
    const pmrem = { fromScene: vi.fn(() => target), dispose: vi.fn() };

    const release = roomLight(scene, pmrem);

    expect(typeof release).toBe('function');
    expect(pmrem.fromScene).toHaveBeenCalledOnce();
    expect(pmrem.fromScene.mock.calls[0][0]).toBeInstanceOf(THREE.RoomEnvironment);
    expect(pmrem.fromScene.mock.calls[0][1]).toBe(0.04);
    expect(scene.environment).toBe(texture);
    expect(scene.environmentIntensity).toBe(0.28);
    expect(pmrem.dispose).toHaveBeenCalledOnce();
    expect(pmrem.fromScene.mock.invocationCallOrder[0]).toBeLessThan(pmrem.dispose.mock.invocationCallOrder[0]);
    expect(target.dispose).not.toHaveBeenCalled();
  });

  it('returns a function that disposes the environment render target and clears scene.environment', () => {
    const scene = new THREE.Scene();
    const texture = new THREE.Texture();
    const target = { texture, dispose: vi.fn() };
    const pmrem = { fromScene: vi.fn(() => target), dispose: vi.fn() };

    const release = roomLight(scene, pmrem);
    release();

    expect(target.dispose).toHaveBeenCalledOnce();
    expect(scene.environment).toBeNull();
  });
});

describe('the stage page (main.js)', () => {
  const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');
  const factoryLifecycle = main.slice(
    main.indexOf('function buildScene'),
    main.indexOf('async function mountProjectPanel'),
  );

  it('calls roomLight with a PMREMGenerator of its renderer and releases it when the factory signal aborts', () => {
    expect(main).toMatch(/import\s+(?:\{[^}]*\broomLight\b[^}]*\}|\*\s+as\s+\w+)\s+from\s+['"]\.\/light\.js['"]/);
    expect(callsRoomLightWithRendererPmrem(factoryLifecycle)).toBe(true);
    expect(releasesRoomLightOnAbort(factoryLifecycle)).toBe(true);
  });
});
