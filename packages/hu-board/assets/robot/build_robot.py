# KJC-TSK-1938, ADR 0081 phase 2: builds the pilot robot as a rigged glb with Blender's Python module (bpy).
# It reads the cast robot's parts (scripts/robot-parts.mjs: bones, triangles per bone, looks per material) and
# writes one armature whose bones rest unrotated where the cast's groups sit, plus one skinned mesh per
# material role, with the cast's normals and Principled BSDF looks. No compression: the stage cannot run wasm.
# Run: uv run --no-project --python 3.11 --with bpy==5.0.1 python build_robot.py <parts.json> <out.glb>
# (scripts/build-robot.sh does it for the conductor).
import json
import struct
import sys

import bpy

BONE_LENGTH = 0.1


def to_blender(x, y, z):
    """three is Y-up, Blender is Z-up; the glTF exporter's +Y up conversion turns this back."""
    return (x, -z, y)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(value):
    return tuple(srgb_to_linear(((value >> shift) & 0xFF) / 255) for shift in (16, 8, 0))


def rest_places(bones):
    """Each bone's rest place in the robot's frame: the sum of its parents' positions."""
    places = {}
    for bone in bones:
        local = bone["position"]
        base = places[bone["parent"]] if bone["parent"] else (0, 0, 0)
        places[bone["name"]] = tuple(b + v for b, v in zip(base, local))
    return places


def build_armature(bones):
    armature = bpy.data.objects.new("robot", bpy.data.armatures.new("robot"))
    bpy.context.scene.collection.objects.link(armature)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="EDIT")
    places = rest_places(bones)
    for bone in bones:
        edit = armature.data.edit_bones.new(bone["name"])
        head = to_blender(*places[bone["name"]])
        edit.head = head
        edit.tail = (head[0], head[1], head[2] + BONE_LENGTH)
        edit.roll = 0
        edit.use_connect = False
        if bone["parent"]:
            edit.parent = armature.data.edit_bones[bone["parent"]]
    bpy.ops.object.mode_set(mode="OBJECT")
    return armature


def build_material(role, look):
    material = bpy.data.materials.new(role)
    material.use_backface_culling = True  # the cast draws front faces only: glTF doubleSided false
    bsdf = material.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*hex_to_linear(look["color"]), 1)
    bsdf.inputs["Roughness"].default_value = look["roughness"]
    bsdf.inputs["Metallic"].default_value = look["metalness"]
    if look["clearcoat"]:
        bsdf.inputs["Coat Weight"].default_value = look["clearcoat"]
        bsdf.inputs["Coat Roughness"].default_value = look["clearcoatRoughness"]
    if look["emissive"]:
        bsdf.inputs["Emission Color"].default_value = (*hex_to_linear(look["emissive"]), 1)
        bsdf.inputs["Emission Strength"].default_value = look["emissiveIntensity"]
    return material


def gather(parts):
    """All the parts of one role as one vertex list, faces and normals, with the bone of every vertex."""
    vertices, normals, faces, owners = [], [], [], []
    for part in parts:
        base = len(vertices)
        p, n = part["positions"], part["normals"]
        for i in range(0, len(p), 3):
            vertices.append(to_blender(*p[i:i + 3]))
            normals.append(to_blender(*n[i:i + 3]))
            owners.append(part["bone"])
        ix = part["index"]
        faces.extend(tuple(base + v for v in ix[i:i + 3]) for i in range(0, len(ix), 3))
    return vertices, normals, faces, owners


def build_mesh(role, parts, material, armature):
    vertices, normals, faces, owners = gather(parts)
    mesh = bpy.data.meshes.new(role)
    mesh.from_pydata(vertices, [], faces)
    # Smooth faces share one normal space per vertex, so the exporter keeps each vertex whole.
    mesh.shade_smooth()
    mesh.normals_split_custom_set_from_vertices(normals)
    mesh.materials.append(material)
    obj = bpy.data.objects.new(role, mesh)
    bpy.context.scene.collection.objects.link(obj)
    for bone in sorted(set(owners)):
        group = obj.vertex_groups.new(name=bone)
        group.add([i for i, owner in enumerate(owners) if owner == bone], 1.0, "REPLACE")
    obj.parent = armature
    obj.modifiers.new("rig", "ARMATURE").object = armature
    return obj


def export(path):
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_yup=True,
        export_cameras=False, export_lights=False, export_animations=False, export_extras=False,
        export_draco_mesh_compression_enable=False, export_normals=True, export_skins=True,
        export_materials="EXPORT", export_apply=False,
    )


def restore_emission(path, materials):
    """The exporter folds the strength into the colour (glow: accent x 2.4, rescaled to a max of 1); the cast
    keeps the colour and the intensity apart, so put them back as the cast has them. Same light either way."""
    with open(path, "rb") as f:
        glb = f.read()
    (json_length,) = struct.unpack_from("<I", glb, 12)
    doc = json.loads(glb[20:20 + json_length])
    for material in doc["materials"]:
        look = materials[material["name"]]
        if look["emissive"] and look["emissiveIntensity"] > 1:
            material["emissiveFactor"] = list(hex_to_linear(look["emissive"]))
            material["extensions"]["KHR_materials_emissive_strength"]["emissiveStrength"] = look["emissiveIntensity"]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    rest = glb[20 + json_length:]
    header = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + len(rest))
    with open(path, "wb") as f:
        f.write(header + struct.pack("<I4s", len(text), b"JSON") + text + rest)


def main(parts_path, out_path):
    with open(parts_path, encoding="utf-8") as f:
        data = json.load(f)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    armature = build_armature(data["bones"])
    for role, look in data["materials"].items():
        parts = [p for p in data["parts"] if p["material"] == role]
        build_mesh(role, parts, build_material(role, look), armature)
    export(out_path)
    restore_emission(out_path, data["materials"])


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: build_robot.py <parts.json> <out.glb>")
    main(sys.argv[1], sys.argv[2])
