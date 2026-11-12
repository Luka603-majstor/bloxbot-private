from __future__ import annotations

import asyncio
import contextvars
import hashlib
import io
import json
import logging
import math
import os
import random
import random
import re
import shutil
import struct
import subprocess
import tempfile
import time
import uuid
import wave
import zlib
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx  # type: ignore[import-not-found]

from .models import TaskCreate
from .storage import AssetStore, canonical_hash
from .world_planning import area_key, create_world_blueprint

Progress = Callable[[float, str], Awaitable[None]]
MAX_IMPORT_BYTES = 20 * 1024 * 1024
ACTIVE_GENERATION_ID: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "bloxbot_active_generation_id", default=None
)
OLLAMA_BASE = "http://127.0.0.1:11434"
COMFY_BASE = "http://127.0.0.1:8188"
COMFY_NODE_ALLOWLIST = {
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "EmptyLatentImage",
    "KSampler",
    "VAEDecode",
    "SaveImage",
    "PreviewImage",
}


def png_bytes(width: int, height: int, pixel: Callable[[int, int], tuple[int, int, int]]) -> bytes:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        body = tag + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            raw.extend(pixel(x, y))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
        + chunk(b"IEND", b"")
    )


def _box_mesh(boxes: list[tuple[float, float, float, float, float, float]]) -> bytes:
    vertices: list[tuple[float, float, float]] = []
    faces: list[tuple[int, int, int, int]] = []
    for cx, cy, cz, sx, sy, sz in boxes:
        start = len(vertices) + 1
        vertices.extend(
            [
                (cx - sx / 2, cy - sy / 2, cz - sz / 2),
                (cx + sx / 2, cy - sy / 2, cz - sz / 2),
                (cx + sx / 2, cy + sy / 2, cz - sz / 2),
                (cx - sx / 2, cy + sy / 2, cz - sz / 2),
                (cx - sx / 2, cy - sy / 2, cz + sz / 2),
                (cx + sx / 2, cy - sy / 2, cz + sz / 2),
                (cx + sx / 2, cy + sy / 2, cz + sz / 2),
                (cx - sx / 2, cy + sy / 2, cz + sz / 2),
            ]
        )
        faces.extend(
            tuple(start + vertex for vertex in face)
            for face in (
                (0, 3, 2, 1),
                (4, 5, 6, 7),
                (0, 1, 5, 4),
                (1, 2, 6, 5),
                (2, 3, 7, 6),
                (3, 0, 4, 7),
            )
        )
    lines = ["# BloxBot procedural mesh; coordinates are meters/studs."]
    lines.extend(f"v {x:.5f} {z:.5f} {-y:.5f}" for x, y, z in vertices)
    lines.extend("f " + " ".join(str(index) for index in face) for face in faces)
    return ("\n".join(lines) + "\n").encode("ascii")


def _city_boxes(grid: int, spacing: float) -> list[tuple[float, float, float, float, float, float]]:
    boxes = []
    for row in range(grid):
        for column in range(grid):
            height = 8.0 + ((row * 17 + column * 23) % 7) * 4.0
            boxes.append(
                (
                    (column - (grid - 1) / 2) * spacing,
                    (row - (grid - 1) / 2) * spacing,
                    height / 2,
                    spacing * 0.62,
                    spacing * 0.62,
                    height,
                )
            )
    return boxes


def _world_blockout_boxes(
    blueprint: dict[str, Any],
) -> tuple[list[tuple[float, float, float, float, float, float]], dict[str, int]]:
    spacing = float(blueprint["layout"]["block_spacing"])
    elevations = {item["id"]: item["position"][1] for item in blueprint["intersections"]}
    intersections = {item["id"]: item for item in blueprint["intersections"]}
    boxes: list[tuple[float, float, float, float, float, float]] = []
    counts = {"road_surfaces": 0, "sidewalks": 0, "building_masses": 0, "building_roofs": 0}
    for road in blueprint["roads"]:
        start = intersections[road["from"]]["position"]
        end = intersections[road["to"]]["position"]
        center_x = (start[0] + end[0]) / 2
        center_z = (start[2] + end[2]) / 2
        elevation = (elevations[road["from"]] + elevations[road["to"]]) / 2
        width = float(road["width_studs"])
        if road["axis"] == "east_west":
            boxes.append((center_x, -center_z, elevation - 0.1, spacing, width, 0.2))
            for side in (-1, 1):
                offset_z = center_z + side * (width / 2 + 2)
                boxes.append((center_x, -offset_z, elevation, spacing, 4, 0.25))
                counts["sidewalks"] += 1
        else:
            boxes.append((center_x, -center_z, elevation - 0.1, width, spacing, 0.2))
            for side in (-1, 1):
                offset_x = center_x + side * (width / 2 + 2)
                boxes.append((offset_x, -center_z, elevation, 4, spacing, 0.25))
                counts["sidewalks"] += 1
        counts["road_surfaces"] += 1

    seed = int(blueprint["seed"])
    for parcel in blueprint["parcels"]:
        parcel_seed = int(hashlib.sha256(f"{parcel['id']}:{seed}".encode()).hexdigest()[:8], 16)
        parcel_rng = random.Random(parcel_seed)
        height_min, height_max = parcel["height_range_studs"]
        height = parcel_rng.randint(height_min, height_max)
        width = min(spacing * parcel_rng.uniform(0.30, 0.36), spacing - 34)
        depth = min(spacing * parcel_rng.uniform(0.30, 0.36), spacing - 34)
        center_x, center_z = parcel["center"]
        boxes.append((center_x, -center_z, height / 2, width, depth, height))
        counts["building_masses"] += 1
        if height >= 24:
            roof_height = min(3.0, height * 0.08)
            boxes.append(
                (
                    center_x,
                    -center_z,
                    height - roof_height / 2,
                    width * 0.88,
                    depth * 0.88,
                    roof_height,
                )
            )
            counts["building_roofs"] += 1
    return boxes, counts


