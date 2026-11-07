from __future__ import annotations

import sys
from math import pi

from mathutils import Vector  # pyright: ignore[reportMissingImports]

import bpy  # pyright: ignore[reportMissingImports]


def main() -> None:
    try:
        separator = sys.argv.index("--")
        shape, raw_size, export_format, output_base = sys.argv[separator + 1 : separator + 5]
    except (ValueError, IndexError):
        raise SystemExit("Expected: -- shape size format output-base")
    size = float(raw_size)
    if shape not in {"cube", "sphere", "cylinder", "electric_bike", "scooter"} or not 0.1 <= size <= 1024:
        raise SystemExit("Unsupported shape or size.")
    if export_format not in {"glb", "fbx", "both"}:
        raise SystemExit("Unsupported export format.")

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    if shape in {"electric_bike", "scooter"}:
        build_vehicle(shape, size)
    else:
        if shape == "sphere":
            bpy.ops.mesh.primitive_uv_sphere_add(radius=size / 2)
        elif shape == "cylinder":
            bpy.ops.mesh.primitive_cylinder_add(radius=size / 2, depth=size)
        else:
            bpy.ops.mesh.primitive_cube_add(size=size)
        obj = bpy.context.object
        obj.name = "BloxBotGeneratedMesh"
        obj.data.name = "BloxBotGeneratedMeshData"

    objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    for obj in objects:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        obj.data.name = obj.name
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=0.02)
        bpy.ops.object.mode_set(mode="OBJECT")
        if not obj.data.uv_layers:
            raise RuntimeError(f"UV unwrapping failed for {obj.name}.")
        if shape in {"electric_bike", "scooter"} and not obj.data.materials:
            raise RuntimeError(f"Vehicle part {obj.name} has no material.")

    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)

    if export_format in {"glb", "both"}:
        bpy.ops.export_scene.gltf(
            filepath=output_base + ".glb",
            export_format="GLB",
            use_selection=True,
        )
    if export_format in {"fbx", "both"}:
        bpy.ops.export_scene.fbx(
            filepath=output_base + ".fbx",
            use_selection=True,
            apply_unit_scale=True,
            bake_space_transform=False,
        )


def material(name: str, color: tuple[float, float, float], roughness: float, metallic: float = 0.0):
    result = bpy.data.materials.new(name=name)
    result.diffuse_color = (*color, 1.0)
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    return result


def add_material(obj, surface) -> None:
    obj.data.materials.append(surface)


def add_beam(name: str, start: tuple[float, float, float], end: tuple[float, float, float], radius: float, surface):
    direction = Vector(end) - Vector(start)
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=12,
        radius=radius,
        depth=direction.length,
        location=(Vector(start) + Vector(end)) / 2,
    )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction)
    add_material(obj, surface)
    return obj


def add_box(name: str, location: tuple[float, float, float], dimensions: tuple[float, float, float], surface):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel = obj.modifiers.new(name="Edge bevel", type="BEVEL")
    bevel.width = min(dimensions) * 0.08
    bevel.segments = 2
    obj.modifiers.new(name="Weighted corner normals", type="WEIGHTED_NORMAL")
    add_material(obj, surface)
    return obj


def add_wheel(name: str, y: float, z: float, radius: float, tire, rim) -> None:
    for suffix, major_radius, minor_radius, surface in (
        ("Tire", radius - 0.055, 0.055, tire),
        ("Rim", radius - 0.115, 0.018, rim),
    ):
        bpy.ops.mesh.primitive_torus_add(
            major_radius=major_radius,
            minor_radius=minor_radius,
            major_segments=32,
            minor_segments=8,
            location=(0, y, z),
            rotation=(0, pi / 2, 0),
        )
        obj = bpy.context.object
        obj.name = f"{name}_{suffix}"
        add_material(obj, surface)
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=16,
        radius=0.075 if radius > 0.3 else 0.055,
        depth=0.16,
        location=(0, y, z),
        rotation=(0, pi / 2, 0),
    )
    obj = bpy.context.object
    obj.name = f"{name}_Hub"
    add_material(obj, rim)


