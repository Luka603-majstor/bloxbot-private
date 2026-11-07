import asyncio
import json
import subprocess
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from asset_manager.models import TaskCreate
from asset_manager.pipelines import (
    PipelineExecutor,
    _box_mesh,
    _generate_tone,
    _normalize_wav,
    find_blender,
    png_bytes,
    validate_asset_file,
    validate_luau,
)
from asset_manager.storage import AssetStore


class PipelineTests(unittest.TestCase):
    def test_procedural_mesh_and_texture_pass_format_validation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            mesh = root / "cube.obj"
            mesh.write_bytes(_box_mesh([(0, 0, 0, 2, 2, 2)]))
            self.assertEqual(validate_asset_file(mesh, "text/plain"), [])

            texture = root / "texture.png"
            texture.write_bytes(png_bytes(32, 32, lambda x, y: (x, y, 128)))
            self.assertEqual(validate_asset_file(texture, "image/png"), [])

    def test_audio_generation_and_normalization_are_valid_wav(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory) / "tone.wav"
            audio.write_bytes(_generate_tone(440, 0.2, 0.15))
            self.assertEqual(validate_asset_file(audio, "audio/wav"), [])
            normalized = Path(directory) / "normalized.wav"
            normalized.write_bytes(_normalize_wav(audio.read_bytes(), 0.8))
            self.assertEqual(validate_asset_file(normalized, "audio/wav"), [])

    def test_luau_static_checks_detect_unbalanced_delimiters_and_risky_dynamic_code(self) -> None:
        findings = validate_luau('local x = (1\nloadstring("bad")')
        self.assertTrue(any("Unclosed" in finding for finding in findings))
        self.assertTrue(any("loadstring" in finding for finding in findings))
        self.assertEqual(validate_luau('local text = ")" -- (\nreturn text\n'), [])


class OptionalIntegrationFallbackTests(unittest.IsolatedAsyncioTestCase):
    async def test_blender_electric_bike_exports_validated_glb_and_fbx(self) -> None:
        if find_blender() is None:
            self.skipTest("Blender is not installed.")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = AssetStore(root)
            try:
                result = await PipelineExecutor(store, root).execute(
                    TaskCreate(
                        kind="blender.mesh",
                        name="Electric bike",
                        parameters={"shape": "electric_bike", "size": 2.7, "format": "both"},
                    ),
                    _noop_progress,
                )
                self.assertEqual(result["route"], "local-blender")
                self.assertEqual(result["formats"], ["GLB", "FBX"])
                self.assertEqual(len(result["assets"]), 2)
                self.assertTrue(result["validation"]["valid"])
                glb_record = store.get_asset(result["assets"][0]["id"])
                self.assertIsNotNone(glb_record)
                glb_contents = Path(glb_record["path"]).read_bytes()
                json_length = struct.unpack("<I", glb_contents[12:16])[0]
                gltf = json.loads(glb_contents[20 : 20 + json_length])
                self.assertTrue(any("Battery" in mesh["name"] for mesh in gltf["meshes"]))
                self.assertTrue(gltf["materials"])
                self.assertTrue(
                    any(
                        "TEXCOORD_0" in primitive["attributes"]
                        for mesh in gltf["meshes"]
                        for primitive in mesh["primitives"]
                    )
                )
                for asset in result["assets"]:
                    record = store.get_asset(asset["id"])
                    self.assertIsNotNone(record)
                    self.assertEqual(
                        validate_asset_file(Path(record["path"]), record["media_type"]),
                        [],
                    )
            finally:
                store.close()

    async def test_blender_scooter_exports_validated_glb(self) -> None:
        if find_blender() is None:
            self.skipTest("Blender is not installed.")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = AssetStore(root)
            try:
                result = await PipelineExecutor(store, root).execute(
                    TaskCreate(
                        kind="blender.mesh",
                        name="Electric scooter",
                        parameters={"shape": "scooter", "size": 2, "format": "glb"},
                    ),
                    _noop_progress,
                )
                self.assertEqual(result["route"], "local-blender")
                self.assertEqual(result["formats"], ["GLB"])
                self.assertTrue(result["validation"]["valid"])
            finally:
                store.close()

    def test_blender_postprocess_embeds_triposr_texture_in_glb(self) -> None:
        blender = find_blender()
        if blender is None:
            self.skipTest("Blender is not installed.")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            mesh = root / "mesh.obj"
            texture = root / "texture.png"
            output = root / "mesh.glb"
            mesh.write_bytes(_box_mesh([(0, 0, 0, 2, 2, 2)]))
            texture.write_bytes(png_bytes(32, 32, lambda x, y: (x, y, 128)))
            script = Path(__file__).parents[1] / "blender_postprocess.py"
            process = subprocess.run(
                [
                    str(blender),
                    "--background",
                    "--python-exit-code",
                    "1",
                    "--python",
                    str(script),
                    "--",
                    str(mesh),
                    str(output),
                    str(texture),
                ],
                capture_output=True,
                timeout=120,
                check=False,
            )
            self.assertEqual(process.returncode, 0, process.stdout.decode(errors="replace")[-2000:])
            self.assertEqual(validate_asset_file(output, "model/gltf-binary"), [])
            contents = output.read_bytes()
            json_length = struct.unpack("<I", contents[12:16])[0]
            gltf = json.loads(contents[20 : 20 + json_length])
            self.assertTrue(gltf.get("images"))
            self.assertTrue(gltf["materials"][0]["pbrMetallicRoughness"].get("baseColorTexture"))

    async def test_installed_blender_exports_a_validated_glb(self) -> None:
        if find_blender() is None:
            self.skipTest("Blender is not installed.")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = AssetStore(root)
            try:
                result = await PipelineExecutor(store, root).execute(
                    TaskCreate(kind="blender.mesh", name="Blender smoke", parameters={"shape": "cube", "size": 2}),
                    _noop_progress,
                )
                self.assertEqual(result["route"], "local-blender")
                self.assertEqual(result["asset"]["metadata"]["format"], "GLB")
                self.assertTrue(result["validation"]["valid"])
            finally:
                store.close()

    async def test_missing_blender_falls_back_to_validated_procedural_obj(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = AssetStore(root)
            try:
                executor = PipelineExecutor(store, root)
                with patch("asset_manager.pipelines.find_blender", return_value=None):
                    result = await executor.execute(
                        TaskCreate(kind="blender.mesh", name="Fallback", parameters={"shape": "cube"}),
                        _noop_progress,
                    )
                self.assertEqual(result["route"], "procedural-fallback")
                self.assertTrue(result["validation"]["valid"])
                self.assertTrue(Path(store.get_asset(result["asset"]["id"])["path"]).exists())
            finally:
                store.close()

    async def test_missing_comfyui_falls_back_to_generated_pbr_maps(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = AssetStore(root)
            try:
                executor = PipelineExecutor(store, root)
                with patch(
                    "asset_manager.pipelines._run_comfy",
                    side_effect=httpx.ConnectError("unavailable"),
                ):
                    result = await executor.execute(
                        TaskCreate(kind="comfy.generate", name="Fallback", parameters={"workflow": {"1": {}}}),
                        _noop_progress,
                    )
                self.assertEqual(result["route"], "procedural-fallback")
                self.assertEqual(result["map_count"], 4)
                self.assertTrue(all(asset["size_bytes"] > 0 for asset in result["assets"]))
            finally:
                store.close()


async def _noop_progress(_progress: float, _message: str) -> None:
    return None


if __name__ == "__main__":
    unittest.main()
