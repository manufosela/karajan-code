// KJC-TSK-1969 (ADR 0081): the role shader, shared by every part of the stage that draws its fixed parts
// as one mesh coloured by role. It knows no robot: the caller names the roles, and the uniform arrays are
// sized by them. It imports nothing; it only rewrites the source of three's physical shader.

// KJC-TSK-2025 (HU-6053): worn paint and scan lines. The look was approved from a picture, so its numbers
// are kept as tried in the browser; the roles arrive as indices, constants of the program (no uniform).

/** Declared before main() of both shaders; the rest position of the vertex, before the skinning. */
const WEAR_VARYING = 'varying vec3 vRest;\n';

/** The noise the worn paint is made of, a hash of the lattice so no texture has to be loaded. */
const WEAR_FUNCTIONS = [
  'float wearHash( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }',
  'float wearNoise( vec3 p ) {',
  '\tvec3 i = floor( p ); vec3 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );',
  '\treturn mix( mix( mix( wearHash( i ), wearHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( wearHash( i + vec3( 0, 1, 0 ) ), wearHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),',
  '\t\tmix( mix( wearHash( i + vec3( 0, 0, 1 ) ), wearHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( wearHash( i + vec3( 0, 1, 1 ) ), wearHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );',
  '}',
  '',
].join('\n');

/** Blotches and scratches in the roles whose paint is worn (their indices), measured on the body at rest. */
const wornCode = (indices) => {
  const isWorn = indices.map((index) => `role == ${index}`).join(' || ');
  return [
    `if ( ${isWorn} ) {`,
    '\tfloat blotch = 0.6 * wearNoise( vRest * 5.0 ) + 0.4 * wearNoise( vRest * 14.0 ) - 0.5;',
    '\tfloat scratch = smoothstep( 0.74, 0.86, wearNoise( vec3( vRest.x * 7.0 + vRest.y * 9.0, vRest.y * 60.0 - vRest.x * 16.0, vRest.z * 7.0 ) ) ) * smoothstep( 0.45, 0.65, wearNoise( vRest * 3.0 + 7.0 ) );',
    '\troughness = clamp( roughness + 0.35 * blotch + 0.3 * scratch, 0.05, 1.0 );',
    '\tclearcoatRoughness = clamp( clearcoatRoughness + 0.45 * max( blotch + 0.12, 0.0 ) + 0.35 * scratch, 0.03, 1.0 );',
    '\tclearcoat *= 1.0 - 0.5 * scratch;',
    '\tdiffuse *= 1.0 - 0.1 * scratch - 0.12 * max( blotch, 0.0 );',
    '}',
  ].join('\n\t');
};

/** Scan lines over a glow in the middle of the screen's role (index `role`), lit by the `tint` role's colour. */
const screenCode = ({ role, tint, y }) => [
  `if ( role == ${role} ) {`,
  '\tfloat line = vRest.y * 34.0;',
  '\t// Far away a line is thinner than a pixel: it fades to its average instead of shimmering.',
  '\tfloat dark = mix( smoothstep( 0.3, 0.5, abs( fract( line ) - 0.5 ) ), 0.35, smoothstep( 0.35, 0.8, fwidth( line ) ) );',
  `\tfloat centre = 1.0 - smoothstep( 0.0, 1.0, length( ( vRest.xy - vec2( 0.0, ${Number(y).toFixed(4)} ) ) / vec2( 0.85, 0.6 ) ) );`,
  '\tdiffuse = mix( diffuse * 0.5, diffuse, centre );',
  `\temissive += roleColor[ ${tint} ] * 0.05 * centre;`,
  '\temissive *= 1.0 - 0.55 * dark;',
  '\tdiffuse *= 1.0 - 0.55 * dark;',
  '}',
].join('\n\t');

// Three's physical shader lines the role shader replaces, exactly; each must be there (patchRoleShader).
const ROLE_LINES = {
  uniforms: 'uniform vec3 diffuse;\nuniform vec3 emissive;\nuniform float roughness;\nuniform float metalness;\n',
  clearcoat: '\tuniform float clearcoat;\n\tuniform float clearcoatRoughness;\n',
  diffuse: 'vec4 diffuseColor = vec4( diffuse, opacity );',
  vertexMain: 'void main() {',
};
/** What replaces each of ROLE_LINES in the fragment shader of a body of `n` roles; `wear` is the code of its effects. */
const roleFragment = (n, wear = []) => ({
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
    ...wear,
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

/** The index of `role` in `roles`; throws naming it when the body has no such role. */
function indexOfRole(roles, role, what) {
  const index = roles.indexOf(role);
  if (index < 0) throw new Error(`kj stage: the ${what} role "${role}" is not one of the body's roles (${roles.join(', ')})`);
  return index;
}

/** The effects the options ask for: the declarations before main() and the code after the role's look; null for none. */
function wearOf(roles, { worn = [], screen = null }) {
  const wornIndices = worn.map((role) => indexOfRole(roles, role, 'worn'));
  const screenIndices = screen && {
    role: indexOfRole(roles, screen.role, 'screen'),
    tint: indexOfRole(roles, screen.tint, 'screen tint'),
    y: screen.y,
  };
  const code = [wornIndices.length ? wornCode(wornIndices) : '', screenIndices ? screenCode(screenIndices) : ''].filter(Boolean);
  if (!code.length) return null;
  return { declarations: WEAR_VARYING + (wornIndices.length ? WEAR_FUNCTIONS : ''), code };
}

/**
 * Patches a MeshPhysicalMaterial's shader (onBeforeCompile) so each fragment takes its role's colour,
 * roughness, metalness, clearcoat and emissive from `uniforms` (roleColor, roleEmissive, roleSurface),
 * indexed by the vertex attribute `role`.
 * Worn paint and a scanned screen are written into the source as role indices, constants of the program.
 * @param {{ vertexShader: string, fragmentShader: string, uniforms: object }} shader
 * @param {object} uniforms
 * @param {{ roles: string[], worn?: string[], screen?: { role: string, tint: string, y: number } | null }} body
 *   the roles it colours (their count sizes the uniform arrays); `worn` the roles whose paint is worn;
 *   `screen` the role of the screen, the role whose colour glows in its middle and the height of that
 *   middle in the body at rest.
 */
export function patchRoleShader(shader, uniforms, { roles, worn = [], screen = null }) {
  const wear = wearOf(roles, { worn, screen });
  const replacement = roleFragment(roles.length, wear?.code);
  let fragment = shader.fragmentShader;
  for (const key of Object.keys(replacement)) fragment = replaceLine(fragment, ROLE_LINES[key], replacement[key]);
  if (wear) fragment = replaceLine(fragment, ROLE_LINES.vertexMain, `${wear.declarations}${ROLE_LINES.vertexMain}`);
  // The rest position is read before the skinning, so the marks stay on the same place of the body however it moves.
  const rest = wear ? WEAR_VARYING : '';
  const restAssign = wear ? '\n\tvRest = position;' : '';
  shader.vertexShader = replaceLine(shader.vertexShader, ROLE_LINES.vertexMain,
    `attribute float role;\nvarying float vRole;\n${rest}${ROLE_LINES.vertexMain}\n\tvRole = role;${restAssign}`);
  shader.fragmentShader = fragment;
  Object.assign(shader.uniforms, uniforms);
}
