from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}[A-Za-z0-9]$|^[A-Za-z0-9]$")
TASK_KINDS = {
    "mesh.cube",
    "mesh.city",
    "texture.pbr",
    "audio.tone",
    "audio.normalize",
    "asset.validate",
    "qa.static",
    "performance.report",
    "text.generate",
    "blender.mesh",
    "blender.asset",
    "comfy.generate",
    "triposr.image_to_3d",
    "material_maker.export",
    "audio.stable",
    "audio.audacity",
    "luau.module",
    "orchestration.city",
    "world.plan",
}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TaskCreate(StrictModel):
    kind: str = Field(max_length=32)
    name: str = Field(min_length=1, max_length=64)
    parameters: dict[str, Any] = Field(default_factory=dict)
    priority: int = Field(default=0, ge=-10, le=10)
    depends_on: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("kind")
    @classmethod
    def supported_kind(cls, value: str) -> str:
        if value not in TASK_KINDS:
            raise ValueError(f"Unsupported task kind: {value}")
        return value

    @field_validator("name")
    @classmethod
    def safe_asset_name(cls, value: str) -> str:
        if not SAFE_NAME.fullmatch(value) or value in {".", ".."}:
            raise ValueError("Name must contain only letters, numbers, spaces, dots, underscores, and hyphens.")
        return value.strip()

    @model_validator(mode="after")
    def validate_parameters(self) -> "TaskCreate":
        validate_task_parameters(self.kind, self.parameters)
        if len(set(self.depends_on)) != len(self.depends_on):
            raise ValueError("depends_on cannot contain duplicate task IDs.")
        for task_id in self.depends_on:
            safe_id(task_id)
        return self


class AgentTaskCreate(StrictModel):
    name: str = Field(min_length=1, max_length=64)
    input: dict[str, Any] = Field(default_factory=dict)
    depends_on: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("name")
    @classmethod
    def safe_asset_name(cls, value: str) -> str:
        if not SAFE_NAME.fullmatch(value) or value in {".", ".."}:
            raise ValueError("Invalid asset name.")
        return value.strip()

    @model_validator(mode="after")
    def validate_dependencies(self) -> "AgentTaskCreate":
        if len(set(self.depends_on)) != len(self.depends_on):
            raise ValueError("depends_on cannot contain duplicate task IDs.")
        for task_id in self.depends_on:
            safe_id(task_id)
        return self


class TaskRecord(StrictModel):
    id: str
    kind: str
    name: str
    status: Literal["queued", "running", "interrupted", "completed", "failed", "cancelled"]
    progress: float
    message: str
    route: str | None = None
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: str
    updated_at: str


