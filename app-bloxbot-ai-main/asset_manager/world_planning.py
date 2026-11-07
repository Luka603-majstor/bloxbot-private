from __future__ import annotations

import hashlib
import random
import re
from collections import deque
from typing import Any


WORLD_THEMES = {
    "european_residential": {
        "districts": ["residential", "neighborhood_commercial", "park", "civic"],
        "buildings": ["row_house", "walkup_apartment", "corner_shop", "school", "townhouse"],
        "elevation": 2,
    },
    "european_downtown": {
        "districts": ["downtown", "mixed_use", "civic", "park"],
        "buildings": ["midrise_office", "mixed_use_block", "hotel", "civic_hall", "urban_plaza"],
        "elevation": 1,
    },
    "industrial": {
        "districts": ["industrial", "logistics", "commercial_buffer", "green_buffer"],
        "buildings": ["warehouse", "workshop", "distribution_center", "utility_yard"],
        "elevation": 1,
    },
    "village": {
        "districts": ["village_core", "residential", "market_garden", "green"],
        "buildings": ["detached_house", "village_shop", "farmhouse", "community_hall"],
        "elevation": 3,
    },
    "countryside": {
        "districts": ["countryside", "farm", "forest_edge", "hamlet"],
        "buildings": ["farmhouse", "barn", "rural_cottage", "field_shelter"],
        "elevation": 6,
    },
}

ROAD_WIDTHS = {"arterial": 18, "collector": 12, "local": 8}


def area_key(name: str) -> str:
    key = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    if not key or len(key) > 64:
        raise ValueError("Area name must produce a key containing 1–64 lowercase letters, digits, or hyphens.")
    return key


def _stable_seed(key: str, seed: int) -> int:
    digest = hashlib.sha256(f"{key}:{seed}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big")


