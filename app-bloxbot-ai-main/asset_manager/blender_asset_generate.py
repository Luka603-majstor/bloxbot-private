from __future__ import annotations

import json
import math
import random
import sys
from pathlib import Path

import bpy  # pyright: ignore[reportMissingImports]
from mathutils import Vector  # pyright: ignore[reportMissingImports]


PROFILES = {
    "modern_house": {"category": "residential", "floors": 2, "roof": "flat"},
    "european_house": {"category": "residential", "floors": 2, "roof": "gable"},
    "apartment_block": {"category": "residential", "floors": 5, "roof": "flat"},
    "villa": {"category": "residential", "floors": 2, "roof": "hip"},
    "suburban_house": {"category": "residential", "floors": 2, "roof": "gable"},
    "shopping_center": {"category": "commercial", "floors": 2, "roof": "flat"},
    "restaurant": {"category": "commercial", "floors": 1, "roof": "flat"},
    "cafe": {"category": "commercial", "floors": 1, "roof": "flat"},
    "supermarket": {"category": "commercial", "floors": 1, "roof": "flat"},
    "hotel": {"category": "commercial", "floors": 6, "roof": "flat"},
    "gas_station": {"category": "commercial", "floors": 1, "roof": "flat"},
    "office": {"category": "commercial", "floors": 6, "roof": "flat"},
    "factory": {"category": "industrial", "floors": 2, "roof": "shed"},
    "warehouse": {"category": "industrial", "floors": 1, "roof": "shed"},
    "workshop": {"category": "industrial", "floors": 1, "roof": "gable"},
    "parking_structure": {"category": "industrial", "floors": 4, "roof": "flat"},
    "industrial_storage": {"category": "industrial", "floors": 1, "roof": "flat"},
}
STYLES = {"modern", "european", "traditional", "industrial", "urban", "rustic"}
FEATURES = {
    "balconies",
    "chimney",
    "awnings",
    "signage",
    "loading_dock",
    "garage_doors",
    "canopy",
    "roof_tiles",
    "gutters",
    "air_conditioning",
    "solar_panels",
    "entrance_steps",
    "parking_bays",
}
PROPS = {"street_lamp", "bench", "sign", "crate", "tree"}


def main() -> None:
    try:
        separator = sys.argv.index("--")
        spec_path, output_base, export_format, report_path, preview_path = sys.argv[separator + 1 : separator + 6]
    except (ValueError, IndexError) as error:
        raise SystemExit("Expected: -- spec-json output-base format quality-json") from error

    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    if export_format not in {"glb", "fbx", "both"}:
        raise ValueError("Unsupported export format.")
    validate_spec(spec)
    random.seed(spec.get("seed", 7))
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)

    profile = spec["profile"]
    if profile in PROFILES:
        build_building(spec, PROFILES[profile])
    else:
        build_prop(spec)

    objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not objects or len(objects) > 1200:
        raise RuntimeError(f"Generated mesh object count is invalid: {len(objects)}")
    unwrap_meshes(objects)
    objects = merge_material_batches(objects)
    if not objects or len(objects) > 256:
        raise RuntimeError(f"Optimized mesh object count is invalid: {len(objects)}")
    quality = inspect_asset(objects, spec)
    if not quality["valid"]:
        raise RuntimeError("Generated asset failed quality inspection: " + "; ".join(quality["issues"]))
    render_preview(objects, preview_path)
    quality["preview_rendered"] = True

    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if export_format in {"glb", "both"}:
        bpy.ops.export_scene.gltf(
            filepath=output_base + ".glb",
            export_format="GLB",
            use_selection=True,
            export_apply=True,
        )
    if export_format in {"fbx", "both"}:
        bpy.ops.export_scene.fbx(
            filepath=output_base + ".fbx",
            use_selection=True,
            apply_unit_scale=True,
            bake_space_transform=False,
            path_mode="COPY",
        )
    Path(report_path).write_text(json.dumps(quality, ensure_ascii=True), encoding="utf-8")


