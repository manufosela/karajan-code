// KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082): the pilot robot from robot.glb (scripts/build-robot.sh), a
// rigged mesh merged into one when it loads (one draw call, its parts coloured by role), answering to the handles of cast/robot.js createRobot so the stage poses it
// as it poses the cast's robot. Board only, loaded by a dynamic import behind ?rig=1 (main.js).
import * as THREE from 'three';
import { createContactShadow } from '../cast/props.js';
import { foldable, mergeAdditions } from '../merge-static.js';

const ROBOT_URL = '/stage/board-only/robot.glb';
const FIGURE_URL = '/stage/board-only/agent-figure.glb';

// The bones the stage poses (each arm's pivot, swing and hand): the one list the template is checked
// against when it loads and every body takes its handles from, so they cannot drift.
const BONES = ['hover', 'head', 'eyes', 'armL', 'armLSwing', 'armLHand', 'armR', 'armRSwing', 'armRHand'];

// What a template holds, by kind: the parts of its body, one per material Blender wrote (a vertex's `role`
// is its part's index in `roles`), the materials the stage colours and its role shader's program.
const KINDS = {
  robot: {
    noun: 'robot',
    roles: ['white', 'grey', 'frame', 'visor', 'glow', 'accent', 'bow'],
    materials: ['accent', 'bow', 'glow'],
    program: 'kj-stage-rigged-robot-roles',
  },
  figure: {
    noun: 'figure',
    roles: ['paint', 'trim', 'dark', 'glow'],
    materials: ['paint', 'trim', 'dark', 'glow'],
    program: 'kj-stage-rigged-figure-roles',
  },
};

/** What `found` holds under each of `names`, refusing at once, by name, every one of them it lacks. */
function required(kind, names, found, noun) {
  const missing = names.filter((name) => !found.has(name));
  if (missing.length > 0) throw new Error(`kj stage: the rigged ${noun} has no ${kind} ${missing.join(', ')}`);
  return Object.fromEntries(names.map((name) => [name, found.get(name)]));
}

/** The bones of `root` the stage poses, by name. */
function bonesOf(root, noun) {
  const found = new Map();
  root.traverse((o) => { if (o.isBone && !found.has(o.name)) found.set(o.name, o); });
  return required('bone', BONES, found, noun);
}

/** The materials of the skinned meshes of `root` the stage colours, by name. */
function materialsOf(root, { noun, materials }) {
  const found = new Map();
  root.traverse((o) => { if (o.isSkinnedMesh) found.set(o.material.name, o.material); });
  return required('material', materials, found, noun);
}

/** The look `material` was authored with, as plain values every robot starts from. */
const authoredLook = (material) => ({
  color: material.color.getHex(),
  roughness: material.roughness,
  metalness: material.metalness,
  clearcoat: material.clearcoat ?? 0,
  clearcoatRoughness: material.clearcoatRoughness ?? 0,
  emissive: material.emissive.getHex(),
  emissiveIntensity: material.emissiveIntensity,
});

/** `mesh`'s geometry with its skinIndex remapped onto `bones` (by bone identity) and tagged with `role`. */
function partGeometry(mesh, bones, role, roles) {
  const source = mesh.geometry;
  const at = mesh.skeleton.bones.map((bone) => {
    if (!bones.includes(bone)) bones.push(bone);
    return bones.indexOf(bone);
  });
  const skinIndex = source.attributes.skinIndex.clone();
  for (let i = 0; i < skinIndex.array.length; i++) skinIndex.array[i] = at[skinIndex.array[i]];
  const geometry = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'skinWeight']) geometry.setAttribute(name, source.attributes[name]);
  geometry.setAttribute('skinIndex', skinIndex);
  const count = source.attributes.position.count;
  geometry.setAttribute('role', new THREE.BufferAttribute(new Float32Array(count).fill(roles.indexOf(role)), 1));
  if (source.index) geometry.setIndex(source.index);
  return geometry;
}

/**
 * The skinned meshes of `root`, one per role; refused when one has no role or they are not bound alike:
 * one parent, one bind matrix and one local transform (position, quaternion, scale), the one mesh keeps.
 */