def build_vehicle(shape: str, requested_size: float) -> None:
    frame = material("Frame - enamel", (0.03, 0.32, 0.24), 0.28, 0.45)
    rubber = material("Tires - rubber", (0.025, 0.03, 0.035), 0.86)
    alloy = material("Hardware - brushed alloy", (0.42, 0.47, 0.5), 0.3, 0.82)
    battery = material("Battery - graphite", (0.075, 0.09, 0.1), 0.38, 0.35)
    seat = material("Seat - polymer", (0.045, 0.05, 0.055), 0.65)

    if shape == "electric_bike":
        scale = requested_size / 2.7
        wheel_radius = 0.38
        rear_y, front_y, axle_z = 0.82, -0.98, 0.39
        seat_joint = (0, 0.27, 1.08)
        head_top, head_bottom = (0, -0.47, 1.0), (0, -0.55, 0.78)
        crank, rear_axle, front_axle = (0, 0.0, axle_z), (0, rear_y, axle_z), (0, front_y, axle_z)
        add_wheel("Rear_Wheel", rear_y, axle_z, wheel_radius, rubber, alloy)
        add_wheel("Front_Wheel", front_y, axle_z, wheel_radius, rubber, alloy)
        add_beam("Frame_Seat_Tube", crank, seat_joint, 0.045, frame)
        add_beam("Frame_Top_Tube", seat_joint, head_top, 0.04, frame)
        add_beam("Frame_Down_Tube", crank, head_bottom, 0.06, frame)
        add_beam("Frame_Chain_Stay", crank, rear_axle, 0.035, frame)
        add_beam("Frame_Seat_Stay", seat_joint, rear_axle, 0.035, frame)
        add_beam("Steering_Head_Tube", head_bottom, head_top, 0.07, alloy)
        add_beam("Front_Fork_Left", (-0.07, head_bottom[1], head_bottom[2]), (-0.07, front_y, axle_z), 0.035, alloy)
        add_beam("Front_Fork_Right", (0.07, head_bottom[1], head_bottom[2]), (0.07, front_y, axle_z), 0.035, alloy)
        add_beam("Handlebar", (0, -0.63, 1.24), (0, -0.25, 1.24), 0.025, alloy)
        add_beam("Seat_Post", seat_joint, (0, 0.32, 1.28), 0.03, alloy)
        add_box("Comfort_Saddle", (0, 0.32, 1.3), (0.2, 0.42, 0.08), seat)
        add_box("Removable_Battery", (0, -0.12, 0.72), (0.18, 0.62, 0.27), battery)
        add_box("Rear_Hub_Motor", (0, rear_y, axle_z), (0.2, 0.24, 0.24), battery)
        add_beam("Crank_Axle", (-0.12, 0, axle_z), (0.12, 0, axle_z), 0.07, alloy)
        add_beam("Left_Crank", (-0.13, 0, axle_z), (-0.16, 0.08, axle_z - 0.14), 0.025, alloy)
        add_beam("Right_Crank", (0.13, 0, axle_z), (0.16, -0.08, axle_z - 0.14), 0.025, alloy)
    else:
        scale = requested_size / 2.0
        wheel_radius = 0.22
        rear_y, front_y, axle_z = 0.62, -0.62, 0.24
        add_wheel("Rear_Wheel", rear_y, axle_z, wheel_radius, rubber, alloy)
        add_wheel("Front_Wheel", front_y, axle_z, wheel_radius, rubber, alloy)
        add_box("Deck_Frame", (0, 0, 0.34), (0.28, 1.22, 0.16), frame)
        add_box("Deck_Grip_Surface", (0, 0, 0.43), (0.25, 0.84, 0.025), seat)
        add_beam("Steering_Column", (0, front_y + 0.04, 0.42), (0, front_y + 0.16, 1.48), 0.055, alloy)
        add_beam("Handlebar", (0, front_y - 0.04, 1.48), (0, front_y + 0.36, 1.48), 0.03, rubber)
        add_box("Battery_Pack", (0, 0.12, 0.5), (0.2, 0.53, 0.18), battery)
        add_box("Front_Lamp", (0, front_y + 0.08, 1.24), (0.12, 0.1, 0.09), alloy)

    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.scale *= scale

    bpy.context.scene.unit_settings.system = "METRIC"


if __name__ == "__main__":
    main()
