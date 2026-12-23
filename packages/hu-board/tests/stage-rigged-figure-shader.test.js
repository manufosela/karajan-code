// KJC-TSK-1944: the role shader serves both kinds of body, its uniform arrays sized by the kind's roles
// (the figure and the robot each have eight), and each kind compiles to a program of its own.
import { describe, expect, it } from 'vitest';

import { createRiggedFigure, createRiggedRobot, patchRoleShader } from '../public/stage/board-only/rigged-robot.js';
import * as THREE from '../public/stage/three-stage.min.js';

const physical = () => ({
  vertexShader: THREE.ShaderLib.physical.vertexShader,
  fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  uniforms: {},
});

describe('the role shader of each kind', () => {
  it("sizes the robot's uniform arrays by its eight roles unless told otherwise", () => {
    const shader = physical();
    patchRoleShader(shader, {});
    expect(shader.fragmentShader).toMatch(/uniform vec3 roleColor\[ 8 \]/);
  });

  it("sizes the figure's uniform arrays by its eight roles", () => {
    const shader = physical();
    patchRoleShader(shader, {}, { roles: ['paint', 'trim', 'dark', 'glow', 'metal', 'rubber', 'frame', 'led'] });
    expect(shader.fragmentShader).toMatch(/uniform vec3 roleColor\[ 8 \]/);
    expect(shader.fragmentShader).toMatch(/uniform vec4 roleSurface\[ 8 \]/);
  });

  it('exports the figure next to the robot', () => {
    expect(createRiggedFigure).toBeTypeOf('function');
    expect(createRiggedRobot).toBeTypeOf('function');
  });
});