function partsOf(root, { noun, roles }) {
  const parts = new Map();
  let count = 0;
  root.traverse((o) => { if (o.isSkinnedMesh) { count++; parts.set(o.material.name, o); } });
  const unknown = [...parts.keys()].filter((role) => !roles.includes(role));
  if (unknown.length > 0) throw new Error(`kj stage: the rigged ${noun} has parts of no role: ${unknown.join(', ')}`);
  if (count !== parts.size) throw new Error(`kj stage: the rigged ${noun} has two parts of one role`);
  const meshes = Object.values(required('material', roles, parts, noun));
  for (const mesh of meshes) mesh.updateMatrix();
  const [first] = meshes;
  const alike = (m) => m.parent === first.parent && m.bindMatrix.equals(first.bindMatrix) && m.matrix.equals(first.matrix);
  if (!meshes.every(alike)) {
    throw new Error(`kj stage: the rigged ${noun}'s parts are not bound alike, they cannot be one mesh`);
  }
  return meshes;
}

/** The bind inverse of each of `bones`, from the skeleton of the first of `meshes` that holds it. */
const inversesOf = (bones, meshes) => bones.map((bone) => {
  const { skeleton } = meshes.find((m) => m.skeleton.bones.includes(bone));
  return skeleton.boneInverses[skeleton.bones.indexOf(bone)].clone();
});

/**
 * Merges the template's skinned meshes into one, on one skeleton, drawn as Blender made each part: its
 * material reads each role's authored look (roleMaterial), the looks every robot starts its own from.
 */
function mergeBody(root, kind) {
  const meshes = partsOf(root, kind);
  const bones = [];
  const geometry = THREE.BufferGeometryUtils.mergeGeometries(meshes.map((m) => partGeometry(m, bones, m.material.name, kind.roles)));
  if (!geometry) throw new Error(`kj stage: the rigged ${kind.noun}'s parts could not be merged into one mesh`);
  const authored = Object.fromEntries(meshes.map((m) => [m.material.name, authoredLook(m.material)]));
  const [first] = meshes;
  const body = new THREE.SkinnedMesh(geometry, roleMaterial(liveLooks(authored, kind), kind));
  body.name = 'body';
  body.position.copy(first.position);
  body.quaternion.copy(first.quaternion);
  body.scale.copy(first.scale);
  first.parent.add(body);
  body.bind(new THREE.Skeleton(bones, inversesOf(bones, meshes)), first.bindMatrix);
  root.userData.roleLooks = authored;
  for (const mesh of meshes) mesh.removeFromParent();
}

/**
 * @param {ArrayBuffer} arrayBuffer the glb's bytes.
 * @returns {Promise<THREE.Object3D>} the template scene, its parts merged into one skinned mesh (one draw
 * call); rejected when it lacks a bone the stage poses or a material it colours, so the board keeps the
 * cast's robot (main.js) instead of failing when it builds one.
 */
export const parseRiggedRobot = (arrayBuffer) => parseTemplate(arrayBuffer, KINDS.robot);

/** The template of `kind` from the glb's bytes: refused when it lacks a bone or a material the stage needs. */
async function parseTemplate(arrayBuffer, kind) {
  const gltf = await new THREE.GLTFLoader().parseAsync(arrayBuffer, '');
  bonesOf(gltf.scene, kind.noun);
  materialsOf(gltf.scene, kind);
  mergeBody(gltf.scene, kind);
  return gltf.scene;
}

/** Fetches `url` and parses it as a template of `kind`; fails loudly when the board does not serve it. */
async function loadTemplate(url, kind) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`kj stage: ${url} answered ${res.status}`);
  return parseTemplate(await res.arrayBuffer(), kind);
}

/** Fetches and parses the pilot robot; fails loudly when the board does not serve it. */
export const loadRiggedRobot = (url = ROBOT_URL) => loadTemplate(url, KINDS.robot);

/** @param {ArrayBuffer} arrayBuffer the agent figure glb's bytes; as parseRiggedRobot, for the figure. */
export const parseRiggedFigure = (arrayBuffer) => parseTemplate(arrayBuffer, KINDS.figure);

/** Fetches and parses the agent figure; fails loudly when the board does not serve it. */
export const loadRiggedFigure = (url = FIGURE_URL) => loadTemplate(url, KINDS.figure);