def validate_task_parameters(kind: str, params: dict[str, Any]) -> None:
    allowed: dict[str, set[str]] = {
        "mesh.cube": {"size"},
        "mesh.city": {"grid", "spacing"},
        "texture.pbr": {"resolution", "seed"},
        "audio.tone": {"frequency", "duration", "volume"},
        "audio.normalize": {"asset_id", "peak"},
        "asset.validate": {"asset_id"},
        "qa.static": {"asset_ids"},
        "performance.report": set(),
        "text.generate": {"prompt"},
        "blender.mesh": {"shape", "size", "format"},
        "blender.asset": {
            "profile",
            "style",
            "width",
            "height",
            "depth",
            "floors",
            "format",
            "seed",
            "features",
        },
        "comfy.generate": {"workflow"},
        "triposr.image_to_3d": {"asset_id"},
        "material_maker.export": {"asset_id"},
        "audio.stable": {"prompt", "duration"},
        "audio.audacity": {"asset_id", "start", "end", "peak"},
        "luau.module": {"template"},
        "orchestration.city": {"grid", "spacing", "resolution"},
        "world.plan": {"theme", "grid", "spacing", "seed"},
    }
    if kind not in allowed:
        raise ValueError(f"Unsupported task kind: {kind}")
    unknown = set(params) - allowed[kind]
    if unknown:
        raise ValueError(f"Unsupported parameters for {kind}: {', '.join(sorted(unknown))}")

    def number(key: str, default: float, minimum: float, maximum: float) -> None:
        value = params.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not minimum <= value <= maximum:
            raise ValueError(f"{key} must be between {minimum} and {maximum}.")

    if kind == "mesh.cube" or kind == "blender.mesh":
        number("size", 2, 0.1, 1024)
    if kind == "mesh.city" or kind == "orchestration.city":
        number("grid", 3, 1, 8)
        number("spacing", 16, 8, 128)
    if kind in {"texture.pbr", "orchestration.city"}:
        number("resolution", 128, 32, 512)
        resolution = params.get("resolution", 128)
        if int(resolution) != resolution or int(resolution) & (int(resolution) - 1):
            raise ValueError("resolution must be a power of two.")
    if kind == "texture.pbr":
        number("seed", 7, 0, 2**31 - 1)
    if kind == "audio.tone":
        number("frequency", 440, 20, 20000)
        number("duration", 1, 0.05, 10)
        number("volume", 0.15, 0, 0.5)
    if kind == "audio.normalize":
        safe_id(params.get("asset_id"))
        number("peak", 0.9, 0.1, 1)
    if kind == "asset.validate":
        safe_id(params.get("asset_id"))
    if kind == "qa.static":
        ids = params.get("asset_ids", [])
        if not isinstance(ids, list) or len(ids) > 100:
            raise ValueError("asset_ids must be an array containing at most 100 IDs.")
        for asset_id in ids:
            safe_id(asset_id)
    if kind == "text.generate":
        prompt = params.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 4000:
            raise ValueError("prompt must contain between 1 and 4000 characters.")
    if kind == "blender.mesh":
        if params.get("shape", "cube") not in {"cube", "sphere", "cylinder", "electric_bike", "scooter"}:
            raise ValueError("shape must be cube, sphere, cylinder, electric_bike, or scooter.")
        if params.get("format", "glb") not in {"glb", "fbx", "both"}:
            raise ValueError("format must be glb, fbx, or both.")
    if kind == "blender.asset":
        profiles = {
            "modern_house",
            "european_house",
            "apartment_block",
            "villa",
            "suburban_house",
            "shopping_center",
            "restaurant",
            "cafe",
            "supermarket",
            "hotel",
            "gas_station",
            "office",
            "factory",
            "warehouse",
            "workshop",
            "parking_structure",
            "industrial_storage",
            "street_lamp",
            "bench",
            "sign",
            "crate",
            "tree",
        }
        styles = {"modern", "european", "traditional", "industrial", "urban", "rustic"}
        features_allowed = {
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
        profile = params.get("profile", "modern_house")
        if not isinstance(profile, str) or profile not in profiles:
            raise ValueError("Unsupported Blender asset profile.")
        style = params.get("style", "modern")
        if not isinstance(style, str) or style not in styles:
            raise ValueError("Unsupported Blender asset style.")
        export_format = params.get("format", "glb")
        if not isinstance(export_format, str) or export_format not in {"glb", "fbx", "both"}:
            raise ValueError("format must be glb, fbx, or both.")
        for key, default, minimum, maximum in (
            ("width", 18, 4, 64),
            ("height", 12, 4, 80),
            ("depth", 14, 4, 64),
        ):
            number(key, default, minimum, maximum)
        default_floors = {
            "apartment_block": 5,
            "hotel": 6,
            "office": 6,
            "parking_structure": 4,
        }.get(profile, 3)
        floors = params.get("floors", default_floors)
        if isinstance(floors, bool) or not isinstance(floors, int) or not 1 <= floors <= 12:
            raise ValueError("floors must be an integer between 1 and 12.")
        if "height" in params and params["height"] < floors * 2.5:
            raise ValueError("height must allow at least 2.5 units per floor.")
        seed = params.get("seed", 7)
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**31 - 1:
            raise ValueError("seed must be an integer between 0 and 2147483647.")
        features = params.get("features", [])
        if (
            not isinstance(features, list)
            or len(features) > len(features_allowed)
            or any(not isinstance(feature, str) or feature not in features_allowed for feature in features)
            or len(set(features)) != len(features)
        ):
            raise ValueError("features must be a unique array of supported Blender asset details.")
    if kind == "comfy.generate":
        workflow = params.get("workflow")
        if not isinstance(workflow, dict) or len(workflow) > 200:
            raise ValueError("workflow must be a ComfyUI API graph with at most 200 nodes.")
    if kind in {"triposr.image_to_3d", "material_maker.export", "audio.audacity"}:
        safe_id(params.get("asset_id"))
    if kind == "audio.stable":
        prompt = params.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 1000:
            raise ValueError("prompt must contain between 1 and 1000 characters.")
        number("duration", 4, 1, 10)
    if kind == "audio.audacity":
        number("start", 0, 0, 59)
        number("end", 10, 0.05, 60)
        number("peak", 0.9, 0.1, 1)
        if params.get("start", 0) >= params.get("end", 10):
            raise ValueError("start must be less than end.")
    if kind == "luau.module":
        if params.get("template", "empty") not in {
            "empty",
            "npc",
            "gameplay",
            "animation",
            "vfx",
            "audio",
            "ui",
        }:
            raise ValueError("Unknown Luau module template.")
    if kind == "orchestration.city" and params.get("grid", 3) > 4:
        raise ValueError("City orchestration is limited to a 4x4 grid.")
    if kind == "world.plan":
        if params.get("theme", "european_residential") not in {
            "european_residential",
            "european_downtown",
            "industrial",
            "village",
            "countryside",
        }:
            raise ValueError("Unknown world theme.")
        grid = params.get("grid", 5)
        if isinstance(grid, bool) or not isinstance(grid, int) or not 2 <= grid <= 12:
            raise ValueError("grid must be an integer between 2 and 12.")
        number("spacing", 48, 48, 256)
        seed = params.get("seed", 7)
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**31 - 1:
            raise ValueError("seed must be an integer between 0 and 2147483647.")


def safe_id(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{32}", value):
        raise ValueError("Invalid asset ID.")
    return value
