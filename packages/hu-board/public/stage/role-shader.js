// KJC-TSK-1969 (ADR 0081): the role shader, shared by every part of the stage that draws its fixed parts
// as one mesh coloured by role. It knows no robot: the caller names the roles, and the uniform arrays are
// sized by them. It imports nothing; it only rewrites the source of three's physical shader.

// Three's physical shader lines the role shader replaces, exactly; each must be there (patchRoleShader).
const ROLE_LINES = {
  uniforms: 'uniform vec3 diffuse;\nuniform vec3 emissive;\nuniform float roughness;\nuniform float metalness;\n',
  clearcoat: '\tuniform float clearcoat;\n\tuniform float clearcoatRoughness;\n',
  diffuse: 'vec4 diffuseColor = vec4( diffuse, opacity );',
  vertexMain: 'void main() {',
};
/** What replaces each of ROLE_LINES in the fragment shader of a body of `n` roles. */
const roleFragment = (n) => ({
  uniforms: `uniform vec3 roleColor[ ${n} ];\nuniform vec3 roleEmissive[ ${n} ];\nuniform vec4 roleSurface[ ${n} ];\nvarying float vRole;\n`,
  clearcoat: '',
  diffuse: [
    'int role = int( vRole + 0.5 );',
    'vec3 diffuse = roleColor[ role ];',
    'vec3 emissive = roleEmissive[ role ];',
    'float roughness = roleSurface[ role ].x;',
    'float metalness = roleSurface[ role ].y;',
    'float clearcoat = roleSurface[ role ].z;',
    'float clearcoatRoughness = roleSurface[ role ].w;',
    ROLE_LINES.diffuse,
  ].join('\n\t'),
});

/** `source` with `line` replaced by `by`; throws when three no longer writes `line`. */
function replaceLine(source, line, by) {
  if (!source.includes(line)) {
    throw new Error(`kj stage: three's physical shader no longer has "${line.trim()}", the parts cannot be coloured by role`);
  }
  return source.replace(line, () => by);
}

/**
 * Patches a MeshPhysicalMaterial's shader (onBeforeCompile) so each fragment takes its role's colour,
 * roughness, metalness, clearcoat and emissive from `uniforms` (roleColor, roleEmissive, roleSurface),
 * indexed by the vertex attribute `role`.
 * @param {{ vertexShader: string, fragmentShader: string, uniforms: object }} shader
 * @param {object} uniforms
 * @param {{ roles: string[] }} body the roles it colours; their count sizes the uniform arrays.
 */
export function patchRoleShader(shader, uniforms, { roles }) {
  const replacement = roleFragment(roles.length);
  let fragment = shader.fragmentShader;
  for (const key of Object.keys(replacement)) fragment = replaceLine(fragment, ROLE_LINES[key], replacement[key]);
  shader.vertexShader = replaceLine(shader.vertexShader, ROLE_LINES.vertexMain,
    `attribute float role;\nvarying float vRole;\n${ROLE_LINES.vertexMain}\n\tvRole = role;`);
  shader.fragmentShader = fragment;
  Object.assign(shader.uniforms, uniforms);
}