// The cast's shell (cast/robot.js), for the baton.
const shell = (color, extra = {}) => new THREE.MeshPhysicalMaterial({
  color, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15, ...extra,
});

/** `geometry` moved down to `y` and painted `color` (vertex colours), ready to merge with another part. */
function painted(geometry, y, color) {
  geometry.translate(0, y, 0);
  const { r, g, b } = new THREE.Color(color);
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) colors.set([r, g, b], i);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** The cast's baton (cast/robot.js buildBaton): same stick, tip, sizes and transform, in one mesh. */
function buildBaton() {
  const parts = [
    painted(new THREE.CylinderGeometry(0.018, 0.026, 1.45, 10), -0.72, 0xd8dde3),
    painted(new THREE.SphereGeometry(0.04, 12, 8), -1.45, 0xe6eaf0),
  ];
  const baton = new THREE.Mesh(THREE.BufferGeometryUtils.mergeGeometries(parts), shell(0xffffff, { roughness: 0.25, vertexColors: true }));
  for (const part of parts) part.dispose();
  baton.position.y = -0.95;
  baton.rotation.z = 0.35;
  baton.castShadow = true;
  return baton;
}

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
    throw new Error(`kj stage: three's physical shader no longer has "${line.trim()}", the rigged robot cannot colour its parts`);
  }
  return source.replace(line, () => by);
}

/**
 * Patches a MeshPhysicalMaterial's shader (onBeforeCompile) so each fragment takes its role's colour,
 * roughness, metalness, clearcoat and emissive from `uniforms` (roleColor, roleEmissive, roleSurface),
 * indexed by the vertex attribute `role`.
 * @param {{ vertexShader: string, fragmentShader: string, uniforms: object }} shader
 * @param {object} uniforms
 * @param {{ roles: string[] }} kind the body it colours (the robot's by default); its roles size the uniform arrays.
 */
export function patchRoleShader(shader, uniforms, kind = KINDS.robot) {
  const replacement = roleFragment(kind.roles.length);
  let fragment = shader.fragmentShader;
  for (const key of Object.keys(replacement)) fragment = replaceLine(fragment, ROLE_LINES[key], replacement[key]);
  shader.vertexShader = replaceLine(shader.vertexShader, ROLE_LINES.vertexMain,
    `attribute float role;\nvarying float vRole;\n${ROLE_LINES.vertexMain}\n\tvRole = role;`);
  shader.fragmentShader = fragment;
  Object.assign(shader.uniforms, uniforms);
}

/** A robot's live look of a part, from its authored `look`. */
const liveLook = (look) => ({ ...look, color: new THREE.Color(look.color), emissive: new THREE.Color(look.emissive) });

/** Every part's live look, by role, from the `authored` looks (the template keeps them, mergeBody). */
const liveLooks = (authored, { roles }) => Object.fromEntries(roles.map((role) => [role, liveLook(authored[role])]));

/** This robot's looks, by role: as Blender wrote them, accent, bow and glow coloured as the cast colours them. */
function dress(authored, accent, bow) {
  const looks = liveLooks(authored, KINDS.robot);
  looks.accent.color.set(accent);
  looks.accent.emissive.set(accent);
  looks.accent.emissiveIntensity = 0.12;
  looks.bow.color.set(bow);
  looks.glow.color.set(accent);
  looks.glow.emissive.set(accent);
  looks.glow.emissiveIntensity = 2.4;
  return looks;
}

/** The uniforms of `looks`, read when three draws: changing a look changes what is drawn. */
function roleUniforms(looks, { roles }) {
  const ordered = roles.map((role) => looks[role]);
  const emissive = new Float32Array(roles.length * 3);
  const surface = new Float32Array(roles.length * 4);
  const lit = new THREE.Color();
  return {
    roleColor: { value: ordered.map((look) => look.color) },
    roleEmissive: {
      get value() {
        ordered.forEach((look, i) => lit.copy(look.emissive).multiplyScalar(look.emissiveIntensity).toArray(emissive, i * 3));
        return emissive;
      },
    },
    roleSurface: {
      get value() {
        ordered.forEach((l, i) => surface.set([l.roughness, l.metalness, l.clearcoat, l.clearcoatRoughness], i * 4));
        return surface;
      },
    },
  };
}