def validate_spec(spec: object) -> None:
    if not isinstance(spec, dict):
        raise ValueError("Asset specification must be a JSON object.")
    if set(spec) - {
        "name", "profile", "style", "width", "height", "depth", "floors", "seed", "features"
    }:
        raise ValueError("Asset specification contains unsupported fields.")
    profile = spec.get("profile")
    if not isinstance(profile, str) or (profile not in PROFILES and profile not in PROPS):
        raise ValueError("Unsupported profile.")
    style = spec.get("style", "modern")
    if not isinstance(style, str) or style not in STYLES:
        raise ValueError("Unsupported style.")
    for key, default, minimum, maximum in (
        ("width", 18, 4, 64),
        ("height", 12, 4, 80),
        ("depth", 14, 4, 64),
    ):
        value = spec.get(key)
        if value is not None and (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or not minimum <= value <= maximum
        ):
            raise ValueError(f"{key} must be between {minimum} and {maximum}.")
    floors = spec.get("floors")
    if floors is not None and (
        isinstance(floors, bool) or not isinstance(floors, int) or not 1 <= floors <= 12
    ):
        raise ValueError("floors must be an integer between 1 and 12.")
    seed = spec.get("seed", 7)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**31 - 1:
        raise ValueError("seed must be an integer between 0 and 2147483647.")
    features = spec.get("features", [])
    if (
        not isinstance(features, list)
        or len(features) > len(FEATURES)
        or any(not isinstance(item, str) or item not in FEATURES for item in features)
        or len(set(features)) != len(features)
    ):
        raise ValueError("features must be a unique array of supported details.")
    if profile in PROFILES:
        profile_floors = floors or PROFILES[profile]["floors"]
        height = spec.get("height") or max(12, profile_floors * 3.2 + 1.5)
        if height < profile_floors * 2.5:
            raise ValueError("height must allow at least 2.5 units per floor.")


def make_material(name: str, color: tuple[float, float, float], roughness: float, metallic: float = 0.0):
    surface = bpy.data.materials.new(name=name)
    surface.diffuse_color = (*color, 1)
    surface.use_nodes = True
    shader = surface.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    return surface


def palette(style: str, category: str) -> dict[str, object]:
    if category == "industrial" or style == "industrial":
        colors = {
            "wall": (0.34, 0.39, 0.41),
            "trim": (0.17, 0.21, 0.23),
            "roof": (0.12, 0.16, 0.18),
            "accent": (0.88, 0.48, 0.12),
        }
    elif style == "european" or style == "traditional":
        colors = {
            "wall": random.choice([(0.74, 0.61, 0.46), (0.78, 0.72, 0.62), (0.66, 0.49, 0.39)]),
            "trim": (0.24, 0.20, 0.17),
            "roof": random.choice([(0.30, 0.13, 0.10), (0.21, 0.19, 0.17)]),
            "accent": (0.39, 0.29, 0.20),
        }
    elif style == "rustic":
        colors = {
            "wall": (0.47, 0.34, 0.23),
            "trim": (0.25, 0.19, 0.13),
            "roof": (0.24, 0.14, 0.11),
            "accent": (0.56, 0.36, 0.16),
        }
    else:
        colors = {
            "wall": random.choice([(0.72, 0.75, 0.75), (0.80, 0.78, 0.72), (0.59, 0.65, 0.67)]),
            "trim": (0.18, 0.21, 0.23),
            "roof": (0.12, 0.15, 0.17),
            "accent": (0.16, 0.38, 0.48),
        }
    return {
        "wall": make_material("Facade plaster", colors["wall"], 0.82),
        "trim": make_material("Architectural trim", colors["trim"], 0.72),
        "roof": make_material("Roof finish", colors["roof"], 0.7),
        "accent": make_material("Accent finish", colors["accent"], 0.55),
        "glass": make_material("Tinted glass", (0.10, 0.23, 0.29), 0.16, 0.2),
        "metal": make_material("Painted metal", (0.16, 0.19, 0.20), 0.42, 0.55),
        "concrete": make_material("Concrete", (0.42, 0.42, 0.40), 0.92),
        "wood": make_material("Exterior timber", (0.30, 0.20, 0.12), 0.78),
    }


