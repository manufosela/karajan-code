import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { patchRoleShader } from '../public/stage/role-shader.js';
import { createRiggedFigure, createRiggedRobot, parseRiggedFigure, parseRiggedRobot } from '../public/stage/board-only/rigged-robot.js';
import * as THREE from '../public/stage/three-stage.min.js';

const physical = () => ({ vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} });
const roles = ['MARKER_shell', 'MARKER_screen', 'MARKER_tint', 'MARKER_trim'];
const screen = { role: 'MARKER_screen', tint: 'MARKER_tint', y: 1.25 };
const patched = (options) => { const shader = physical(); patchRoleShader(shader, {}, { roles, ...options }); return shader; };
const comparison = (index) => new RegExp(`\\brole\\s*==\\s*${index}\\b|\\b${index}\\s*==\\s*role\\b`);
const glb = (name) => { const bytes = readFileSync(new URL(`../public/stage/board-only/${name}`, import.meta.url)); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); };

describe('worn paint and screens in the role shader', () => {
  it('keeps the existing shader unchanged when neither option is supplied', () => {
    const shader = patched({});
    const expectedVertex = THREE.ShaderLib.physical.vertexShader.replace('void main() {', 'attribute float role;\nvarying float vRole;\nvoid main() {\n\tvRole = role;');
    const expectedFragment = THREE.ShaderLib.physical.fragmentShader
      .replace('uniform vec3 diffuse;\nuniform vec3 emissive;\nuniform float roughness;\nuniform float metalness;\n', 'uniform vec3 roleColor[ 4 ];\nuniform vec3 roleEmissive[ 4 ];\nuniform vec4 roleSurface[ 4 ];\nvarying float vRole;\n')
      .replace('\tuniform float clearcoat;\n\tuniform float clearcoatRoughness;\n', '')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', ['int role = int( vRole + 0.5 );', 'vec3 diffuse = roleColor[ role ];', 'vec3 emissive = roleEmissive[ role ];', 'float roughness = roleSurface[ role ].x;', 'float metalness = roleSurface[ role ].y;', 'float clearcoat = roleSurface[ role ].z;', 'float clearcoatRoughness = roleSurface[ role ].w;', 'vec4 diffuseColor = vec4( diffuse, opacity );'].join('\n\t'));
    expect(shader.vertexShader).toBe(expectedVertex);
    expect(shader.fragmentShader).toBe(expectedFragment);
  });

  it('uses rest positions and applies both effects after reading the look and before diffuseColor', () => {
    const shader = patched({ worn: ['MARKER_shell', 'MARKER_trim'], screen });
    expect(shader.vertexShader).toMatch(/varying\s+vec3\s+vRest\s*;/);
    expect(shader.fragmentShader).toMatch(/varying\s+vec3\s+vRest\s*;/);
    expect(shader.vertexShader).toMatch(/vRest\s*=\s*position\s*;/);
    expect(shader.vertexShader.indexOf('vRest = position')).toBeLessThan(shader.vertexShader.indexOf('#include <skinning_vertex>'));
    const start = shader.fragmentShader.indexOf('float clearcoatRoughness = roleSurface[ role ].w;');
    const end = shader.fragmentShader.indexOf('vec4 diffuseColor = vec4( diffuse, opacity );');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const effects = shader.fragmentShader.slice(start, end);
    for (const index of [0, 1, 3]) expect(effects).toMatch(comparison(index));
    expect(effects).toMatch(/roleColor\s*\[\s*2\s*\]/);
    expect(effects).toMatch(/\bvRest\b/);
  });

  it.each([
    { worn: ['MARKER_missing_worn'] },
    { screen: { ...screen, role: 'MARKER_missing_screen' } },
    { screen: { ...screen, tint: 'MARKER_missing_tint' } },
  ])('rejects an unknown role in %o', (options) => {
    const missing = options.worn?.[0] ?? (options.screen.role.startsWith('MARKER_missing') ? options.screen.role : options.screen.tint);
    expect(() => patched(options)).toThrow(new RegExp(`^kj stage:.*${missing}`));
  });

  it('includes only the requested effect', () => {
    const worn = patched({ worn: ['MARKER_shell'] });
    const screened = patched({ screen });
    expect(worn.fragmentShader).toMatch(comparison(0));
    expect(worn.fragmentShader).not.toMatch(comparison(1));
    expect(worn.fragmentShader).not.toMatch(/roleColor\s*\[\s*2\s*\]/);
    expect(screened.fragmentShader).toMatch(comparison(1));
    expect(screened.fragmentShader).toMatch(/roleColor\s*\[\s*2\s*\]/);
    expect(screened.fragmentShader).not.toMatch(comparison(0));
  });

  it.each([
    ['robot', 'robot.glb', parseRiggedRobot, createRiggedRobot, { accent: 0x34e07f, name: 'MARKER_robot' }, [0], 3, 5],
    ['figure', 'agent-figure.glb', parseRiggedFigure, createRiggedFigure, { color: 0x34e07f, name: 'MARKER_figure' }, [0, 1], 2, 0],
  ])('compiles the %s body with its worn roles and tinted screen', async (_kind, file, parse, create, look, worn, screenIndex, tintIndex) => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) }) });
    try {
      const model = create(await parse(glb(file)), look);
      const shader = physical();
      model.root.getObjectByName('body').material.onBeforeCompile(shader);
      for (const index of [...worn, screenIndex]) expect(shader.fragmentShader).toMatch(comparison(index));
      expect(shader.fragmentShader).toMatch(new RegExp(`roleColor\\s*\\[\\s*${tintIndex}\\s*\\]`));
      expect(Object.keys(shader.uniforms)).toEqual(expect.arrayContaining(['roleColor', 'roleEmissive', 'roleSurface']));
      expect(shader.uniforms.roleColor.value[tintIndex].getHex()).toBe(look.accent ?? look.color);
      model.dispose();
    } finally { vi.unstubAllGlobals(); }
  });
});