/** One material for the whole body, built fresh (a clone drops onBeforeCompile), reading `looks`. */
function roleMaterial(looks, kind) {
  const material = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
  const uniforms = roleUniforms(looks, kind);
  material.onBeforeCompile = (shader) => patchRoleShader(shader, uniforms, kind);
  material.customProgramCacheKey = () => kind.program; // every body of a kind compiles to one source
  return material;
}

/** True when `o` and every ancestor of it are visible. */
const shown = (o) => !o || (o.visible && shown(o.parent));

const boneAbove = (o) => (o.isBone ? o : boneAbove(o.parent));

/** The meshes `build` hangs under `bones` that the body can draw: visible, opaque, plain MeshStandardMaterial. */
function hung(bones, build) {
  const before = bones.map((bone) => new Set(bone.children));
  build();
  const found = [];
  bones.forEach((bone, i) => {
    for (const child of bone.children) {
      if (before[i].has(child)) continue;
      child.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && foldable(o.material, []) && shown(o)) found.push(o); });
    }
  });
  return found;
}

/** The back faces of `geometry`, for a two-sided material: the winding reversed, the normals negated. */
function backOf(geometry) {
  const back = geometry.clone();
  back.setIndex(Array.from(geometry.index.array).reverse());
  const { array } = back.attributes.normal;
  for (let i = 0; i < array.length; i++) array[i] = -array[i];
  return back;
}

/**
 * `mesh` as parts of `body`, in its bind space and weighted to the bone it hangs from (added to `bones` and
 * `inverses` when the body had none of it), so the skinned body draws it where it is now.
 */
function skinnedParts({ mesh, bone }, { body, bones, inverses, roles }) {
  if (!bones.includes(bone)) {
    bones.push(bone);
    inverses.push(bone.matrixWorld.clone().invert());
  }
  const toBind = body.bindMatrix.clone().invert()
    .multiply(inverses[bones.indexOf(bone)].clone().invert())
    .multiply(bone.matrixWorld.clone().invert())
    .multiply(mesh.matrixWorld);
  const geometry = mesh.geometry.clone().applyMatrix4(toBind);
  const { count } = geometry.attributes.position;
  if (!geometry.index) geometry.setIndex(Array.from({ length: count }, (_, i) => i));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
  const part = partGeometry({ geometry, skeleton: { bones: [bone] } }, bones, mesh.material.uuid, roles);
  if (geometry.attributes.color) part.setAttribute('color', geometry.attributes.color);
  return mesh.material.side === THREE.DoubleSide ? [part, backOf(part)] : [part];
}

/** `geometry`'s attributes as plain float ones (the glb's may be packed), white where it has no vertex colour. */
function plain(geometry, colored) {
  const out = new THREE.BufferGeometry();
  const { count } = geometry.attributes.position;
  for (const [name, source] of Object.entries(geometry.attributes)) {
    const size = source.itemSize;
    const values = Float32Array.from({ length: count * size }, (_, i) => source.getComponent(Math.floor(i / size), i % size));
    out.setAttribute(name, new THREE.BufferAttribute(values, size));
  }
  if (colored && !out.attributes.color) out.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  out.setIndex(Array.from(geometry.index.array));
  return out;
}

/** Puts the `clothes` ({ mesh, bone }) into the geometry and skeleton of `body`, which become its robot's own. */
function takeIn(body, clothes, roles) {
  const { skeleton } = body;
  const into = { body, roles, bones: [...skeleton.bones], inverses: [...skeleton.boneInverses] };
  const parts = [body.geometry, ...clothes.flatMap((piece) => skinnedParts(piece, into))];
  const colored = parts.some((part) => part.attributes.color);
  const merged = THREE.BufferGeometryUtils.mergeGeometries(parts.map((part) => plain(part, colored)));
  if (!merged) throw new Error('kj stage: the clothes could not be merged into the rigged robot body');
  if (body.userData.ownGeometry) body.geometry.dispose();
  body.geometry = merged;
  body.userData.ownGeometry = true;
  skeleton.dispose();
  body.bind(new THREE.Skeleton(into.bones, into.inverses), body.bindMatrix);
  return colored;
}