def add_box(name: str, location: tuple[float, float, float], size: tuple[float, float, float], surface):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if surface:
        obj.data.materials.append(surface)
    return obj


def add_cylinder(name: str, location: tuple[float, float, float], radius: float, depth: float, surface):
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    if surface:
        obj.data.materials.append(surface)
    return obj


def add_beam(name: str, start: Vector, end: Vector, radius: float, surface):
    direction = end - start
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=10, radius=radius, depth=direction.length, location=(start + end) / 2
    )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction)
    obj.data.materials.append(surface)
    return obj


def add_roof(name: str, width: float, depth: float, z: float, style: str, surface) -> None:
    if style == "flat":
        add_box(name, (0, 0, z), (width + 0.8, depth + 0.8, 0.35), surface)
        return
    if style == "shed":
        rise = min(depth, 5) * 0.22
        vertices = [
            (-width / 2, -depth / 2, z),
            (width / 2, -depth / 2, z),
            (width / 2, depth / 2, z + rise),
            (-width / 2, depth / 2, z + rise),
        ]
        faces = [(0, 1, 2, 3)]
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.materials.append(surface)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        return
    if style == "hip":
        vertices = [
            (-width / 2, -depth / 2, z), (width / 2, -depth / 2, z),
            (width / 2, depth / 2, z), (-width / 2, depth / 2, z),
            (0, -depth / 2, z + min(width, depth) * 0.28),
            (0, depth / 2, z + min(width, depth) * 0.28),
        ]
        faces = [(0, 1, 4), (3, 5, 2), (0, 4, 5, 3), (4, 1, 2, 5)]
    else:
        vertices = [
            (-width / 2, -depth / 2, z), (width / 2, -depth / 2, z),
            (width / 2, depth / 2, z), (-width / 2, depth / 2, z),
            (-width / 2, 0, z + min(depth, 5) * 0.42),
            (width / 2, 0, z + min(depth, 5) * 0.42),
        ]
        faces = [(0, 1, 5, 4), (3, 4, 5, 2), (0, 4, 3), (1, 2, 5)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(surface)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)