def _generate_tone(frequency: float, duration: float, volume: float) -> bytes:
    sample_rate = 22050
    frames = int(sample_rate * duration)
    output = io.BytesIO()
    with wave.open(output, "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(sample_rate)
        for offset in range(0, frames, 4096):
            count = min(4096, frames - offset)
            samples = bytearray()
            for index in range(offset, offset + count):
                fade = min(1.0, index / 256, (frames - index - 1) / 512)
                sample = int(math.sin(2 * math.pi * frequency * index / sample_rate) * volume * fade * 32767)
                samples.extend(struct.pack("<h", sample))
            target.writeframesraw(samples)
    return output.getvalue()


def _normalize_wav(source: bytes, target_peak: float) -> bytes:
    input_file = io.BytesIO(source)
    with wave.open(input_file, "rb") as reader:
        channels = reader.getnchannels()
        width = reader.getsampwidth()
        rate = reader.getframerate()
        frames = reader.getnframes()
        if width != 2 or not 1 <= channels <= 2 or frames > rate * 60:
            raise ValueError("Only mono or stereo 16-bit PCM WAV files up to 60 seconds can be normalized.")
        data = reader.readframes(frames)
    if not data:
        raise ValueError("WAV contains no audio samples.")
    samples = list(struct.unpack(f"<{len(data) // 2}h", data))
    peak = max(abs(value) for value in samples)
    if peak == 0:
        normalized = data
    else:
        gain = min(target_peak * 32767 / peak, 8.0)
        normalized = b"".join(struct.pack("<h", max(-32768, min(32767, round(value * gain)))) for value in samples)
    output = io.BytesIO()
    with wave.open(output, "wb") as writer:
        writer.setnchannels(channels)
        writer.setsampwidth(width)
        writer.setframerate(rate)
        writer.writeframes(normalized)
    return output.getvalue()


def validate_asset_file(path: Path, media_type: str) -> list[str]:
    problems: list[str] = []
    try:
        size = path.stat().st_size
        if size == 0:
            return ["Asset file is empty."]
        if size > MAX_IMPORT_BYTES:
            return [f"Asset exceeds the {MAX_IMPORT_BYTES // (1024 * 1024)} MiB validation limit."]
        with path.open("rb") as file:
            header = file.read(64)
        suffix = path.suffix.lower()
        if suffix == ".png":
            if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
                problems.append("Invalid PNG signature or header.")
            else:
                width, height = struct.unpack(">II", header[16:24])
                if width < 1 or height < 1 or width > 8192 or height > 8192:
                    problems.append("PNG dimensions must be between 1 and 8192 pixels.")
        elif suffix == ".wav":
            if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
                problems.append("Invalid RIFF/WAVE signature.")
            else:
                try:
                    with wave.open(str(path), "rb") as audio:
                        if audio.getframerate() <= 0 or audio.getnchannels() not in {1, 2}:
                            problems.append("WAV must have a valid rate and one or two channels.")
                        if audio.getnframes() == 0:
                            problems.append("WAV contains no frames.")
                except (wave.Error, EOFError):
                    problems.append("WAV file could not be decoded.")
        elif suffix == ".obj":
            text = path.read_text("utf-8", errors="replace")
            vertices = sum(line.startswith("v ") for line in text.splitlines())
            faces = sum(line.startswith("f ") for line in text.splitlines())
            if vertices == 0 or faces == 0:
                problems.append("OBJ must contain at least one vertex and one face.")
            if vertices > 1_000_000 or faces > 1_000_000:
                problems.append("OBJ exceeds the 1,000,000 vertex or face limit.")
        elif suffix == ".glb":
            if len(header) < 12 or header[:4] != b"glTF":
                problems.append("Invalid GLB signature.")
            elif struct.unpack("<I", header[8:12])[0] != size:
                problems.append("GLB header length does not match the file size.")
        elif suffix == ".fbx":
            if not header.startswith(b"Kaydara FBX Binary  \x00\x1a\x00"):
                problems.append("Invalid binary FBX signature.")
        elif suffix in {".jpg", ".jpeg"}:
            if len(header) < 3 or header[:3] != b"\xff\xd8\xff":
                problems.append("Invalid JPEG signature.")
        elif suffix == ".lua":
            text = path.read_text("utf-8", errors="replace")
            problems.extend(validate_luau(text))
        elif suffix not in {".txt", ".json", ".zip", ".ptex"}:
            problems.append(f"Unsupported asset format: {suffix or '(no extension)'}")
    except OSError as error:
        problems.append(f"Asset could not be read: {error}")
    return problems


def validate_luau(source: str) -> list[str]:
    issues: list[str] = []
    if len(source) > 2_000_000:
        return ["Luau source exceeds the 2 MiB static-analysis limit."]
    if "loadstring(" in source:
        issues.append("loadstring is a high-risk dynamic code execution pattern.")
    if "HttpService:GetAsync" in source or "HttpService:PostAsync" in source:
        issues.append("HTTP access should be reviewed for server-only permissions and trusted endpoints.")
    # This is intentionally a bounded static check, not a complete Luau parser.
    code = []
    index = 0
    while index < len(source):
        char = source[index]
        if source.startswith("--", index):
            newline = source.find("\n", index)
            index = len(source) if newline == -1 else newline + 1
        elif char in {"'", '"', "`"}:
            quote = char
            index += 1
            while index < len(source):
                if source[index] == "\\":
                    index += 2
                elif source[index] == quote:
                    index += 1
                    break
                else:
                    index += 1
        else:
            code.append(char)
            index += 1
    sanitized = "".join(code)
    pairs = {")": "(", "]": "[", "}": "{"}
    stack: list[str] = []
    for char in sanitized:
        if char in "([{":
            stack.append(char)
        elif char in ")]}":
            if not stack or stack.pop() != pairs[char]:
                issues.append("Unbalanced Luau bracket or parenthesis.")
                break
    if stack:
        issues.append("Unclosed Luau bracket or parenthesis.")
    if source.count("\n") > 100_000:
        issues.append("Luau source exceeds the 100,000-line static-analysis limit.")
    return issues


def _luau_module(template: str) -> bytes:
    templates = {
        "empty": "--!strict\nlocal Module = {}\n\nreturn Module\n",
        "npc": (
            "--!strict\nlocal NpcController = {}\nNpcController.__index = NpcController\n\n"
            "function NpcController.new(model: Model)\n"
            "    assert(model:IsA(\"Model\"), \"NPC controller requires a Model\")\n"
            "    return setmetatable({ model = model }, NpcController)\n"
            "end\n\nreturn NpcController\n"
        ),
        "gameplay": (
            "--!strict\nlocal GameplayService = {}\n\n"
            "function GameplayService.start()\n"
            "    -- Add server-authoritative gameplay rules here.\n"
            "end\n\nreturn GameplayService\n"
        ),
        "animation": (
            "--!strict\nlocal AnimationController = {}\nAnimationController.__index = AnimationController\n\n"
            "export type PlayOptions = { looped: boolean?, fadeTime: number?, speed: number?, priority: Enum.AnimationPriority? }\n"
            "export type Controller = { model: Model, animator: Animator, tracks: { [Animation]: AnimationTrack } }\n\n"
            "function AnimationController.new(model: Model, expectedRigType: Enum.HumanoidRigType?, customRigCompatibilityVerified: boolean?): (Controller?, string?)\n"
            "    if not model:IsA(\"Model\") then return nil, \"Animation target must be a Model.\" end\n"
            "    local humanoid = model:FindFirstChildOfClass(\"Humanoid\")\n"
            "    local animator: Animator?\n"
            "    if humanoid then\n"
            "        if not expectedRigType then return nil, \"Provide the verified animation rig type before loading.\" end\n"
            "        if humanoid.RigType ~= expectedRigType then return nil, \"Humanoid rig type is incompatible.\" end\n"
            "        animator = humanoid:FindFirstChildOfClass(\"Animator\")\n"
            "    else\n"
            "        if customRigCompatibilityVerified ~= true then return nil, \"Verify custom rig skeleton compatibility before loading.\" end\n"
            "        local controller = model:FindFirstChildOfClass(\"AnimationController\")\n"
            "        animator = if controller then controller:FindFirstChildOfClass(\"Animator\") else nil\n"
            "    end\n"
            "    if not animator then return nil, \"A server-created Animator under Humanoid or AnimationController is required.\" end\n"
            "    return setmetatable({ model = model, animator = animator, tracks = {} }, AnimationController), nil\n"
            "end\n\n"
            "function AnimationController.play(self: Controller, animation: Animation, options: PlayOptions?): (AnimationTrack?, string?)\n"
            "    if not animation:IsA(\"Animation\") or animation.AnimationId == \"\" then return nil, \"A verified Animation instance with a non-empty ID is required.\" end\n"
            "    local previous = self.tracks[animation]\n"
            "    if previous then previous:Stop(math.clamp((options and options.fadeTime) or 0.15, 0, 2)); previous:Destroy() end\n"
            "    local ok, result = pcall(function() return self.animator:LoadAnimation(animation) end)\n"
            "    if not ok then return nil, tostring(result) end\n"
            "    local track = result :: AnimationTrack\n"
            "    track.Looped = (options and options.looped) == true\n"
            "    track.Priority = (options and options.priority) or Enum.AnimationPriority.Action\n"
            "    self.tracks[animation] = track\n"
            "    track:Play(math.clamp((options and options.fadeTime) or 0.15, 0, 2), 1, math.clamp((options and options.speed) or 1, 0.1, 3))\n"
            "    return track, nil\n"
            "end\n\n"
            "function AnimationController.stop(self: Controller, animation: Animation, fadeTime: number?)\n"
            "    local track = self.tracks[animation]\n"
            "    if track then track:Stop(math.clamp(fadeTime or 0.15, 0, 2)); track:Destroy(); self.tracks[animation] = nil end\n"
            "end\n\n"
            "function AnimationController.destroy(self: Controller)\n"
            "    for animation in pairs(self.tracks) do self:stop(animation, 0) end\n"
            "end\n\nreturn AnimationController\n"
        ),
        "vfx": (
            "--!strict\nlocal Debris = game:GetService(\"Debris\")\n"
            "local TweenService = game:GetService(\"TweenService\")\n"
            "local VFXLibrary = {}\n\n"
            "local activeEmitters = 0\n"
            "local MAX_ACTIVE_EMITTERS = 12\n"
            "type Profile = { rate: number, lifetime: NumberRange, speed: NumberRange, burstCount: number, maxDuration: number }\n"
            "local profiles: { [string]: Profile } = {\n"
            "    rain = { rate = 18, lifetime = NumberRange.new(0.8, 1.8), speed = NumberRange.new(25, 38), burstCount = 0, maxDuration = 60 },\n"
            "    leaves = { rate = 5, lifetime = NumberRange.new(2, 4), speed = NumberRange.new(0.5, 2), burstCount = 0, maxDuration = 30 },\n"
            "    sparks = { rate = 0, lifetime = NumberRange.new(0.15, 0.45), speed = NumberRange.new(4, 10), burstCount = 10, maxDuration = 2 },\n"
            "    collectible = { rate = 0, lifetime = NumberRange.new(0.25, 0.65), speed = NumberRange.new(1, 3), burstCount = 8, maxDuration = 2 },\n"
            "}\n\n"
            "function VFXLibrary.play(parent: Instance, profileName: string, verifiedTextureId: string, durationSeconds: number?): (ParticleEmitter?, string?)\n"
            "    local profile = profiles[profileName]\n"
            "    if not profile then return nil, \"Unknown VFX profile.\" end\n"
            "    if not string.match(verifiedTextureId, \"^rbxassetid://%d+$\") then return nil, \"Supply a texture ID verified from an asset result or user input.\" end\n"
            "    if not parent:IsA(\"Attachment\") and not parent:IsA(\"BasePart\") and not parent:IsA(\"Bone\") then return nil, \"VFX parent must be an Attachment, BasePart, or Bone.\" end\n"
            "    if activeEmitters >= MAX_ACTIVE_EMITTERS then return nil, \"VFX emitter budget is full.\" end\n"
            "    local ownedAttachment: Attachment?\n"
            "    local emitterParent: Instance = parent\n"
            "    if not parent:IsA(\"Attachment\") then\n"
            "        ownedAttachment = Instance.new(\"Attachment\")\n"
            "        ownedAttachment.Parent = parent\n"
            "        emitterParent = ownedAttachment\n"
            "    end\n"
            "    local emitter = Instance.new(\"ParticleEmitter\")\n"
            "    emitter.Texture = verifiedTextureId\n"
            "    emitter.Rate = profile.rate\n"
            "    emitter.Lifetime = profile.lifetime\n"
            "    emitter.Speed = profile.speed\n"
            "    emitter.Parent = emitterParent\n"
            "    activeEmitters += 1\n"
            "    emitter.Destroying:Once(function() activeEmitters = math.max(0, activeEmitters - 1) end)\n"
            "    if profile.burstCount > 0 then\n"
            "        emitter:Emit(profile.burstCount)\n"
            "        if ownedAttachment then Debris:AddItem(ownedAttachment, profile.lifetime.Max + 0.5) else Debris:AddItem(emitter, profile.lifetime.Max + 0.5) end\n"
            "    else\n"
            "        local duration = math.clamp(durationSeconds or 10, 0.1, profile.maxDuration)\n"
            "        task.delay(duration, function()\n"
            "            if not emitter.Parent then return end\n"
            "            emitter.Enabled = false\n"
            "            if ownedAttachment then Debris:AddItem(ownedAttachment, profile.lifetime.Max + 0.5) else Debris:AddItem(emitter, profile.lifetime.Max + 0.5) end\n"
            "        end)\n"
            "    end\n"
            "    return emitter, nil\n"
            "end\n\n"
            "function VFXLibrary.highlight(target: Instance, color: Color3, durationSeconds: number?): (Highlight?, string?)\n"
            "    if not target:IsA(\"Model\") and not target:IsA(\"BasePart\") then return nil, \"Highlight target must be a Model or BasePart.\" end\n"
            "    local highlight = Instance.new(\"Highlight\")\n"
            "    highlight.Adornee = target\n"
            "    highlight.FillColor = color\n"
            "    highlight.FillTransparency = 0.55\n"
            "    highlight.OutlineTransparency = 0.2\n"
            "    highlight.DepthMode = Enum.HighlightDepthMode.Occluded\n"
            "    highlight.Parent = target\n"
            "    local duration = math.clamp(durationSeconds or 0.45, 0.1, 5)\n"
            "    TweenService:Create(highlight, TweenInfo.new(duration, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { FillTransparency = 1, OutlineTransparency = 1 }):Play()\n"
            "    Debris:AddItem(highlight, duration + 0.1)\n"
            "    return highlight, nil\n"
            "end\n\nreturn VFXLibrary\n"
        ),
        "audio": (
            "--!strict\nlocal Debris = game:GetService(\"Debris\")\n"
            "local TweenService = game:GetService(\"TweenService\")\n"
            "local AudioService = {}\n"
            "export type Options = { looped: boolean?, volume: number?, minDistance: number?, maxDistance: number?, soundGroup: SoundGroup?, cleanupSeconds: number? }\n\n"
            "function AudioService.play(parent: Instance, verifiedSoundId: string, options: Options?): (Sound?, string?)\n"
            "    if not string.match(verifiedSoundId, \"^rbxassetid://%d+$\") then return nil, \"Supply a SoundId verified from an asset result or user input.\" end\n"
            "    local settings = options or {}\n"
            "    local volume = settings.volume or 0.25\n"
            "    local minDistance = settings.minDistance or 5\n"
            "    local maxDistance = settings.maxDistance or 60\n"
            "    if volume < 0 or volume > 10 or minDistance < 0 or maxDistance <= minDistance then return nil, \"Audio volume or rolloff distances are invalid.\" end\n"
            "    local sound = Instance.new(\"Sound\")\n"
            "    sound.SoundId = verifiedSoundId\n"
            "    sound.Volume = volume\n"
            "    sound.Looped = settings.looped == true\n"
            "    sound.RollOffMode = Enum.RollOffMode.InverseTapered\n"
            "    sound.RollOffMinDistance = minDistance\n"
            "    sound.RollOffMaxDistance = maxDistance\n"
            "    sound.SoundGroup = settings.soundGroup\n"
            "    sound.Parent = parent\n"
            "    if not sound.Looped then\n"
            "        sound.Ended:Once(function() sound:Destroy() end)\n"
            "        Debris:AddItem(sound, math.clamp(settings.cleanupSeconds or 30, 1, 120))\n"
            "    end\n"
            "    local ok, message = pcall(function() sound:Play() end)\n"
            "    if not ok then sound:Destroy(); return nil, tostring(message) end\n"
            "    return sound, nil\n"
            "end\n\n"
            "function AudioService.stop(sound: Sound, fadeTime: number?)\n"
            "    if not sound:IsA(\"Sound\") then return end\n"
            "    if fadeTime == nil or fadeTime <= 0 then sound:Stop(); sound:Destroy(); return end\n"
            "    local duration = math.clamp(fadeTime, 0.05, 5)\n"
            "    local tween = TweenService:Create(sound, TweenInfo.new(duration, Enum.EasingStyle.Sine, Enum.EasingDirection.Out), { Volume = 0 })\n"
            "    tween.Completed:Once(function() if sound.Parent then sound:Stop(); sound:Destroy() end end)\n"
            "    Debris:AddItem(sound, duration + 0.25)\n"
            "    tween:Play()\n"
            "end\n\n"
            "function AudioService.waitUntilLoaded(sound: Sound, timeoutSeconds: number?): boolean\n"
            "    if not sound.Parent then return false end\n"
            "    if sound.IsLoaded then return true end\n"
            "    local loadedSignal = Instance.new(\"BindableEvent\")\n"
            "    local loaded = false\n"
            "    local waiting = true\n"
            "    local connection = sound.Loaded:Connect(function()\n"
            "        loaded = true\n"
            "        if waiting then loadedSignal:Fire() end\n"
            "    end)\n"
            "    task.delay(math.clamp(timeoutSeconds or 5, 0.1, 10), function()\n"
            "        if waiting then loadedSignal:Fire() end\n"
            "    end)\n"
            "    if not loaded then loadedSignal.Event:Wait() end\n"
            "    waiting = false\n"
            "    connection:Disconnect()\n"
            "    loadedSignal:Destroy()\n"
            "    return sound.IsLoaded\n"
            "end\n\nreturn AudioService\n"
        ),
        "ui": (
            "--!strict\nlocal TweenService = game:GetService(\"TweenService\")\n"
            "local UIComponents = {}\n"
            "UIComponents.Tokens = {\n"
            "    colors = { primary = Color3.fromRGB(37, 99, 235), surface = Color3.fromRGB(17, 24, 39), raised = Color3.fromRGB(31, 41, 55), text = Color3.fromRGB(249, 250, 251), muted = Color3.fromRGB(156, 163, 175), accent = Color3.fromRGB(245, 158, 11) },\n"
            "    spacing = { 4, 8, 12, 16, 24, 32 },\n"
            "    radius = { small = 4, medium = 8, large = 14 },\n"
            "}\n\n"
            "function UIComponents.createScreen(playerGui: PlayerGui, name: string, displayOrder: number?): ScreenGui\n"
            "    assert(playerGui:IsA(\"PlayerGui\"), \"UI root must be a PlayerGui\")\n"
            "    assert(playerGui:FindFirstChild(name) == nil, \"A UI with this name already exists; refusing to replace it\")\n"
            "    local screen = Instance.new(\"ScreenGui\")\n"
            "    screen.Name = name\n"
            "    screen.ResetOnSpawn = false\n"
            "    screen.DisplayOrder = math.clamp(displayOrder or 1, 0, 100)\n"
            "    screen.Parent = playerGui\n"
            "    return screen\n"
            "end\n\n"
            "function UIComponents.createPanel(parent: Instance, name: string, widthScale: number, heightScale: number): Frame\n"
            "    local panel = Instance.new(\"Frame\")\n"
            "    panel.Name = name\n"
            "    panel.AnchorPoint = Vector2.new(0.5, 0.5)\n"
            "    panel.Position = UDim2.fromScale(0.5, 0.5)\n"
            "    panel.Size = UDim2.fromScale(math.clamp(widthScale, 0.1, 0.95), math.clamp(heightScale, 0.1, 0.95))\n"
            "    panel.BackgroundColor3 = UIComponents.Tokens.colors.surface\n"
            "    panel.BorderSizePixel = 0\n"
            "    panel.Parent = parent\n"
            "    local corner = Instance.new(\"UICorner\")\n"
            "    corner.CornerRadius = UDim.new(0, UIComponents.Tokens.radius.large)\n"
            "    corner.Parent = panel\n"
            "    local stroke = Instance.new(\"UIStroke\")\n"
            "    stroke.Color = UIComponents.Tokens.colors.muted\n"
            "    stroke.Transparency = 0.72\n"
            "    stroke.Parent = panel\n"
            "    return panel\n"
            "end\n\n"
            "function UIComponents.createButton(parent: Instance, name: string, label: string): TextButton\n"
            "    assert(parent:IsA(\"GuiObject\"), \"Button parent must be a GuiObject\")\n"
            "    if not parent:FindFirstChildOfClass(\"UIListLayout\") and not parent:FindFirstChildOfClass(\"UIGridLayout\") then\n"
            "        local layout = Instance.new(\"UIListLayout\")\n"
            "        layout.Padding = UDim.new(0, UIComponents.Tokens.spacing[2])\n"
            "        layout.SortOrder = Enum.SortOrder.LayoutOrder\n"
            "        layout.Parent = parent\n"
            "    end\n"
            "    local button = Instance.new(\"TextButton\")\n"
            "    button.Name = name\n"
            "    button.Text = label\n"
            "    button.Size = UDim2.new(1, 0, 0, 44)\n"
            "    button.BackgroundColor3 = UIComponents.Tokens.colors.primary\n"
            "    button.TextColor3 = UIComponents.Tokens.colors.text\n"
            "    button.Font = Enum.Font.GothamMedium\n"
            "    button.TextScaled = true\n"
            "    button.AutoButtonColor = false\n"
            "    button.Parent = parent\n"
            "    local constraint = Instance.new(\"UITextSizeConstraint\")\n"
            "    constraint.MinTextSize = 12\n"
            "    constraint.MaxTextSize = 22\n"
            "    constraint.Parent = button\n"
            "    local corner = Instance.new(\"UICorner\")\n"
            "    corner.CornerRadius = UDim.new(0, UIComponents.Tokens.radius.medium)\n"
            "    corner.Parent = button\n"
            "    local stroke = Instance.new(\"UIStroke\")\n"
            "    stroke.Color = UIComponents.Tokens.colors.muted\n"
            "    stroke.Transparency = 0.8\n"
            "    stroke.Parent = button\n"
            "    local function setColor(color: Color3)\n"
            "        TweenService:Create(button, TweenInfo.new(0.12, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { BackgroundColor3 = color }):Play()\n"
            "    end\n"
            "    button.MouseEnter:Connect(function() setColor(UIComponents.Tokens.colors.accent) end)\n"
            "    button.MouseLeave:Connect(function() setColor(UIComponents.Tokens.colors.primary) end)\n"
            "    return button\n"
            "end\n\n"
            "function UIComponents.bindResponsiveScale(screen: ScreenGui, camera: Camera): () -> ()\n"
            "    local scale = Instance.new(\"UIScale\")\n"
            "    scale.Parent = screen\n"
            "    local function update()\n"
            "        local viewport = camera.ViewportSize\n"
            "        scale.Scale = math.clamp(math.min(viewport.X / 1280, viewport.Y / 720), 0.72, 1.1)\n"
            "    end\n"
            "    update()\n"
            "    local connection = camera:GetPropertyChangedSignal(\"ViewportSize\"):Connect(update)\n"
            "    local disconnected = false\n"
            "    local function disconnect()\n"
            "        if disconnected then return end\n"
            "        disconnected = true\n"
            "        connection:Disconnect()\n"
            "        if scale.Parent then scale:Destroy() end\n"
            "    end\n"
            "    screen.Destroying:Once(disconnect)\n"
            "    return disconnect\n"
            "end\n\nreturn UIComponents\n"
        ),
    }
    return templates[template].encode("utf-8")


def find_material_maker() -> Path | None:
    configured = os.environ.get("BLOXBOT_MATERIAL_MAKER")
    if configured:
        candidate = Path(configured).expanduser()
        return candidate.resolve() if candidate.is_file() else None
    for command in ("material-maker", "material_maker"):
        found = shutil.which(command)
        if found:
            return Path(found).resolve()
    if os.name == "nt":
        roots = [
            Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Material Maker",
            Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Material Maker",
        ]
        for root in roots:
            for name in ("material-maker.exe", "MaterialMaker.exe"):
                candidate = root / name
                if candidate.is_file():
                    return candidate.resolve()
    return None


def find_audacity() -> Path | None:
    found = shutil.which("audacity")
    if found:
        return Path(found).resolve()
    if os.name == "nt":
        roots = [
            Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Audacity",
            Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Audacity",
            Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Audacity",
        ]
        for root in roots:
            candidate = root / "audacity.exe"
            if candidate.is_file():
                return candidate.resolve()
    return None


def find_triposr() -> tuple[Path | None, Path | None]:
    root = os.environ.get("BLOXBOT_TRIPOSR_DIR")
    model = os.environ.get("BLOXBOT_TRIPOSR_MODEL")
    if not root or not model:
        return None, None
    root_path = Path(root).expanduser().resolve()
    model_path = Path(model).expanduser().resolve()
    script = root_path / "run.py"
    if not script.is_file() or not (model_path / "config.yaml").is_file() or not (model_path / "model.ckpt").is_file():
        return None, model_path
    return script, model_path


def find_stable_audio() -> tuple[Path | None, Path | None, str | None]:
    model_value = os.environ.get("BLOXBOT_STABLE_AUDIO_MODEL")
    python_value = os.environ.get("BLOXBOT_STABLE_AUDIO_PYTHON")
    if not model_value:
        return None, None, "Set BLOXBOT_STABLE_AUDIO_MODEL to a local Stable Audio Open model directory."
    model = Path(model_value).expanduser().resolve()
    if not model.is_dir():
        return None, model, "Stable Audio model directory was not found."
    if not (model / "model_index.json").is_file() or not any(
        next(model.rglob(pattern), None) for pattern in ("*.safetensors", "*.bin", "*.ckpt")
    ):
        return None, model, "Stable Audio directory needs a Diffusers model_index.json and local weight files."
    python = Path(python_value).expanduser().resolve() if python_value else Path(os.sys.executable)
    if not python.is_file():
        return None, model, "Configured Stable Audio Python interpreter was not found."
    try:
        check = subprocess.run(
            [
                str(python),
                "-c",
                "import importlib.util; raise SystemExit(0 if importlib.util.find_spec('torch') "
                "and importlib.util.find_spec('diffusers') else 1)",
            ],
            capture_output=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None, model, "Could not check the configured Stable Audio Python dependencies."
    if check.returncode:
        return None, model, "The configured Python environment needs PyTorch and Diffusers installed."
    return python, model, None


async def probe_local_tools(store: AssetStore) -> dict[str, Any]:
    result: dict[str, Any] = {
        "free_only": True,
        "remote_providers": [],
        "ollama": {"available": False, "models": [], "reason": "Not detected on loopback."},
        "comfyui": {"available": False, "models": [], "reason": "Not detected on loopback."},
        "blender": {"available": False, "version": None, "path": None, "reason": None},
        "audacity": {"available": False, "path": None, "reason": None},
        "triposr": {"available": False, "path": None, "model": None, "reason": None},
        "material_maker": {"available": False, "path": None, "reason": None},
        "stable_audio": {"available": False, "python": None, "model": None, "reason": None},
        "cache": store.cache_metrics(),
        "storage": store.disk_usage(),
        "hardware": hardware_snapshot(store.root),
    }
    async with httpx.AsyncClient(timeout=2, follow_redirects=False) as client:
        try:
            response = await client.get(f"{OLLAMA_BASE}/api/tags")
            response.raise_for_status()
            models = response.json().get("models", [])
            result["ollama"] = {
                "available": True,
                "reason": "Local Ollama API responded; inference remains opt-in per task.",
                "models": [
                    {
                        "name": item.get("name", ""),
                        "size_bytes": item.get("size", 0),
                        "parameter_size": item.get("details", {}).get("parameter_size"),
                        "quantization": item.get("details", {}).get("quantization_level"),
                    }
                    for item in models
                    if isinstance(item, dict)
                ],
            }
        except (httpx.HTTPError, ValueError):
            pass
        try:
            response = await client.get(f"{COMFY_BASE}/system_stats")
            response.raise_for_status()
            stats = response.json()
            model_response = await client.get(f"{COMFY_BASE}/models/checkpoints")
            model_response.raise_for_status()
            checkpoints = model_response.json()
            result["comfyui"] = {
                "available": True,
                "reason": "Local ComfyUI API responded; only explicitly submitted workflows run.",
                "models": [name for name in checkpoints if isinstance(name, str)],
                "system": stats.get("system", {}),
            }
        except (httpx.HTTPError, ValueError):
            pass

    blender = find_blender()
    if blender:
        result["blender"]["path"] = str(blender)
        try:
            process = await asyncio.create_subprocess_exec(
                str(blender), "--version",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
            )
            output, _ = await asyncio.wait_for(process.communicate(), timeout=5)
            if process.returncode == 0:
                result["blender"].update(
                    available=True,
                    version=output.decode("utf-8", errors="replace").splitlines()[0][:120],
                    reason="Version check succeeded.",
                )
            else:
                result["blender"]["reason"] = "Blender executable returned a non-zero version check."
        except (OSError, asyncio.TimeoutError):
            result["blender"]["reason"] = "Blender executable could not be queried."
    else:
        result["blender"]["reason"] = "Not found on PATH or in standard install directories."
    audacity = find_audacity()
    result["audacity"].update(
        path=str(audacity) if audacity else None,
        available=audacity is not None,
        reason=(
            "Executable found. Start Audacity and enable mod-script-pipe in Preferences > Modules to process files."
            if audacity
            else "Audacity executable not detected; built-in WAV normalization remains available."
        ),
    )
    triposr_script, triposr_model = find_triposr()
    result["triposr"].update(
        path=str(triposr_script) if triposr_script else None,
        model=str(triposr_model) if triposr_model else os.environ.get("BLOXBOT_TRIPOSR_MODEL"),
        available=triposr_script is not None,
        reason=(
            "Local TripoSR checkout and config.yaml/model.ckpt found; inference is offline-only."
            if triposr_script
            else "Set BLOXBOT_TRIPOSR_DIR and BLOXBOT_TRIPOSR_MODEL to a local checkout and weights; BloxBot will not download them."
        ),
    )
    material_maker = find_material_maker()
    result["material_maker"].update(
        path=str(material_maker) if material_maker else None,
        available=material_maker is not None,
        reason=(
            "Material Maker executable found; native .ptex graph exports can be automated."
            if material_maker
            else "Material Maker executable not detected; set BLOXBOT_MATERIAL_MAKER or add it to PATH."
        ),
    )
    stable_python, stable_model, stable_reason = find_stable_audio()
    result["stable_audio"].update(
        python=str(stable_python) if stable_python else os.environ.get("BLOXBOT_STABLE_AUDIO_PYTHON"),
        model=str(stable_model) if stable_model else os.environ.get("BLOXBOT_STABLE_AUDIO_MODEL"),
        available=stable_python is not None and stable_model is not None,
        reason=stable_reason or "Local Stable Audio Open model and Python dependencies found; no model downloads are permitted.",
    )
    return result


def find_blender() -> Path | None:
    found = shutil.which("blender")
    if found:
        return Path(found).resolve()
    if os.name == "nt":
        roots = [
            Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Blender Foundation",
            Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Blender Foundation",
            Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Blender Foundation",
        ]
        for root in roots:
            if root.exists():
                for candidate in sorted(root.glob("*/blender.exe"), reverse=True):
                    if candidate.is_file():
                        return candidate.resolve()
    return None


def hardware_snapshot(storage_path: Path | None = None) -> dict[str, Any]:
    cpu_count = os.cpu_count() or 1
    total_memory = 0
    available_memory = 0
    cpu_usage_percent = None
    process_memory_bytes = None
    try:
        psutil = __import__("psutil")
        memory = psutil.virtual_memory()
        total_memory = memory.total
        available_memory = memory.available
        cpu_usage_percent = psutil.cpu_percent(interval=0.1)
        process_memory_bytes = psutil.Process().memory_info().rss
    except ImportError:
        if hasattr(os, "sysconf"):
            total_memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
            available_memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_AVPHYS_PAGES")
        elif os.name == "nt":
            class MemoryStatusEx(__import__("ctypes").Structure):
                _fields_ = [
                    ("dwLength", __import__("ctypes").c_ulong),
                    ("dwMemoryLoad", __import__("ctypes").c_ulong),
                    ("ullTotalPhys", __import__("ctypes").c_ulonglong),
                    ("ullAvailPhys", __import__("ctypes").c_ulonglong),
                    ("ullTotalPageFile", __import__("ctypes").c_ulonglong),
                    ("ullAvailPageFile", __import__("ctypes").c_ulonglong),
                    ("ullTotalVirtual", __import__("ctypes").c_ulonglong),
                    ("ullAvailVirtual", __import__("ctypes").c_ulonglong),
                    ("ullAvailExtendedVirtual", __import__("ctypes").c_ulonglong),
                ]
            memory = MemoryStatusEx()
            memory.dwLength = __import__("ctypes").sizeof(memory)
            if __import__("ctypes").windll.kernel32.GlobalMemoryStatusEx(__import__("ctypes").byref(memory)):
                total_memory = memory.ullTotalPhys
                available_memory = memory.ullAvailPhys
    gpu = {"available": False, "vendor": None, "model": None, "memory_bytes": None, "utilization_percent": None}
    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi:
        try:
            output = subprocess.run(
                [nvidia_smi, "--query-gpu=name,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
                capture_output=True, timeout=3, check=True, text=True,
            ).stdout.splitlines()[0].split(",")
            if len(output) == 3:
                gpu.update(available=True, vendor="NVIDIA", model=output[0].strip(),
                           memory_bytes=int(output[1].strip()) * 1024 * 1024,
                           utilization_percent=float(output[2].strip()))
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            pass
    acceleration = {
        "nvidia_smi": bool(nvidia_smi),
        "rocm": bool(shutil.which("rocminfo")),
        "oneapi": bool(shutil.which("sycl-ls")),
        "opencl": bool(shutil.which("clinfo")),
        "note": "Tool presence is not proof that the selected model/runtime supports GPU acceleration.",
    }
    profile = "low-end"
    if total_memory >= 32 * 1024**3 and available_memory >= 16 * 1024**3 and cpu_count >= 12 and (
        (gpu["memory_bytes"] or 0) >= 8 * 1024**3 or cpu_count >= 16
    ):
        profile = "high-end"
    elif total_memory >= 8 * 1024**3 and available_memory >= 4 * 1024**3 and cpu_count >= 4:
        profile = "mid-range"
    return {
        "profile": profile, "cpu_cores": cpu_count, "total_memory_bytes": total_memory,
        "available_memory_bytes": available_memory, "cpu_usage_percent": cpu_usage_percent,
        "process_memory_bytes": process_memory_bytes, "gpu": gpu,
        "gpu_measurement": "NVIDIA telemetry only" if nvidia_smi else "Unavailable (no supported telemetry tool detected).",
        "acceleration_tools": acceleration,
        "disk": shutil.disk_usage(storage_path or Path.cwd())._asdict(),
    }


async def _ollama_generate(prompt: str, hardware: dict[str, Any]) -> tuple[str, str, int]:
    async with httpx.AsyncClient(timeout=httpx.Timeout(120, connect=2), follow_redirects=False) as client:
        response = await client.get(f"{OLLAMA_BASE}/api/tags")
        response.raise_for_status()
        candidates = sorted(
            (item for item in response.json().get("models", []) if isinstance(item, dict)),
            key=lambda item: int(item.get("size", 0) or 0),
        )
        memory_budget = int(hardware.get("available_memory_bytes", 0) * 0.55)
        chosen = next((model for model in candidates if 0 < int(model.get("size", 0)) <= memory_budget), None)
        if chosen is None:
            raise RuntimeError("No installed local model fits the current available-memory budget; no remote provider was contacted.")
        name = chosen.get("name")
        if not isinstance(name, str) or not name:
            raise RuntimeError("Ollama returned a model without a valid name.")
        show_response = await client.post(f"{OLLAMA_BASE}/api/show", json={"name": name})
        show_response.raise_for_status()
        show = show_response.json()
        model_info = show.get("model_info", {})
        context = max(
            (int(value) for key, value in model_info.items() if "context_length" in key and isinstance(value, int)),
            default=4096,
        )
        context_limit = {"low-end": 2048, "mid-range": 4096, "high-end": 8192}.get(hardware["profile"], 2048)
        selected_context = min(context, context_limit)
        estimate = int(chosen.get("size", 0)) + selected_context * 4096
        if estimate > int(hardware.get("available_memory_bytes", 0) * 0.7):
            raise RuntimeError("Model plus context estimate exceeds 70% of available RAM; no remote provider was contacted.")
        generated = await client.post(
            f"{OLLAMA_BASE}/api/chat",
            json={
                "model": name,
                "messages": [{"role": "user", "content": prompt}],
                "stream": False,
                "options": {"num_ctx": selected_context},
            },
        )
        generated.raise_for_status()
        body = generated.json().get("message", {}).get("content")
        if not isinstance(body, str) or not body:
            raise RuntimeError("Local model returned no text.")
        return body, name, selected_context


def _comfy_workflow_is_safe(workflow: dict[str, Any], models: set[str]) -> None:
    if not workflow or len(workflow) > 200:
        raise ValueError("ComfyUI workflow must contain between 1 and 200 nodes.")
    for node_id, node in workflow.items():
        if not isinstance(node_id, str) or not isinstance(node, dict):
            raise ValueError("Invalid ComfyUI node.")
        class_type = node.get("class_type")
        if class_type not in COMFY_NODE_ALLOWLIST:
            raise ValueError(f"ComfyUI node {class_type!r} is not in the built-in safe workflow allowlist.")
        inputs = node.get("inputs", {})
        if not isinstance(inputs, dict):
            raise ValueError("ComfyUI node inputs must be an object.")
        for key in ("text", "prompt"):
            if isinstance(inputs.get(key), str) and len(inputs[key]) > 2000:
                raise ValueError("ComfyUI text input is limited to 2000 characters.")
        if class_type == "SaveImage":
            prefix = inputs.get("filename_prefix", "ComfyUI")
            if (
                not isinstance(prefix, str)
                or not re.fullmatch(r"[A-Za-z0-9 _.-]{1,64}", prefix)
                or ".." in prefix
            ):
                raise ValueError("ComfyUI output prefix must be a safe filename without path components.")
        if class_type == "EmptyLatentImage":
            for key in ("width", "height"):
                dimension = inputs.get(key, 512)
                if isinstance(dimension, bool) or not isinstance(dimension, int) or not 64 <= dimension <= 2048 or dimension % 8:
                    raise ValueError(f"ComfyUI {key} must be a multiple of 8 between 64 and 2048.")
            batch = inputs.get("batch_size", 1)
            if isinstance(batch, bool) or not isinstance(batch, int) or batch not in {1, 2}:
                raise ValueError("ComfyUI batch_size is limited to 1 or 2.")
        if class_type == "KSampler":
            steps = inputs.get("steps", 20)
            if isinstance(steps, bool) or not isinstance(steps, int) or not 1 <= steps <= 50:
                raise ValueError("ComfyUI sampling steps are limited to 1-50.")
            cfg = inputs.get("cfg", 7)
            if isinstance(cfg, bool) or not isinstance(cfg, (float, int)) or not 0 <= cfg <= 20:
                raise ValueError("ComfyUI CFG is limited to 0-20.")
        if class_type == "CheckpointLoaderSimple":
            checkpoint = inputs.get("ckpt_name")
            if not isinstance(checkpoint, str) or checkpoint not in models:
                raise ValueError("Workflow checkpoint must exactly match a locally installed ComfyUI checkpoint.")


async def _run_comfy(workflow: dict[str, Any], client_id: str) -> list[tuple[str, bytes]]:
    async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
        models_response = await client.get(f"{COMFY_BASE}/models/checkpoints")
        models_response.raise_for_status()
        models = models_response.json()
        if not isinstance(models, list):
            raise RuntimeError("ComfyUI returned an invalid checkpoint list.")
        _comfy_workflow_is_safe(workflow, {name for name in models if isinstance(name, str)})
        queued = await client.post(
            f"{COMFY_BASE}/prompt",
            json={"prompt": workflow, "client_id": client_id},
        )
        queued.raise_for_status()
        prompt_id = queued.json().get("prompt_id")
        if not isinstance(prompt_id, str) or len(prompt_id) > 128:
            raise RuntimeError("ComfyUI did not return a valid prompt ID.")

        deadline = time.monotonic() + 180
        history: dict[str, Any] | None = None
        try:
            while time.monotonic() < deadline:
                await asyncio.sleep(1)
                response = await client.get(f"{COMFY_BASE}/history/{prompt_id}")
                response.raise_for_status()
                candidate = response.json().get(prompt_id)
                if candidate and candidate.get("outputs"):
                    history = candidate
                    break
        except asyncio.CancelledError:
            try:
                cancelled = await client.post(f"{COMFY_BASE}/queue", json={"delete": [prompt_id]})
                cancelled.raise_for_status()
            except httpx.HTTPError as error:
                logging.warning("Could not remove cancelled queued ComfyUI task: %s", error)
            raise
        if history is None:
            raise TimeoutError("ComfyUI generation did not finish within 180 seconds.")
        artifacts: list[tuple[str, bytes]] = []
        for node in history["outputs"].values():
            for image in node.get("images", []):
                filename = image.get("filename")
                subfolder = image.get("subfolder", "")
                if (
                    not isinstance(filename, str)
                    or Path(filename).name != filename
                    or (subfolder and Path(subfolder).name != subfolder)
                ):
                    raise RuntimeError("ComfyUI returned an unsafe output path.")
                response = await client.get(
                    f"{COMFY_BASE}/view",
                    params={"filename": filename, "subfolder": subfolder, "type": image.get("type", "output")},
                )
                response.raise_for_status()
                if len(response.content) > MAX_IMPORT_BYTES:
                    raise RuntimeError("ComfyUI image exceeds the asset size limit.")
                artifacts.append((filename, response.content))
        if not artifacts:
            raise RuntimeError("ComfyUI workflow completed without image outputs.")
        return artifacts


class PipelineExecutor:
    def __init__(self, store: AssetStore, root: Path):
        self.store = store
        self.root = root.resolve()
        self.hardware = hardware_snapshot(store.root)

    async def execute(self, task: TaskCreate, report: Progress) -> dict[str, Any]:
        generation_id = task.parameters.get("_generation_id")
        token = (
            ACTIVE_GENERATION_ID.set(generation_id)
            if isinstance(generation_id, str)
            else None
        )
        try:
            return await self._execute(task, report)
        finally:
            if token is not None:
                ACTIVE_GENERATION_ID.reset(token)

    async def _execute(self, task: TaskCreate, report: Progress) -> dict[str, Any]:
        kind = task.kind
        params = task.parameters
        if kind == "mesh.cube":
            contents = _box_mesh([(0, 0, 0, params.get("size", 2), params.get("size", 2), params.get("size", 2))])
            return self._commit(task.name, "mesh", f"{task.name}.obj", "text/plain", contents, {"format": "OBJ", "vertices": 8, "faces": 6})
        if kind == "mesh.city":
            boxes = _city_boxes(params.get("grid", 3), params.get("spacing", 16))
            contents = _box_mesh(boxes)
            return self._commit(task.name, "mesh", f"{task.name}.obj", "text/plain", contents,
                                {"format": "OBJ", "buildings": len(boxes), "vertices": len(boxes) * 8, "faces": len(boxes) * 6})
        if kind == "world.plan":
            return await self._plan_world(task, report)
        if kind == "texture.pbr":
            resolution = params.get("resolution", 128)
            seed = params.get("seed", 7)
            phase = seed % 256
            maps = {
                "albedo": lambda x, y: (96 + (x * 17 + y * 31 + phase) % 80,) * 3,
                "roughness": lambda x, y: (128 + (x * 7 + y * 11 + phase) % 64,) * 3,
                "metallic": lambda x, y: (min(255, max(0, 24 + ((x + y + phase) % 24))),) * 3,
                "normal": lambda _x, _y: (128, 128, 255),
            }
            assets = []
            await report(0.15, "Generating four procedural PBR maps.")
            for map_name, color in maps.items():
                png = png_bytes(resolution, resolution, color)
                assets.append(self._commit(
                    f"{task.name}_{map_name}", "texture", f"{task.name}_{map_name}.png",
                    "image/png", png, {"map": map_name, "width": resolution, "height": resolution, "source": "procedural"},
                )["asset"])
            return {"assets": assets, "route": "procedural", "map_count": len(assets), "resolution": resolution}
        if kind == "audio.tone":
            contents = _generate_tone(params.get("frequency", 440), params.get("duration", 1), params.get("volume", 0.15))
            return self._commit(
                task.name, "audio", f"{task.name}.wav", "audio/wav", contents,
                {"format": "WAV PCM16", "channels": 1, "sample_rate": 22050,
                 "frequency_hz": params.get("frequency", 440), "duration_seconds": params.get("duration", 1),
                 "source": "procedural"},
            )
        if kind == "audio.normalize":
            record = self.store.get_asset(params["asset_id"])
            if not record:
                raise ValueError("Audio source asset was not found.")
            source = Path(record["path"]).read_bytes()
            normalized = _normalize_wav(source, params.get("peak", 0.9))
            return self._commit(task.name, "audio", f"{task.name}.wav", "audio/wav", normalized,
                                {"format": "WAV PCM16", "source_asset": record["id"], "normalized_peak": params.get("peak", 0.9)})
        if kind == "asset.validate":
            record = self.store.get_asset(params["asset_id"])
            if not record:
                raise ValueError("Asset was not found.")
            issues = validate_asset_file(Path(record["path"]), record["media_type"])
            return {"route": "local-validation", "asset_id": record["id"], "valid": not issues, "issues": issues}
        if kind == "qa.static":
            ids = params.get("asset_ids", [])
            records = [self.store.get_asset(asset_id) for asset_id in ids] if ids else self.store.list_assets()
            report_items = []
            for record in records:
                if record is None:
                    report_items.append({"asset_id": "missing", "valid": False, "issues": ["Asset ID not found."]})
                    continue
                issues = validate_asset_file(Path(record["path"]), record["media_type"])
                report_items.append({"asset_id": record["id"], "name": record["name"], "valid": not issues, "issues": issues})
            return {"route": "local-validation", "checked": len(report_items), "valid": all(item["valid"] for item in report_items), "assets": report_items}
        if kind == "performance.report":
            return {
                "route": "local-profiler",
                "hardware": hardware_snapshot(),
                "cache": self.store.cache_metrics(),
                "storage": self.store.disk_usage(),
                "measurement_limitations": ["Roblox FPS, draw calls, network traffic, and live place instance counts require a running Studio/Roblox profiler and are not available to this service."],
            }
        if kind == "luau.module":
            template = params.get("template", "empty")
            content = _luau_module(template)
            return self._commit(task.name, "script", f"{task.name}.lua", "text/plain", content,
                                {"format": "Luau", "template": template, "static_issues": validate_luau(content.decode())})
        if kind == "text.generate":
            await report(0.1, "Selecting a local model within the available-memory budget.")
            generated, model, context = await _ollama_generate(params["prompt"], self.hardware)
            return {"route": "local-ollama", "model": model, "context_tokens": context, "text": generated}
        if kind == "blender.mesh":
            return await self._blender(task.name, params, report)
        if kind == "blender.asset":
            return await self._blender_asset(task.name, params, report)
        if kind == "comfy.generate":
            await report(0.1, "Checking local ComfyUI checkpoint list.")
            try:
                images = await _run_comfy(params["workflow"], task.name)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout):
                fallback = TaskCreate(
                    kind="texture.pbr",
                    name=task.name,
                    parameters={
                        "resolution": 128,
                        "seed": int(canonical_hash(params["workflow"])[:8], 16) % (2**31),
                    },
                )
                result = await self.execute(fallback, report)
                result["route"] = "procedural-fallback"
                result["requested_route"] = "local-comfyui"
                result["limitation"] = "ComfyUI did not respond on loopback; generated deterministic procedural PBR maps instead."
                return result
            result = []
            for filename, image in images:
                suffix = Path(filename).suffix.lower()
                if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
                    raise ValueError(f"Unsupported ComfyUI output image format: {suffix}")
                media = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}[suffix[1:]]
                result.append(self._commit(
                    f"{task.name}_{Path(filename).stem}", "texture", filename, media, image,
                    {"source": "local-comfyui", "workflow_hash": canonical_hash(params["workflow"])},
                )["asset"])
            return {"route": "local-comfyui", "assets": result}
        if kind == "triposr.image_to_3d":
            recovered_mesh = self._reuse_output(
                task.name, "mesh", f"{task.name}.glb", "model/gltf-binary"
            ) or self._reuse_output(task.name, "mesh", f"{task.name}.obj", "text/plain")
            if recovered_mesh:
                recovered_assets = [recovered_mesh["asset"]]
                recovered_texture = self._reuse_output(
                    f"{task.name}_texture",
                    "texture",
                    f"{task.name}_texture.png",
                    "image/png",
                )
                if recovered_texture:
                    recovered_assets.append(recovered_texture["asset"])
                return {"route": "recovered-local-output", "assets": recovered_assets, "asset": recovered_mesh["asset"]}
            return await self._triposr(task.name, params, report)
        if kind == "material_maker.export":
            return await self._material_maker(task.name, params, report)
        if kind == "audio.stable":
            recovered = self._reuse_output(task.name, "audio", f"{task.name}.wav", "audio/wav")
            if recovered:
                return recovered
            return await self._stable_audio(task.name, params, report)
        if kind == "audio.audacity":
            recovered = self._reuse_output(task.name, "audio", f"{task.name}.wav", "audio/wav")
            if recovered:
                return recovered
            return await self._audacity(task.name, params, report)
        if kind == "orchestration.city":
            return await self._orchestrate_city(task, report)
        raise ValueError(f"No executor is registered for {kind}.")

    async def _triposr(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        script, model = find_triposr()
        if not script or not model:
            raise RuntimeError(
                "TripoSR is unavailable. Set BLOXBOT_TRIPOSR_DIR and BLOXBOT_TRIPOSR_MODEL "
                "to an existing checkout and local config.yaml/model.ckpt; BloxBot never downloads weights."
            )
        record = self.store.get_asset(params["asset_id"])
        if not record:
            raise ValueError("TripoSR input image asset was not found.")
        image_path = Path(record["path"]).resolve()
        if image_path.suffix.lower() not in {".png", ".jpg", ".jpeg"}:
            raise ValueError("TripoSR requires an imported PNG or JPEG image.")
        if validate_asset_file(image_path, record["media_type"]):
            raise ValueError("TripoSR input image failed format validation.")

        temporary_root = self.root / "tmp"
        temporary_root.mkdir(parents=True, exist_ok=True)
        temporary_output = tempfile.TemporaryDirectory(
            prefix="triposr_", dir=str(temporary_root.resolve())
        )
        output_dir = Path(temporary_output.name)
        python = Path(os.environ.get("BLOXBOT_TRIPOSR_PYTHON", os.sys.executable)).expanduser().resolve()
        hardware = hardware_snapshot(self.store.root)
        available_memory = int(hardware.get("available_memory_bytes", 0))
        environment = os.environ.copy()
        environment.update(
            HF_HUB_OFFLINE="1",
            TRANSFORMERS_OFFLINE="1",
            HF_DATASETS_OFFLINE="1",
            TOKENIZERS_PARALLELISM="false",
        )
        try:
            device_check = await asyncio.create_subprocess_exec(
                str(python),
                "-c",
                "import torch; print('cuda' if torch.cuda.is_available() else 'cpu')",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
        except OSError as error:
            raise RuntimeError(f"TripoSR Python interpreter could not be started: {error}") from error
        try:
            device_output, _ = await asyncio.wait_for(device_check.communicate(), timeout=10)
        except asyncio.TimeoutError:
            device_check.kill()
            await device_check.wait()
            raise TimeoutError("TripoSR PyTorch device check exceeded 10 seconds.")
        if device_check.returncode:
            raise RuntimeError(
                "TripoSR's configured Python needs PyTorch installed. Set BLOXBOT_TRIPOSR_PYTHON "
                f"to its local environment. {device_output.decode('utf-8', errors='replace')[-1000:]}"
            )
        gpu = device_output.decode("utf-8", errors="replace").strip().endswith("cuda")
        if not gpu and available_memory and available_memory < 10 * 1024**3:
            raise RuntimeError(
                "TripoSR CPU mode needs substantial free RAM; at least 10 GiB is required by this local pipeline."
            )
        await report(0.1, "Running TripoSR with local weights only; model downloads are disabled.")
        command = [
            str(python),
            str(script),
            str(image_path),
            "--pretrained-model-name-or-path",
            str(model),
            "--output-dir",
            str(output_dir),
            "--model-save-format",
            "obj",
            "--chunk-size",
            "4096" if gpu else "1024",
            "--mc-resolution",
            "192",
            "--no-remove-bg",
            "--bake-texture",
            "--texture-resolution",
            "512",
        ]
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=str(script.parent),
            env=environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=900)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise TimeoutError("TripoSR exceeded the 15-minute local generation limit.")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            raise
        if process.returncode:
            raise RuntimeError(f"TripoSR failed: {output.decode('utf-8', errors='replace')[-2000:]}")
        mesh_path = next(iter(output_dir.rglob("mesh.obj")), None)
        if not mesh_path:
            raise RuntimeError("TripoSR exited successfully but did not produce mesh.obj.")
        issues = validate_asset_file(mesh_path, "text/plain")
        if issues:
            raise RuntimeError(f"TripoSR mesh failed validation: {'; '.join(issues)}")

        texture_path = next(iter(output_dir.rglob("texture.png")), None)
        if texture_path and texture_path.is_file():
            texture_issues = validate_asset_file(texture_path, "image/png")
            if texture_issues:
                raise RuntimeError(f"TripoSR texture failed validation: {'; '.join(texture_issues)}")
        assets = []
        blender = find_blender()
        if blender:
            glb_path = output_dir / "postprocessed.glb"
            postprocess = Path(__file__).with_name("blender_postprocess.py").resolve()
            await report(0.75, "Post-processing TripoSR mesh in Blender and exporting GLB.")
            blender_process = await asyncio.create_subprocess_exec(
                str(blender),
                "--background",
                "--python-exit-code",
                "1",
                "--python",
                str(postprocess),
                "--",
                str(mesh_path),
                str(glb_path),
                str(texture_path) if texture_path and texture_path.is_file() else "",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            try:
                blender_output, _ = await asyncio.wait_for(blender_process.communicate(), timeout=180)
            except asyncio.TimeoutError:
                blender_process.kill()
                await blender_process.wait()
                raise TimeoutError("Blender post-processing exceeded its three-minute limit.")
            except asyncio.CancelledError:
                blender_process.kill()
                await blender_process.wait()
                raise
            if blender_process.returncode or not glb_path.is_file():
                raise RuntimeError(
                    f"Blender post-processing failed: {blender_output.decode('utf-8', errors='replace')[-2000:]}"
                )
            glb_issues = validate_asset_file(glb_path, "model/gltf-binary")
            if glb_issues:
                raise RuntimeError(f"Blender GLB failed validation: {'; '.join(glb_issues)}")
            assets.append(
                self._commit(
                    name,
                    "mesh",
                    f"{name}.glb",
                    "model/gltf-binary",
                    glb_path.read_bytes(),
                    {"format": "GLB", "source": "local-triposr", "blender": str(blender)},
                )["asset"]
            )
        else:
            assets.append(
                self._commit(
                    name,
                    "mesh",
                    f"{name}.obj",
                    "text/plain",
                    mesh_path.read_bytes(),
                    {"format": "OBJ", "source": "local-triposr"},
                )["asset"]
            )
        if texture_path and texture_path.is_file():
            assets.append(
                self._commit(
                    f"{name}_texture",
                    "texture",
                    f"{name}_texture.png",
                    "image/png",
                    texture_path.read_bytes(),
                    {"source": "local-triposr", "map": "baked-albedo"},
                )["asset"]
            )
        temporary_output.cleanup()
        return {
            "route": "local-triposr",
            "assets": assets,
            "message": "Generated with local model weights; output formats and Blender processing are reported per asset.",
            "device": "GPU" if gpu else "CPU",
        }

    async def _plan_world(self, task: TaskCreate, report: Progress) -> dict[str, Any]:
        params = task.parameters
        key = area_key(task.name)
        task_id = params.get("_world_area_task_id")
        if not isinstance(task_id, str) or not re.fullmatch(r"[a-f0-9]{32}", task_id):
            raise RuntimeError("World planning task is missing its internal task identifier.")
        theme = params.get("theme", "european_residential")
        existing_area = self.store.get_world_area(key)
        if existing_area and existing_area["task_id"] == task_id and existing_area["status"] == "planned":
            blueprint_asset = self.store.get_asset(existing_area["blueprint_asset_id"])
            blockout_asset = self.store.get_asset(existing_area["blockout_asset_id"])
            blueprint = existing_area["blueprint"]
            if blueprint_asset and blockout_asset and blueprint:
                blueprint_path = Path(blueprint_asset["path"])
                blockout_path = Path(blockout_asset["path"])
                valid_files = (
                    blueprint_path.is_file()
                    and blockout_path.is_file()
                    and hashlib.sha256(blueprint_path.read_bytes()).hexdigest() == blueprint_asset["sha256"]
                    and hashlib.sha256(blockout_path.read_bytes()).hexdigest() == blockout_asset["sha256"]
                    and not validate_asset_file(blueprint_path, blueprint_asset["media_type"])
                    and not validate_asset_file(blockout_path, blockout_asset["media_type"])
                )
                if valid_files:
                    return self._world_result(
                        existing_area,
                        blueprint,
                        {key: value for key, value in blockout_asset.items() if key != "path"},
                        {key: value for key, value in blueprint_asset.items() if key != "path"},
                        blockout_asset["metadata"].get("components", {}),
                    )
            raise RuntimeError(
                "The world area was already marked planned, but one or more saved outputs failed "
                "integrity checks. It was not overwritten."
            )
        self.store.reserve_world_area(key, task_id, task.name, theme)
        try:
            await report(0.15, "World planning: reserving a new area and establishing design constraints.")
            blueprint = create_world_blueprint(
                task.name,
                theme,
                params.get("grid", 5),
                params.get("spacing", 48),
                params.get("seed", 7),
            )
            await report(0.65, "World planning: checking street connectivity, parcel access, and object registry.")
            blockout_boxes, blockout_counts = _world_blockout_boxes(blueprint)
            blockout = self._commit(
                f"{task.name}_blockout",
                "mesh",
                f"{key}_blockout.obj",
                "text/plain",
                _box_mesh(blockout_boxes),
                {
                    "format": "OBJ",
                    "purpose": "low-detail-world-blockout",
                    "theme": theme,
                    "components": blockout_counts,
                    "source_blueprint": key,
                    "quality_status": "layout_blockout_not_production_art",
                },
            )
            if not blockout["validation"]["valid"]:
                raise RuntimeError("Generated world blockout mesh failed validation.")
            serialized = json.dumps(blueprint, sort_keys=True, indent=2).encode("utf-8")
            artifact = self._commit(
                task.name,
                "world-blueprint",
                f"{key}.json",
                "application/json",
                serialized,
                {
                    "schema_version": blueprint["schema_version"],
                    "theme": theme,
                    "status": "planned",
                    "validation": blueprint["validation"],
                },
            )
            if not artifact["validation"]["valid"]:
                raise RuntimeError("World blueprint asset failed file validation.")
            area = self.store.complete_world_area(
                key,
                task_id,
                artifact["asset"]["id"],
                blockout["asset"]["id"],
                blueprint,
            )
            await report(0.95, "World planning: validated blueprint and blockout saved; production geometry is not built.")
            return self._world_result(area, blueprint, blockout["asset"], artifact["asset"], blockout_counts)
        except asyncio.CancelledError:
            self.store.fail_world_area(key, task_id, "cancelled")
            raise
        except Exception as error:
            self.store.fail_world_area(key, task_id, "failed", f"{type(error).__name__}: {error}")
            raise

    async def _material_maker(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        executable = find_material_maker()
        if not executable:
            raise RuntimeError(
                "Material Maker is not installed. Install the free application and set "
                "BLOXBOT_MATERIAL_MAKER to its executable or add it to PATH."
            )
        record = self.store.get_asset(params["asset_id"])
        if not record or Path(record["path"]).suffix.lower() != ".ptex":
            raise ValueError("Material Maker export requires a managed native .ptex project.")
        temporary_root = self.root / "tmp"
        temporary_root.mkdir(parents=True, exist_ok=True)
        temporary_output = tempfile.TemporaryDirectory(prefix="material_maker_", dir=str(temporary_root.resolve()))
        output_dir = Path(temporary_output.name)
        await report(0.1, "Exporting the local Material Maker project to PNG textures.")
        process = await asyncio.create_subprocess_exec(
            str(executable),
            "--export-material",
            "--target",
            "Blender",
            "-o",
            str(output_dir),
            str(Path(record["path"]).resolve()),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=300)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise TimeoutError("Material Maker export exceeded its five-minute limit.")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            raise
        if process.returncode:
            raise RuntimeError(f"Material Maker export failed: {output.decode('utf-8', errors='replace')[-2000:]}")
        texture_paths = sorted(output_dir.rglob("*.png"))
        if not texture_paths:
            raise RuntimeError("Material Maker returned success but exported no PNG textures.")
        for texture_path in texture_paths:
            issues = validate_asset_file(texture_path, "image/png")
            if issues:
                raise RuntimeError(f"Material Maker texture failed validation: {'; '.join(issues)}")
        assets = []
        for texture_path in texture_paths:
            assets.append(
                self._commit(
                    f"{name}_{texture_path.stem}",
                    "texture",
                    f"{name}_{texture_path.name}",
                    "image/png",
                    texture_path.read_bytes(),
                    {"source": "local-material-maker", "project_asset_id": record["id"]},
                )["asset"]
            )
        temporary_output.cleanup()
        return {"route": "local-material-maker", "assets": assets, "map_count": len(assets)}

    async def _stable_audio(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        python, model, reason = find_stable_audio()
        if not python or not model:
            raise RuntimeError(
                f"Stable Audio Open is unavailable: {reason} "
                "Install PyTorch and Diffusers into the configured local Python environment and supply local model weights."
            )
        model_bytes = sum(file.stat().st_size for file in model.rglob("*") if file.is_file())
        available_memory = int(self.hardware.get("available_memory_bytes", 0))
        if model_bytes and available_memory and model_bytes > available_memory * 0.7:
            raise RuntimeError(
                "Local Stable Audio model files exceed 70% of available RAM; free memory or use a smaller local model."
            )
        output_dir = self.root / "tmp"
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / f"stable_audio_{uuid.uuid4().hex}.wav"
        script = Path(__file__).with_name("stable_audio_generate.py").resolve()
        environment = os.environ.copy()
        environment.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
        await report(0.1, "Generating audio with the configured local Stable Audio model.")
        process = await asyncio.create_subprocess_exec(
            str(python),
            str(script),
            "--model",
            str(model),
            "--prompt",
            params["prompt"],
            "--duration",
            str(params.get("duration", 4)),
            "--output",
            str(output_path),
            env=environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=1200)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise TimeoutError("Stable Audio generation exceeded the 20-minute local limit.")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            raise
        if process.returncode or not output_path.is_file():
            raise RuntimeError(f"Stable Audio generation failed: {output.decode('utf-8', errors='replace')[-2000:]}")
        issues = validate_asset_file(output_path, "audio/wav")
        if issues:
            raise RuntimeError(f"Stable Audio output failed validation: {'; '.join(issues)}")
        contents = output_path.read_bytes()
        output_path.unlink(missing_ok=True)
        result = self._commit(
            name,
            "audio",
            f"{name}.wav",
            "audio/wav",
            contents,
            {
                "format": "WAV PCM16",
                "source": "local-stable-audio-open",
                "prompt": params["prompt"],
                "duration_seconds": params.get("duration", 4),
                "model": model.name,
            },
        )
        result["route"] = "local-stable-audio"
        result["device"] = "GPU when available; CPU fallback otherwise"
        return result

    async def _audacity(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        executable = find_audacity()
        if not executable:
            raise RuntimeError(
                "Audacity is not installed or not on PATH. Use the built-in audio.normalize task as a local fallback."
            )
        record = self.store.get_asset(params["asset_id"])
        if not record:
            raise ValueError("Audacity source audio asset was not found.")
        source = Path(record["path"]).resolve()
        if source.suffix.lower() != ".wav":
            raise ValueError("Audacity automation currently accepts WAV source assets.")
        with wave.open(str(source), "rb") as audio:
            duration = audio.getnframes() / audio.getframerate()
        start = params.get("start", 0)
        end = min(params.get("end", duration), duration)
        if start >= duration or end > duration or start >= end:
            raise ValueError(f"Audio selection must satisfy 0 <= start < end <= {duration:.3f} seconds.")
        output_path = self.root / "tmp" / f"audacity_{uuid.uuid4().hex}.wav"
        script = Path(__file__).with_name("audacity_process.py").resolve()
        await report(
            0.1,
            "Sending bounded import, trim, normalize, and export commands over Audacity's local script pipe.",
        )
        process = await asyncio.create_subprocess_exec(
            os.sys.executable,
            str(script),
            str(source),
            str(output_path),
            str(start),
            str(end),
            str(params.get("peak", 0.9)),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=120)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            output_path.unlink(missing_ok=True)
            raise TimeoutError("Audacity scripting operation exceeded its two-minute limit.")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            output_path.unlink(missing_ok=True)
            raise
        if process.returncode or not output_path.is_file():
            detail = output.decode("utf-8", errors="replace")[-2000:]
            output_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"Audacity processing failed. Ensure it is running with mod-script-pipe enabled. {detail}"
            )
        issues = validate_asset_file(output_path, "audio/wav")
        if issues:
            output_path.unlink(missing_ok=True)
            raise RuntimeError(f"Audacity output failed validation: {'; '.join(issues)}")
        result = self._commit(
            name,
            "audio",
            f"{name}.wav",
            "audio/wav",
            output_path.read_bytes(),
            {
                "format": "WAV",
                "source": "audacity-script-pipe",
                "source_asset": record["id"],
                "selection_seconds": [start, end],
                "normalized_peak": params.get("peak", 0.9),
            },
        )
        output_path.unlink(missing_ok=True)
        result["route"] = "local-audacity"
        return result

    async def _blender(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        export_format = params.get("format", "glb")
        formats = ("glb", "fbx") if export_format == "both" else (export_format,)
        recovered_assets = []
        for extension in formats:
            media_type = "model/gltf-binary" if extension == "glb" else "application/octet-stream"
            recovered = self._reuse_output(
                name,
                "mesh",
                f"{name}.{extension}",
                media_type,
            )
            if recovered is None:
                recovered_assets = []
                break
            recovered_assets.append(recovered["asset"])
        if recovered_assets:
            return {
                "route": "recovered-local-output",
                "assets": recovered_assets,
                "asset": recovered_assets[0],
                "formats": [extension.upper() for extension in formats],
                "validation": {"valid": True, "issues": []},
            }
        blender = find_blender()
        if not blender:
            raise RuntimeError("Blender is not installed; this task cannot produce its requested Blender model.")
        output_dir = self.root / "tmp"
        output_dir.mkdir(parents=True, exist_ok=True)
        output_base = output_dir / f"{hashlib.sha256(name.encode()).hexdigest()[:8]}_{uuid.uuid4().hex}"
        script = Path(__file__).with_name("blender_generate.py").resolve()
        shape = params.get("shape", "cube")
        await report(0, f"Launching Blender to build {shape}; progress is unavailable until export completes.")
        process = await asyncio.create_subprocess_exec(
            str(blender), "--background", "--factory-startup", "--python-exit-code", "1",
            "--python", str(script),
            "--", shape, str(params.get("size", 2)), export_format, str(output_base),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout=120)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            raise TimeoutError("Blender export exceeded its 120-second limit.")
        except asyncio.CancelledError:
            process.kill()
            await process.wait()
            raise
        output_files = [output_base.with_suffix(f".{extension}") for extension in formats]
        if process.returncode != 0 or any(not path.is_file() for path in output_files):
            message = output.decode("utf-8", errors="replace")[-2000:]
            for path in output_files:
                path.unlink(missing_ok=True)
            raise RuntimeError(f"Blender export failed: {message}")
        validated_outputs = []
        try:
            for output_file in output_files:
                issues = validate_asset_file(output_file, "model/gltf-binary" if output_file.suffix == ".glb" else "application/octet-stream")
                if issues:
                    raise RuntimeError(
                        f"Blender produced an invalid {output_file.suffix[1:].upper()}: {'; '.join(issues)}"
                    )
                validated_outputs.append(output_file.read_bytes())
            assets = []
            for output_file, contents in zip(output_files, validated_outputs):
                media_type = "model/gltf-binary" if output_file.suffix == ".glb" else "application/octet-stream"
                committed = self._commit(
                    f"{name}_{output_file.suffix[1:]}",
                    "mesh",
                    f"{name}{output_file.suffix}",
                    media_type,
                    contents,
                    {
                        "format": output_file.suffix[1:].upper(),
                        "blender": str(blender),
                        "shape": shape,
                        "size": params.get("size", 2),
                        "uv_unwrapped": True,
                        "materials": shape in {"electric_bike", "scooter"},
                    },
                )
                assets.append(committed["asset"])
        finally:
            for output_file in output_files:
                output_file.unlink(missing_ok=True)
        return {
            "route": "local-blender",
            "assets": assets,
            "asset": assets[0],
            "formats": [path.suffix[1:].upper() for path in output_files],
            "validation": {"valid": True, "issues": []},
        }

    async def _blender_asset(self, name: str, params: dict[str, Any], report: Progress) -> dict[str, Any]:
        blender = find_blender()
        if not blender:
            raise RuntimeError("Blender is not installed; this profile-driven asset requires Blender.")

        export_format = params.get("format", "glb")
        formats = ("glb", "fbx") if export_format == "both" else (export_format,)
        output_dir = self.root / "tmp"
        output_dir.mkdir(parents=True, exist_ok=True)
        output_base = output_dir / f"asset_{uuid.uuid4().hex}"
        spec_path = output_base.with_suffix(".json")
        report_path = output_base.with_name(f"{output_base.name}_quality.json")
        preview_path = output_base.with_name(f"{output_base.name}_preview.png")
        spec = {
            "name": name,
            "profile": params.get("profile", "modern_house"),
            "style": params.get("style", "modern"),
            "width": params.get("width"),
            "height": params.get("height"),
            "depth": params.get("depth"),
            "floors": params.get("floors"),
            "seed": params.get("seed", 7),
            "features": params.get("features", []),
        }
        script = Path(__file__).with_name("blender_asset_generate.py").resolve()
        output_files = [output_base.with_suffix(f".{extension}") for extension in formats]
        await report(
            0,
            f"Blender is building the trusted {spec['profile']} template; progress is unavailable until export completes.",
        )
        try:
            spec_path.write_text(json.dumps(spec, ensure_ascii=True), encoding="utf-8")
            process = await asyncio.create_subprocess_exec(
                str(blender),
                "--background",
                "--factory-startup",
                "--python-exit-code",
                "1",
                "--python",
                str(script),
                "--",
                str(spec_path),
                str(output_base),
                export_format,
                str(report_path),
                str(preview_path),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            try:
                output, _ = await asyncio.wait_for(process.communicate(), timeout=180)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
                raise TimeoutError("Blender asset generation exceeded its 180-second limit.")
            except asyncio.CancelledError:
                process.kill()
                await process.wait()
                raise

            if process.returncode != 0 or any(not path.is_file() for path in output_files):
                message = output.decode("utf-8", errors="replace")[-2000:]
                raise RuntimeError(f"Blender asset generation failed: {message}")
            if not report_path.is_file() or not preview_path.is_file():
                raise RuntimeError("Blender did not produce its quality report and visual preview.")
            quality = json.loads(report_path.read_text(encoding="utf-8"))
            if not isinstance(quality, dict) or quality.get("valid") is not True:
                raise RuntimeError("Blender quality inspection rejected the generated asset.")

            preview_issues = validate_asset_file(preview_path, "image/png")
            if preview_issues:
                raise RuntimeError(f"Blender preview failed validation: {'; '.join(preview_issues)}")
            preview_contents = preview_path.read_bytes()
            if len(preview_contents) > 4 * 1024 * 1024:
                raise RuntimeError("Blender preview exceeds the 4 MiB limit.")
            preview_result = self._commit(
                f"{name}_preview",
                "image",
                f"{name}_preview.png",
                "image/png",
                preview_contents,
                {
                    "source": "local-blender-preview",
                    "profile": spec["profile"],
                    "style": spec["style"],
                    "dimensions": quality["dimensions"],
                },
            )
            preview_asset = preview_result["asset"]

            assets = []
            for output_file in output_files:
                media_type = (
                    "model/gltf-binary"
                    if output_file.suffix == ".glb"
                    else "application/octet-stream"
                )
                issues = validate_asset_file(output_file, media_type)
                if issues:
                    raise RuntimeError(
                        f"Blender produced an invalid {output_file.suffix[1:].upper()}: {'; '.join(issues)}"
                    )
                if output_file.stat().st_size > MAX_IMPORT_BYTES:
                    raise RuntimeError("Generated model exceeds the 20 MiB local import limit.")
                committed = self._commit(
                    f"{name}_{output_file.suffix[1:]}",
                    "mesh",
                    f"{name}{output_file.suffix}",
                    media_type,
                    output_file.read_bytes(),
                    {
                        "format": output_file.suffix[1:].upper(),
                        "source": "local-blender-profile",
                        "profile": spec["profile"],
                        "style": spec["style"],
                        "dimensions": quality["dimensions"],
                        "floors": quality["floors"],
                        "mesh_count": quality["mesh_count"],
                        "vertex_count": quality["vertex_count"],
                        "face_count": quality["face_count"],
                        "materials": quality["materials"],
                        "quality_report": quality,
                        "preview_asset_id": preview_asset["id"],
                    },
                )
                assets.append(committed["asset"])
            await report(1, "Blender output passed file and geometry checks and is stored locally for review.")
            return {
                "route": "local-blender-profile",
                "assets": assets,
                "asset": assets[0],
                "formats": [extension.upper() for extension in formats],
                "quality_report": quality,
                "preview_asset": preview_asset,
                "validation": {"valid": True, "issues": []},
                "approval_required_before_studio_import_or_upload": True,
            }
        finally:
            spec_path.unlink(missing_ok=True)
            report_path.unlink(missing_ok=True)
            preview_path.unlink(missing_ok=True)
            for output_file in output_files:
                output_file.unlink(missing_ok=True)

    async def _orchestrate_city(self, task: TaskCreate, report: Progress) -> dict[str, Any]:
        grid = task.parameters.get("grid", 3)
        spacing = task.parameters.get("spacing", 16)
        resolution = task.parameters.get("resolution", 128)
        artifacts = []
        stages = [
            TaskCreate(kind="mesh.city", name=f"{task.name}_world", parameters={"grid": grid, "spacing": spacing}),
            TaskCreate(kind="mesh.cube", name=f"{task.name}_landmark", parameters={"size": 6}),
            TaskCreate(kind="texture.pbr", name=f"{task.name}_graphics", parameters={"resolution": resolution, "seed": 17}),
            TaskCreate(kind="luau.module", name=f"{task.name}_gameplay", parameters={"template": "gameplay"}),
            TaskCreate(kind="audio.tone", name=f"{task.name}_audio", parameters={"frequency": 220, "duration": 1.5, "volume": 0.08}),
        ]
        names = ["world-ai", "3d-ai", "graphics-ai", "scripting-ai", "audio-ai"]
        for index, (agent, stage) in enumerate(zip(names, stages)):
            await report((index + 1) / 7, f"{agent} generating {stage.kind}.")
            result = await self.execute(stage, report)
            artifacts.extend(result.get("assets", [result["asset"]] if result.get("asset") else []))
        await report(0.75, "qa-ai validating artifacts from the preceding specialists.")
        qa_input = TaskCreate(kind="qa.static", name=f"{task.name}_qa", parameters={"asset_ids": [asset["id"] for asset in artifacts]})
        qa = await self.execute(qa_input, report)
        await report(0.9, "optimization-ai collecting local resource and asset-size metrics.")
        profile = await self.execute(TaskCreate(kind="performance.report", name=f"{task.name}_profile"), report)
        return {
            "route": "agent-orchestration",
            "agents": names + ["qa-ai", "optimization-ai"],
            "artifacts": artifacts,
            "qa": qa,
            "performance": profile,
            "runtime_verified": False,
            "message": "Generated local assets were statically validated; no Roblox game was executed.",
        }

    def _commit(
        self,
        name: str,
        kind: str,
        filename: str,
        media_type: str,
        contents: bytes,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        if len(contents) > MAX_IMPORT_BYTES:
            raise ValueError(f"Generated output exceeds the {MAX_IMPORT_BYTES // (1024 * 1024)} MiB size limit.")
        generation_id = ACTIVE_GENERATION_ID.get()
        output_key = canonical_hash({"name": name, "kind": kind, "filename": filename})
        existing = self._reuse_output(name, kind, filename, media_type)
        if existing:
            return existing
        asset = self.store.create_asset(name, kind, filename, media_type, contents, metadata)
        if generation_id:
            self.store.record_generation_output(generation_id, output_key, asset["id"])
        issues = validate_asset_file(Path(asset["path"]), media_type)
        return {"route": "procedural", "asset": {key: value for key, value in asset.items() if key != "path"},
                "validation": {"valid": not issues, "issues": issues}}

    def _reuse_output(
        self, name: str, kind: str, filename: str, media_type: str
    ) -> dict[str, Any] | None:
        generation_id = ACTIVE_GENERATION_ID.get()
        if not generation_id:
            return None
        output_key = canonical_hash({"name": name, "kind": kind, "filename": filename})
        existing = self.store.generation_output(generation_id, output_key)
        if not existing:
            return None
        path = Path(existing["path"])
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != existing["sha256"]:
            return None
        issues = validate_asset_file(path, media_type)
        if issues:
            return None
        return {
            "route": "recovered-local-output",
            "asset": {key: value for key, value in existing.items() if key != "path"},
            "validation": {"valid": True, "issues": []},
        }

    @staticmethod
    def _world_result(
        area: dict[str, Any],
        blueprint: dict[str, Any],
        blockout_asset: dict[str, Any],
        blueprint_asset: dict[str, Any],
        blockout_counts: dict[str, int],
    ) -> dict[str, Any]:
        clean_blockout = {key: value for key, value in blockout_asset.items() if key != "path"}
        clean_blueprint = {key: value for key, value in blueprint_asset.items() if key != "path"}
        return {
            "route": "deterministic-world-planner",
            "status": "planned",
            "area": {
                "area_key": area["area_key"],
                "name": area["name"],
                "theme": area["theme"],
                "status": area["status"],
                "blueprint_asset_id": area["blueprint_asset_id"],
                "blockout_asset_id": area["blockout_asset_id"],
            },
            "blueprint": blueprint,
            "assets": [clean_blockout, clean_blueprint],
            "asset": clean_blueprint,
            "blockout": {
                "asset": clean_blockout,
                "validation": {"valid": True, "issues": []},
                "components": blockout_counts,
            },
            "validation": blueprint["validation"],
            "message": (
                "A deterministic, connected world blueprint and low-detail OBJ blockout were saved. "
                "The blockout is not production art and has not been imported into Roblox Studio."
            ),
        }