/**
 * KJC-TSK-1962: the robot's `absorb`. What `build` hangs on the bones that can be is drawn by the body, each
 * material a new role with a live look (returned by material; `keep` get one even unused); so is the robot's
 * own `baton` when in sight. The rest stays where it is, merged by material.
 */
function absorberOf({ root, body, bones, looks, baton }) {
  let roles = KINDS.robot.roles;
  return (build, { keep = [] } = {}) => {
    const anchors = Object.values(bones);
    let clothes = [];
    mergeAdditions(anchors, () => {
      const found = hung(anchors, build);
      if (baton.parent && shown(baton)) found.push(baton);
      root.updateMatrixWorld(true);
      clothes = found.map((mesh) => ({ mesh, bone: boneAbove(mesh.parent) }));
      // Out of the scene, their world matrices stay as they were: what takeIn places them by.
      for (const mesh of found) mesh.removeFromParent();
    });
    const meshes = clothes.map(({ mesh }) => mesh);
    // The baton's role (white, its colours per vertex) is there even while a held prop hides it.
    const materials = [...new Set([...meshes.map((mesh) => mesh.material), ...keep, baton.material])];
    for (const material of materials) looks[material.uuid] = liveLook(authoredLook(material));
    roles = [...new Set([...roles, ...materials.map((material) => material.uuid)])];
    const colored = takeIn(body, clothes, roles);
    for (const thing of [...meshes.flatMap((mesh) => [mesh.geometry, mesh.material]), body.material]) thing.dispose();
    body.material = roleMaterial(looks, { ...KINDS.robot, roles, program: `${KINDS.robot.program}-${roles.length}` });
    body.material.vertexColors = colored;
    return new Map(materials.map((material) => [material, looks[material.uuid]]));
  };
}

/** Adds to `owned` what `o` holds that its robot frees: never a shared skinned geometry (see disposerOf). */
function collect(o, owned) {
  if (o.isSkinnedMesh) {
    owned.skeletons.add(o.skeleton);
    owned.materials.add(o.material);
    if (o.userData.ownGeometry) owned.geometries.add(o.geometry);
    return;
  }
  if (o.geometry) owned.geometries.add(o.geometry);
  if (o.material?.map) owned.textures.add(o.material.map);
  if (o.material) owned.materials.add(o.material);
}

/**
 * What a robot leaving the floor frees, found when it leaves: each skinned mesh's skeleton (its bone
 * texture) and the material built for it (roleMaterial), never its geometry while shared with the template and
 * every other robot (only the one it made of its own, absorbing clothes); every other mesh (the baton, the shadow, whatever the stage hung on it later) whole: its
 * geometry, its material and the material's map. The props it built for itself (`props`) are its own even
 * once the stage took them off (plumber.js clears the hand for its wrench). Each thing is freed once.
 */
function disposerOf(root, props) {
  return () => {
    const owned = { skeletons: new Set(), materials: new Set(), geometries: new Set(), textures: new Set() };
    for (const tree of [root, ...props]) tree.traverse((o) => collect(o, owned));
    for (const group of Object.values(owned)) for (const thing of group) thing.dispose();
  };
}

const armOf = (bones, side) => ({
  pivot: bones[`arm${side}`], swing: bones[`arm${side}Swing`], hand: bones[`arm${side}Hand`],
});

/**
 * A robot like cast/robot.js createRobot's, from the parsed template.
 * @param {THREE.Object3D} template what parseRiggedRobot answered.
 * @param {{ accent: number, bow?: number, name: string }} look
 */
