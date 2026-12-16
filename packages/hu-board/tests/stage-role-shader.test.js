// KJC-TSK-1969 (ADR 0081): the role shader lives in its own module, so any part of the stage (not only
// the Blender robot, which only the board loads) can draw parts of several looks as one mesh, each
// vertex taking its look from its `role`. Standard and physical materials share three's shader source.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { patchRoleShader } from '../public/stage/role-shader.js';
import * as robot from '../public/stage/board-only/rigged-robot.js';
import * as THREE from '../public/stage/three-stage.min.js';

const physical = () => ({
  vertexShader: THREE.ShaderLib.physical.vertexShader,
  fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  uniforms: {},
});

describe('the role shader module', () => {
  it('sizes the uniform arrays by the roles it is given, and reads each vertex\'s role', () => {
    const shader = physical();
    const uniforms = { roleColor: { value: [] } };
    patchRoleShader(shader, uniforms, { roles: ['pad', 'wood', 'post'] });
    for (const name of ['vec3 roleColor', 'vec3 roleEmissive', 'vec4 roleSurface']) expect(shader.fragmentShader).toContain(`uniform ${name}[ 3 ]`);
    expect(shader.vertexShader).toMatch(/attribute float role;/);
    expect(shader.uniforms.roleColor).toBe(uniforms.roleColor);
  });

  it('serves the standard material too: its shader is the same source', () => {
    expect(THREE.ShaderLib.standard.fragmentShader).toBe(THREE.ShaderLib.physical.fragmentShader);
    const shader = { ...physical(), fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    expect(() => patchRoleShader(shader, {}, { roles: ['a'] })).not.toThrow();
  });

  it('fails loudly when three moved a line it relies on', () => {
    const shader = { ...physical(), fragmentShader: 'void main() {}' };
    expect(() => patchRoleShader(shader, {}, { roles: ['a'] })).toThrow(/kj stage/);
  });

  it('is the one the Blender robot uses: the robot no longer writes a shader of its own', () => {
    const source = readFileSync(new URL('../public/stage/board-only/rigged-robot.js', import.meta.url), 'utf8');
    expect(source).toMatch(/from '\.\.\/role-shader\.js'/);
    expect(source).not.toMatch(/uniform vec3 roleColor/);
    const shader = physical();
    robot.patchRoleShader(shader, {});
    expect(shader.fragmentShader).toContain('uniform vec3 roleColor[ 7 ]');
  });

  it('needs no robot: the module imports nothing, it only rewrites shader source', () => {
    const source = readFileSync(new URL('../public/stage/role-shader.js', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual([]);
  });
});