def build_building(spec: dict, config: dict) -> None:
    width = float(spec.get("width") or 18)
    depth = float(spec.get("depth") or 14)
    floors = int(spec.get("floors") or config["floors"])
    height = float(spec.get("height") or max(12, floors * 3.2 + 1.5))
    floor_height = height / floors
    wall_thickness = max(0.35, min(width, depth) * 0.035)
    materials = palette(spec.get("style", "modern"), config["category"])
    wall, trim = materials["wall"], materials["trim"]
    roof, glass = materials["roof"], materials["glass"]
    concrete, metal = materials["concrete"], materials["metal"]
    features = set(spec.get("features", []))
    profile = spec["profile"]
    roof_style = config["roof"]
    if "roof_tiles" in features and roof_style == "flat" and config["category"] != "industrial":
        roof_style = "gable"

    add_box("Foundation", (0, 0, 0.2), (width + 0.8, depth + 0.8, 0.4), concrete)
    add_box("Ground floor slab", (0, 0, 0.48), (width, depth, 0.18), trim)
    window_count = max(2, min(5, int(width // 3.8)))
    window_width = min(1.7, (width - 2.4) / window_count * 0.55)
    window_height = min(1.55, floor_height * 0.52)
    window_bottom_offset = max(0.85, floor_height * 0.24)
    facade_y = -depth / 2
    door_width = min(1.7, width * 0.15)
    door_height = min(2.5, floor_height * 0.68)

    for floor in range(floors):
        base = 0.57 + floor * floor_height
        top = base + floor_height - 0.18
        window_bottom = base + window_bottom_offset
        window_top = min(window_bottom + window_height, top - 0.38)
        window_height_actual = window_top - window_bottom
        window_centers = [
            -width / 2 + (index + 1) * width / (window_count + 1)
            for index in range(window_count)
        ]
        if floor == 0:
            window_centers = [
                center for center in window_centers
                if abs(center) > door_width / 2 + window_width / 2 + 0.3
            ]
        add_box(f"Rear wall {floor + 1}", (0, depth / 2 - wall_thickness / 2, (base + top) / 2),
                (width, wall_thickness, top - base), wall)
        add_box(f"Left side wall {floor + 1}", (-width / 2 + wall_thickness / 2, 0, (base + top) / 2),
                (wall_thickness, depth, top - base), wall)
        add_box(f"Right side wall {floor + 1}", (width / 2 - wall_thickness / 2, 0, (base + top) / 2),
                (wall_thickness, depth, top - base), wall)
        facade_y_center = facade_y + wall_thickness / 2
        add_box(f"Facade sill band {floor + 1}", (0, facade_y_center, base + 0.08),
                (width, wall_thickness, 0.16), trim)
        add_box(f"Facade lintel band {floor + 1}", (0, facade_y_center, top - 0.08),
                (width, wall_thickness, 0.16), trim)
        windows = []
        for index, center in enumerate(window_centers):
            left = center - window_width / 2
            right = center + window_width / 2
            windows.append((left, right, center, index))
        openings = [(left, right, center, index) for left, right, center, index in windows]
        if floor == 0:
            openings.append((-door_width / 2, door_width / 2, 0, -1))
        openings.sort(key=lambda opening: opening[0])
        left_edge = -width / 2
        for left, right, center, index in openings:
            if left > left_edge:
                add_box(f"Facade pier {floor + 1}-{index}", ((left_edge + left) / 2, facade_y_center,
                        (base + top) / 2), (left - left_edge, wall_thickness, top - base), wall)
            if index < 0:
                if top > base + door_height:
                    add_box("Entrance header", (center, facade_y_center, (base + door_height + top) / 2),
                            (right - left, wall_thickness, top - base - door_height), wall)
                left_edge = right
                continue
            window_bottom = base + window_bottom_offset
            window_top = min(window_bottom + window_height, top - 0.38)
            window_height_actual = window_top - window_bottom
            if window_height_actual > 0.5:
                add_box(f"Window sill panel {floor + 1}-{index + 1}",
                        (center, facade_y_center, (base + window_bottom) / 2),
                        (window_width, wall_thickness, window_bottom - base), wall)
                add_box(f"Window header panel {floor + 1}-{index + 1}",
                        (center, facade_y_center, (window_top + top) / 2),
                        (window_width, wall_thickness, top - window_top), wall)
                add_box(f"Window glass {floor + 1}-{index + 1}",
                        (center, facade_y - 0.035, (window_bottom + window_top) / 2),
                        (window_width, 0.08, window_height_actual), glass)
                for x in (left - 0.05, right + 0.05):
                    add_box(f"Window jamb {floor + 1}-{index + 1}",
                            (x, facade_y - 0.1, (window_bottom + window_top) / 2),
                            (0.1, 0.18, window_height_actual + 0.16), trim)
                for z in (window_bottom - 0.05, window_top + 0.05):
                    add_box(f"Window frame {floor + 1}-{index + 1}",
                            (center, facade_y - 0.1, z), (window_width + 0.2, 0.18, 0.1), trim)
                add_box(f"Window mullion {floor + 1}-{index + 1}",
                        (center, facade_y - 0.15, (window_bottom + window_top) / 2),
                        (0.055, 0.12, window_height_actual), metal)
            left_edge = right
        if left_edge < width / 2:
            add_box(f"Facade end pier {floor + 1}", ((left_edge + width / 2) / 2, facade_y_center,
                    (base + top) / 2), (width / 2 - left_edge, wall_thickness, top - base), wall)
        add_box(f"Floor string course {floor + 1}", (0, facade_y - 0.14, top - 0.22),
                (width + 0.3, 0.24, 0.12), trim)
        if floor > 0 and "balconies" in features and floor % 2 == 1:
            balcony_y = facade_y - 0.75
            balcony_z = base + 0.55
            add_box(f"Balcony slab {floor + 1}", (0, balcony_y, balcony_z),
                    (min(width * 0.5, 5), 1.4, 0.18), concrete)
            rail_width = min(width * 0.5, 5)
            add_beam("Balcony top rail", Vector((-rail_width / 2, balcony_y - 0.55, balcony_z + 1.0)),
                     Vector((rail_width / 2, balcony_y - 0.55, balcony_z + 1.0)), 0.045, metal)
            for index in range(5):
                x = -rail_width / 2 + index * rail_width / 4
                add_beam("Balcony baluster", Vector((x, balcony_y - 0.55, balcony_z + 0.12)),
                         Vector((x, balcony_y - 0.55, balcony_z + 1.0)), 0.025, metal)
        add_side_windows(floor, base, window_height, window_bottom_offset, depth, width, materials)

    ground_z = 0.58 + door_height / 2
    add_box("Entrance door", (0, facade_y - 0.14, ground_z),
            (door_width, 0.18, door_height), materials["wood"])
    add_box("Entrance surround", (0, facade_y - 0.26, ground_z + door_height / 2),
            (door_width + 0.34, 0.12, door_height + 0.25), trim)
    if "entrance_steps" in features or profile in {"villa", "restaurant", "cafe"}:
        for step in range(3):
            add_box(f"Entrance step {step + 1}",
                    (0, facade_y - 0.48 - step * 0.35, 0.28 + step * 0.14),
                    (door_width + 0.9 + step * 0.25, 0.5, 0.28), concrete)

    roof_z = 0.58 + height
    add_roof("Roof assembly", width, depth, roof_z, roof_style, roof)
    if "roof_tiles" in features and roof_style in {"gable", "shed"}:
        if roof_style == "shed":
            rise = min(depth, 5) * 0.22
            roof_angle = math.atan2(rise, depth)
            for row in range(5):
                y = -depth / 2 + (row + 0.5) * depth / 5
                z = roof_z + rise * (row + 0.5) / 5
                tile_course = add_box(
                    f"Roof tile course {row + 1}",
                    (0, y, z + 0.06),
                    (width + 0.12, depth / 5, 0.08),
                    materials["accent"],
                )
                tile_course.rotation_euler[0] = -roof_angle
        else:
            peak_height = min(depth, 5) * 0.42
            roof_angle = math.atan2(peak_height, depth / 2)
            for side in (-1, 1):
                for row in range(5):
                    distance = (row + 0.5) * depth / 10
                    y = side * distance
                    z = roof_z + peak_height * (1 - 2 * distance / depth)
                    tile_course = add_box(
                        f"Roof tile course {side}-{row + 1}",
                        (0, y, z + 0.06),
                        (width + 0.12, 0.14, 0.08),
                        materials["accent"],
                    )
                    tile_course.rotation_euler[0] = -side * roof_angle
    if "gutters" in features:
        for side in (-1, 1):
            gutter_y = side * (depth / 2 + 0.18)
            add_box(f"Roof gutter {side}", (0, gutter_y, roof_z - 0.06),
                    (width + 0.5, 0.18, 0.18), metal)
            for x in (-width / 2 + 0.25, width / 2 - 0.25):
                add_box("Downspout", (x, gutter_y, height / 2),
                        (0.12, 0.12, height), metal)
    if roof_style == "flat":
        add_box("Roof parapet front", (0, facade_y - 0.36, roof_z + 0.32), (width + 0.8, 0.2, 0.55), trim)
        add_box("Roof parapet rear", (0, depth / 2 + 0.36, roof_z + 0.32), (width + 0.8, 0.2, 0.55), trim)
        if "air_conditioning" in features:
            for index in range(max(1, min(3, floors // 2))):
                add_box(f"Roof HVAC unit {index + 1}", (-width * 0.25 + index * 2.2, 0, roof_z + 0.8),
                        (1.3, 1.0, 0.7), metal)
        if "solar_panels" in features:
            for index in range(3):
                panel = add_box(f"Solar panel {index + 1}", (-width * 0.25 + index * 2, 0, roof_z + 0.55),
                                (1.6, min(3.2, depth * 0.4), 0.08), materials["glass"])
                panel.rotation_euler[0] = math.radians(8)
    elif "chimney" in features or spec["style"] in {"european", "traditional", "rustic"}:
        add_box("Chimney", (width * 0.28, depth * 0.12, roof_z + 1.2), (0.75, 0.85, 2.4), trim)

    if "awnings" in features or profile in {"restaurant", "cafe", "gas_station"}:
        awning_color = materials["accent"]
        add_box("Entrance awning", (0, facade_y - 0.62, 3.0),
                (min(width * 0.58, 8), 1.1, 0.18), awning_color)
        for x in (-min(width * 0.28, 3.8), min(width * 0.28, 3.8)):
            add_box("Awning support", (x, facade_y - 0.2, 2.15), (0.08, 0.08, 1.6), metal)
    for x in (-door_width / 2 - 0.35, door_width / 2 + 0.35):
        add_box("Entrance light", (x, facade_y - 0.2, 2.8), (0.18, 0.1, 0.3), materials["accent"])
    if "signage" in features or profile in {
        "shopping_center", "restaurant", "cafe", "supermarket", "hotel", "gas_station", "office"
    }:
        sign_width = min(width * 0.5, 7)
        add_box("Facade sign panel", (0, facade_y - 0.34, min(height, 4.2)),
                (sign_width, 0.18, 0.7), materials["accent"])
    if "loading_dock" in features or profile in {"factory", "warehouse", "industrial_storage"}:
        for index in range(2):
            x = -width * 0.22 + index * width * 0.44
            add_box(f"Loading bay door {index + 1}", (x, depth / 2 + 0.07, 1.8),
                    (min(3.2, width * 0.2), 0.16, 3.2), metal)
            add_box(f"Loading dock {index + 1}", (x, depth / 2 + 0.75, 0.8),
                    (min(4, width * 0.25), 1.2, 0.5), concrete)
    if "garage_doors" in features or profile in {"suburban_house", "workshop", "parking_structure"}:
        for index in range(2 if profile == "parking_structure" else 1):
            x = (index - 0.5) * width * 0.35
            add_box(f"Garage door {index + 1}", (x, facade_y - 0.12, 1.8),
                    (min(3.2, width * 0.22), 0.18, 2.8), metal)
    if "parking_bays" in features or profile == "parking_structure":
        for floor in range(1, floors):
            z = 0.58 + floor * floor_height
            add_box(f"Parking deck {floor}", (0, 0, z), (width, depth, 0.16), concrete)
            add_box(f"Parking guard rail {floor}", (0, -depth / 2 + 0.2, z + 0.45),
                    (width, 0.18, 0.18), metal)
    if "canopy" in features or profile == "gas_station":
        canopy_z = 4.6
        canopy_width = min(width * 0.75, 12)
        add_box("Fuel canopy", (0, -depth * 0.4, canopy_z),
                (canopy_width, min(depth * 0.6, 6), 0.3), materials["accent"])
        for x in (-canopy_width * 0.4, canopy_width * 0.4):
            for y in (-depth * 0.58, -depth * 0.22):
                add_box("Canopy column", (x, y, canopy_z / 2), (0.22, 0.22, canopy_z), metal)


def add_side_windows(floor: int, base: float, height: float, offset: float,
                     depth: float, width: float, materials: dict[str, object]) -> None:
    for side in (-1, 1):
        for index in range(2):
            y = -depth * 0.2 + index * depth * 0.4
            x = side * (width / 2 + 0.035)
            add_box(f"Side window glass {floor + 1}-{side}-{index}",
                    (x, y, base + offset + height * 0.45),
                    (0.08, 1.15, min(1.4, height * 0.8)), materials["glass"])
            for y_edge in (y - 0.64, y + 0.64):
                add_box("Side window frame", (side * (width / 2 + 0.1), y_edge,
                        base + offset + height * 0.45), (0.12, 0.08, min(1.55, height * 0.85)),
                        materials["trim"])


def build_prop(spec: dict) -> None:
    width = float(spec.get("width") or 3)
    height = float(spec.get("height") or 4)
    depth = float(spec.get("depth") or 3)
    materials = palette(spec.get("style", "modern"), "commercial")
    profile = spec["profile"]
    if profile == "street_lamp":
        add_cylinder("Lamp post", (0, 0, height / 2), 0.10, height, materials["metal"])
        add_beam("Lamp arm", Vector((0, 0, height - 0.2)), Vector((0, -0.9, height - 0.2)),
                 0.06, materials["metal"])
        add_box("Lamp housing", (0, -0.9, height - 0.35), (0.55, 0.5, 0.2), materials["accent"])
        add_box("Lamp base", (0, 0, 0.18), (0.55, 0.55, 0.36), materials["concrete"])
    elif profile == "bench":
        for x in (-width * 0.38, width * 0.38):
            add_box("Bench leg", (x, 0, 0.45), (0.14, depth * 0.7, 0.9), materials["metal"])
        add_box("Bench seat", (0, 0, 0.92), (width, depth * 0.8, 0.16), materials["wood"])
        add_box("Bench back", (0, depth * 0.35, 1.55), (width, 0.14, 1.1), materials["wood"])
    elif profile == "sign":
        add_box("Sign post", (0, 0, height / 2), (0.14, 0.14, height), materials["metal"])
        add_box("Sign panel", (0, -0.08, height * 0.7), (width, 0.2, min(1.2, height * 0.4)),
                materials["accent"])
    elif profile == "crate":
        add_box("Crate body", (0, 0, height / 2), (width, depth, height), materials["wood"])
        for x in (-width / 2 + 0.08, width / 2 - 0.08):
            add_box("Crate corner brace", (x, -depth / 2 - 0.03, height / 2),
                    (0.12, 0.08, height), materials["trim"])
    elif profile == "tree":
        trunk = max(0.3, min(width, depth) * 0.15)
        add_cylinder("Tree trunk", (0, 0, height * 0.35), trunk / 2, height * 0.7, materials["wood"])
        for index, offset in enumerate((-0.18, 0.0, 0.18)):
            bpy.ops.mesh.primitive_ico_sphere_add(
                subdivisions=2,
                radius=min(width, depth) * (0.42 + random.random() * 0.12),
                location=(offset * width, 0, height * (0.62 + index * 0.12)),
            )
            foliage = bpy.context.object
            foliage.name = f"Foliage cluster {index + 1}"
            foliage.scale = (1, 0.85, 1.15)
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
            foliage.data.materials.append(make_material(
                f"Foliage {index + 1}",
                random.choice([(0.13, 0.31, 0.15), (0.20, 0.38, 0.13), (0.25, 0.34, 0.12)]),
                0.9,
            ))


def unwrap_meshes(objects: list) -> None:
    for obj in objects:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=0.02)
        bpy.ops.object.mode_set(mode="OBJECT")
        if not obj.data.uv_layers:
            raise RuntimeError(f"UV unwrapping failed for {obj.name}.")


def merge_material_batches(objects: list) -> list:
    batches: dict[str, list] = {}
    for obj in objects:
        material_name = obj.data.materials[0].name if obj.data.materials else "Unassigned"
        batches.setdefault(material_name, []).append(obj)
    merged = []
    for material_name, batch in batches.items():
        bpy.ops.object.select_all(action="DESELECT")
        for obj in batch:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = batch[0]
        bpy.ops.object.join()
        batch[0].name = f"Asset_{material_name}"
        merged.append(batch[0])
    return merged


def inspect_asset(objects: list, spec: dict) -> dict:
    bounds = [
        obj.matrix_world @ Vector(corner)
        for obj in objects
        for corner in obj.bound_box
    ]
    minimum = [min(point[axis] for point in bounds) for axis in range(3)]
    maximum = [max(point[axis] for point in bounds) for axis in range(3)]
    dimensions = [round(maximum[axis] - minimum[axis], 3) for axis in range(3)]
    vertex_count = sum(len(obj.data.vertices) for obj in objects)
    face_count = sum(len(obj.data.polygons) for obj in objects)
    material_names = sorted({
        material.name
        for obj in objects
        for material in obj.data.materials
        if material is not None
    })
    issues = []
    if any(value <= 0 for value in dimensions):
        issues.append("Generated asset has zero dimensions.")
    if vertex_count == 0 or face_count == 0:
        issues.append("Generated asset contains no renderable geometry.")
    if vertex_count > 100_000 or face_count > 100_000:
        issues.append("Generated asset exceeds the geometry budget.")
    if any(not obj.data.uv_layers for obj in objects):
        issues.append("One or more meshes have no UV map.")
    if any(not obj.data.materials for obj in objects):
        issues.append("One or more meshes have no material.")
    return {
        "valid": not issues,
        "issues": issues,
        "profile": spec["profile"],
        "style": spec.get("style", "modern"),
        "floors": int(spec.get("floors") or PROFILES.get(spec["profile"], {}).get("floors", 1)),
        "dimensions": dict(zip(("width", "depth", "height"), dimensions)),
        "mesh_count": len(objects),
        "vertex_count": vertex_count,
        "face_count": face_count,
        "uv_mapped_mesh_count": sum(bool(obj.data.uv_layers) for obj in objects),
        "materials": material_names,
        "textures": [],
        "texture_note": "No external texture files were referenced; materials use embedded PBR values.",
        "pivot": "Centered at the footprint origin with the asset base at Z=0.",
    }


def render_preview(objects: list, preview_path: str) -> None:
    scene = bpy.context.scene
    available_engines = {
        item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items
    }
    if "BLENDER_EEVEE_NEXT" in available_engines:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    elif "BLENDER_EEVEE" in available_engines:
        scene.render.engine = "BLENDER_EEVEE"
    else:
        raise RuntimeError("This Blender installation has no supported real-time render engine.")

    corners = [
        obj.matrix_world @ Vector(corner)
        for obj in objects
        for corner in obj.bound_box
    ]
    minimum = Vector(tuple(min(point[axis] for point in corners) for axis in range(3)))
    maximum = Vector(tuple(max(point[axis] for point in corners) for axis in range(3)))
    center = (minimum + maximum) / 2
    largest_dimension = max((maximum - minimum).x, (maximum - minimum).y, (maximum - minimum).z)

    camera_data = bpy.data.cameras.new("BloxBot preview camera")
    camera = bpy.data.objects.new("BloxBot preview camera", camera_data)
    bpy.context.collection.objects.link(camera)
    camera.location = center + Vector((1.7, -2.6, 1.8)) * largest_dimension
    camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera_data.lens = 52
    scene.camera = camera

    for name, offset, energy, size in (
        ("Key", Vector((1, -2, 2.5)), 1800, 9),
        ("Fill", Vector((-2, -1, 1.3)), 900, 8),
        ("Rim", Vector((0.4, 2, 2)), 1500, 7),
    ):
        light_data = bpy.data.lights.new(name, type="AREA")
        light_data.energy = energy
        light_data.shape = "DISK"
        light_data.size = size
        light = bpy.data.objects.new(name, light_data)
        bpy.context.collection.objects.link(light)
        light.location = center + offset * largest_dimension
        light.rotation_euler = (center - light.location).to_track_quat("-Z", "Y").to_euler()

    if scene.world is None:
        scene.world = bpy.data.worlds.new("BloxBot preview world")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.12, 0.14, 0.17, 1)
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.compression = 60
    scene.render.filepath = preview_path
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "Medium High Contrast"
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