def create_world_blueprint(
    name: str,
    theme: str,
    grid: int,
    spacing: float,
    seed: int,
) -> dict[str, Any]:
    if theme not in WORLD_THEMES:
        raise ValueError(f"Unsupported world theme: {theme}")
    if isinstance(grid, bool) or not isinstance(grid, int) or not 2 <= grid <= 12:
        raise ValueError("grid must be an integer between 2 and 12.")
    if isinstance(spacing, bool) or not isinstance(spacing, (int, float)) or not 48 <= spacing <= 256:
        raise ValueError("spacing must be between 48 and 256 studs to preserve road and building clearances.")
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**31 - 1:
        raise ValueError("seed must be an integer between 0 and 2147483647.")

    key = area_key(name)
    randomizer = random.Random(_stable_seed(key, seed))
    theme_spec = WORLD_THEMES[theme]
    intersections: list[dict[str, Any]] = []
    roads: list[dict[str, Any]] = []
    parcels: list[dict[str, Any]] = []
    center = grid / 2
    coordinate_origin = -(grid * spacing) / 2

    def intersection_id(x: int, y: int) -> str:
        return f"{key}:intersection:{x}:{y}"

    for y in range(grid + 1):
        for x in range(grid + 1):
            elevation_seed = (x * 31 + y * 17 + seed) % 7 - 3
            elevation = round(elevation_seed * theme_spec["elevation"] / 3, 2)
            intersections.append(
                {
                    "id": intersection_id(x, y),
                    "grid": [x, y],
                    "position": [
                        round(coordinate_origin + x * spacing, 2),
                        elevation,
                        round(coordinate_origin + y * spacing, 2),
                    ],
                    "features": ["crosswalks", "curb_ramps", "storm_drainage"],
                }
            )

    for y in range(grid + 1):
        for x in range(grid):
            arterial = abs((x + 0.5) - center) < 0.51
            road_class = "arterial" if arterial else ("collector" if x % 2 == 0 else "local")
            roads.append(
                {
                    "id": f"{key}:road:h:{x}:{y}",
                    "from": intersection_id(x, y),
                    "to": intersection_id(x + 1, y),
                    "axis": "east_west",
                    "class": road_class,
                    "width_studs": ROAD_WIDTHS[road_class],
                    "features": ["sidewalks", "curbs", "lane_markings", "storm_drainage"],
                }
            )
    for x in range(grid + 1):
        for y in range(grid):
            arterial = abs((y + 0.5) - center) < 0.51
            road_class = "arterial" if arterial else ("collector" if y % 2 == 0 else "local")
            roads.append(
                {
                    "id": f"{key}:road:v:{x}:{y}",
                    "from": intersection_id(x, y),
                    "to": intersection_id(x, y + 1),
                    "axis": "north_south",
                    "class": road_class,
                    "width_studs": ROAD_WIDTHS[road_class],
                    "features": ["sidewalks", "curbs", "lane_markings", "storm_drainage"],
                }
            )

    for y in range(grid):
        for x in range(grid):
            distance_from_center = abs((x + 0.5) - center) + abs((y + 0.5) - center)
            district = (
                "landmark_core"
                if distance_from_center < 1
                else randomizer.choice(theme_spec["districts"])
            )
            archetype = randomizer.choice(theme_spec["buildings"])
            if theme == "industrial":
                height_range = [8, 24]
            elif theme == "countryside":
                height_range = [5, 14]
            elif theme == "european_downtown":
                height_range = [18, 72] if district in {"downtown", "mixed_use"} else [8, 28]
            else:
                height_range = [8, 32]
            parcels.append(
                {
                    "id": f"{key}:parcel:{x}:{y}",
                    "grid": [x, y],
                    "center": [
                        round(coordinate_origin + (x + 0.5) * spacing, 2),
                        round(coordinate_origin + (y + 0.5) * spacing, 2),
                    ],
                    "district": district,
                    "building_archetype": archetype,
                    "height_range_studs": height_range,
                    "frontage_road_ids": [
                        f"{key}:road:h:{x}:{y}",
                        f"{key}:road:h:{x}:{y + 1}",
                        f"{key}:road:v:{x}:{y}",
                        f"{key}:road:v:{x + 1}:{y}",
                    ],
                    "design_notes": [
                        "Vary facade bays, roofline, setbacks, materials, and window rhythm.",
                        "Reserve a service and pedestrian access path from the frontage.",
                    ],
                }
            )

    center_parcel = parcels[(grid // 2) * grid + (grid // 2)]
    landmarks = [
        {
            "id": f"{key}:landmark:anchor",
            "parcel_id": center_parcel["id"],
            "type": "district_anchor",
            "role": "Provide a recognizable navigation landmark and public gathering space.",
        }
    ]
    blueprint = {
        "schema_version": 1,
        "area_key": key,
        "name": name,
        "theme": theme,
        "seed": seed,
        "status": "planned",
        "units": "studs",
        "layout": {
            "grid": grid,
            "block_spacing": spacing,
            "bounds": [round(grid * spacing, 2), round(grid * spacing, 2)],
            "terrain": "gently_rolling" if theme == "countryside" else "mostly_level",
        },
        "design_standards": {
            "style": "European street scale with locally varied architecture",
            "road_widths": ROAD_WIDTHS,
            "sidewalk_width_studs": 4,
            "crossings": "marked crossings and curb ramps at every junction",
            "building_variation": "seeded archetypes with varied facade, roof, setback, and material specifications",
            "accessibility": "continuous pedestrian routes with curb ramps and protected crossings",
        },
        "performance_targets": {
            "streaming": "partition future implementation into grid-aligned streaming cells",
            "lod": "hero near the player, gameplay mid-distance, simplified distant silhouettes",
            "collision": "simple collision proxies separate from render geometry",
            "status": "targets_only_not_measured",
        },
        "intersections": intersections,
        "roads": roads,
        "parcels": parcels,
        "landmarks": landmarks,
        "object_registry": {
            "intersection_ids": [item["id"] for item in intersections],
            "road_ids": [item["id"] for item in roads],
            "parcel_ids": [item["id"] for item in parcels],
            "landmark_ids": [item["id"] for item in landmarks],
        },
        "validation": validate_world_blueprint(
            intersections, roads, parcels, grid, key
        ),
    }
    if not blueprint["validation"]["valid"]:
        raise RuntimeError("Generated world blueprint failed its structural validation.")
    return blueprint


def validate_world_blueprint(
    intersections: list[dict[str, Any]],
    roads: list[dict[str, Any]],
    parcels: list[dict[str, Any]],
    grid: int,
    key: str,
) -> dict[str, Any]:
    intersection_ids = {item["id"] for item in intersections}
    road_ids = {item["id"] for item in roads}
    issues: list[str] = []
    if len(intersection_ids) != (grid + 1) ** 2:
        issues.append("Intersection count does not match the requested grid.")
    if len(road_ids) != 2 * grid * (grid + 1):
        issues.append("Road count does not match the connected grid layout.")
    if len(parcels) != grid**2:
        issues.append("Parcel count does not match the requested grid.")
    if len(intersection_ids) != len(intersections) or len(road_ids) != len(roads):
        issues.append("World object identifiers are not unique.")

    adjacency: dict[str, set[str]] = {item_id: set() for item_id in intersection_ids}
    for road in roads:
        source, destination = road["from"], road["to"]
        if source not in intersection_ids or destination not in intersection_ids:
            issues.append(f"Road {road['id']} refers to a missing intersection.")
            continue
        adjacency[source].add(destination)
        adjacency[destination].add(source)
        if not road["id"].startswith(f"{key}:road:"):
            issues.append(f"Road {road['id']} has an invalid area prefix.")
        if road["class"] not in ROAD_WIDTHS or road["width_studs"] != ROAD_WIDTHS[road["class"]]:
            issues.append(f"Road {road['id']} has an invalid road class or width.")

    if adjacency:
        visited: set[str] = set()
        queue = deque([next(iter(adjacency))])
        while queue:
            item_id = queue.popleft()
            if item_id in visited:
                continue
            visited.add(item_id)
            queue.extend(adjacency[item_id] - visited)
        if len(visited) != len(adjacency):
            issues.append("Street network is not fully connected.")
    for parcel in parcels:
        if any(road_id not in road_ids for road_id in parcel["frontage_road_ids"]):
            issues.append(f"Parcel {parcel['id']} refers to a missing frontage road.")
            break
    return {
        "valid": not issues,
        "issues": issues,
        "connected_road_network": not any("connected" in issue for issue in issues),
        "counts": {
            "intersections": len(intersections),
            "roads": len(roads),
            "parcels": len(parcels),
        },
    }