export function createRiggedRobot(template, { accent, bow = accent, name }) {
  const root = THREE.SkeletonUtils.clone(template);
  root.name = name;
  const looks = dress(template.userData.roleLooks, accent, bow);
  const glow = looks.glow;
  const body = root.getObjectByName('body');
  body.material = roleMaterial(looks, KINDS.robot);
  body.castShadow = true;
  body.frustumCulled = false; // its bounds stay where the bones were at rest
  const accentColor = new THREE.Color(accent);
  const bones = bonesOf(root, 'robot');
  const { hover, head, eyes } = bones;
  const armL = armOf(bones, 'L');
  const armR = armOf(bones, 'R');
  const baton = buildBaton();
  const shadow = createContactShadow();
  armR.hand.add(baton);
  root.add(shadow);
  return {
    root, hover, head, eyes, armL, armR,
    /** Draws what `build` hangs on the bones inside the body (absorberOf). */
    absorb: absorberOf({ root, body, bones, looks, baton }),
    /** Frees what this robot owns when it leaves the floor (agents-floor.js dispose). */
    dispose: disposerOf(root, [baton, shadow]),
    /**
     * This robot's live look of a part (`ROLES`): change its colour or emissive intensity and the part
     * draws so (plumber.js turns the white grey).
     */
    look(role) {
      if (!Object.hasOwn(looks, role)) throw new Error(`kj stage: the rigged robot has no part ${role}`);
      return looks[role];
    },
    /** Glow of eyes and mouth: 0 is off, 1 is the resting glow. */
    setGlow(level) {
      glow.emissiveIntensity = 2.4 * level;
      glow.color.setScalar(0).lerp(accentColor, Math.min(1, level));
    },
    /** 0 = eyes open, 1 = closed. */
    setBlink(amount) { eyes.scale.y = 1 - 0.9 * amount; },
    /** Pose an arm: spread swings it sideways (0 down, ~2.5 up), forward swings it to the front. */
    pose(arm, spread, forward = 0) {
      const a = arm === 'L' ? armL : armR;
      a.pivot.rotation.z = (arm === 'L' ? -1 : 1) * spread;
      a.swing.rotation.x = -forward;
    },
  };
}

const EYES_LIT = 0xf4f8ff;

/** The figure's looks (agent-figure.js): paint in `color`, trim darker, the dark screen and the lit eyes as authored. */
function dressFigure(authored, color) {
  const looks = liveLooks(authored, KINDS.figure);
  looks.paint.color.set(color);
  looks.trim.color.copy(new THREE.Color(color).multiplyScalar(0.62));
  looks.glow.color.set(EYES_LIT);
  looks.glow.emissive.set(EYES_LIT);
  looks.glow.emissiveIntensity = 1.6;
  return looks;
}

/**
 * An agent figure like agent-figure.js createAgentFigure's, from the parsed template.
 * @param {THREE.Object3D} template what parseRiggedFigure answered.
 * @param {{ color: number, name: string }} look
 */
export function createRiggedFigure(template, { color, name }) {
  const root = THREE.SkeletonUtils.clone(template);
  root.name = name;
  const looks = dressFigure(template.userData.roleLooks, color);
  const body = root.getObjectByName('body');
  body.material = roleMaterial(looks, KINDS.figure);
  body.castShadow = true;
  body.frustumCulled = false; // its bounds stay where the bones were at rest
  const bones = bonesOf(root, 'figure');
  const { hover, head, eyes } = bones;
  const armL = armOf(bones, 'L');
  const armR = armOf(bones, 'R');
  const shadow = createContactShadow();
  root.add(shadow);
  const lit = new THREE.Color(EYES_LIT);
  return {
    root, hover, head, eyes, armL, armR,
    /** Frees what this figure owns when it leaves the floor (agents-floor.js dispose). */
    dispose: disposerOf(root, [shadow]),
    /** This figure's live look of a part (`KINDS.figure.roles`). */
    look(role) {
      if (!Object.hasOwn(looks, role)) throw new Error(`kj stage: the rigged figure has no part ${role}`);
      return looks[role];
    },
    /** Glow of eyes and mouth: 0 is off, 1 is the resting glow. */
    setGlow(level) {
      looks.glow.emissiveIntensity = 1.6 * level;
      looks.glow.color.setScalar(0).lerp(lit, Math.min(1, level));
    },
    /** 0 = eyes open, 1 = closed. */
    setBlink(amount) { eyes.scale.y = 1 - 0.9 * amount; },
    /** Pose an arm: spread swings it sideways, forward swings it to the front. */
    pose(arm, spread, forward = 0) {
      const a = arm === 'L' ? armL : armR;
      a.pivot.rotation.z = (arm === 'L' ? -1 : 1) * spread;
      a.swing.rotation.x = -forward;
    },
  };
}
