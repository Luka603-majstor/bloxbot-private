import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from asset_manager import audacity_process
from asset_manager.models import AgentTaskCreate, TaskCreate
from asset_manager.pipelines import find_stable_audio, find_triposr


class LocalIntegrationTests(unittest.TestCase):
    def test_triposr_detection_requires_local_script_and_both_weight_files(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            checkout = root / "checkout"
            model = root / "model"
            checkout.mkdir()
            model.mkdir()
            (checkout / "run.py").write_text("", encoding="utf-8")
            (model / "config.yaml").write_text("", encoding="utf-8")
            with patch.dict(
                os.environ,
                {"BLOXBOT_TRIPOSR_DIR": str(checkout), "BLOXBOT_TRIPOSR_MODEL": str(model)},
            ):
                self.assertEqual(find_triposr(), (None, model.resolve()))
                (model / "model.ckpt").write_bytes(b"local weights")
                script, detected_model = find_triposr()
                self.assertEqual(script, (checkout / "run.py").resolve())
                self.assertEqual(detected_model, model.resolve())

    def test_dependency_ids_are_unique_and_validated(self) -> None:
        task_id = "a" * 32
        with self.assertRaises(ValueError):
            AgentTaskCreate(name="Example", depends_on=[task_id, task_id])
        with self.assertRaises(ValueError):
            TaskCreate(kind="mesh.cube", name="Example", depends_on=["not-an-id"])

    def test_stable_audio_detection_requires_local_diffusers_weights(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory)
            (model / "model_index.json").write_text("{}", encoding="utf-8")
            (model / "model.safetensors").write_bytes(b"local weights")
            with (
                patch.dict(os.environ, {"BLOXBOT_STABLE_AUDIO_MODEL": str(model)}),
                patch(
                    "asset_manager.pipelines.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 0),
                ),
            ):
                python, detected_model, reason = find_stable_audio()
            self.assertIsNotNone(python)
            self.assertEqual(detected_model, model.resolve())
            self.assertIsNone(reason)

    def test_audacity_automation_uses_bounded_command_sequence_and_exports(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source file.wav"
            output = root / "output file.wav"
            source.write_bytes(b"source")
            commands = []

            class FakePipe:
                def command(self, command: str) -> str:
                    commands.append(command)
                    if command.startswith("Export2:"):
                        output.write_bytes(b"processed")
                    return "BatchCommand finished: OK"

                def close(self) -> None:
                    commands.append("CLOSE")

            with (
                patch.object(audacity_process, "AudacityPipe", FakePipe),
                patch(
                    "sys.argv",
                    [
                        "audacity_process.py",
                        str(source),
                        str(output),
                        "0",
                        "0.5",
                        "0.8",
                    ],
                ),
            ):
                audacity_process.main()

            self.assertTrue(output.is_file())
            self.assertEqual(
                [command.split(":", 1)[0] for command in commands],
                ["New", "Import2", "Select", "Trim", "SelectAll", "Normalize", "Export2", "RemoveTracks", "CLOSE"],
            )


if __name__ == "__main__":
    unittest.main()
