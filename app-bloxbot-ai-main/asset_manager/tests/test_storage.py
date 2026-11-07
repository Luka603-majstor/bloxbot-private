import tempfile
import unittest
from pathlib import Path

from asset_manager.storage import AssetStore, canonical_hash


class AssetStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.store = AssetStore(Path(self.temporary.name))

    def tearDown(self) -> None:
        self.store.close()
        self.temporary.cleanup()

    def test_asset_versions_and_duplicate_detection(self) -> None:
        first = self.store.create_asset(
            "City", "mesh", "city.obj", "text/plain", b"first",
            {"format": "OBJ"},
        )
        second = self.store.create_asset(
            "City", "mesh", "city.obj", "text/plain", b"second",
            {"format": "OBJ"},
        )
        duplicate = self.store.create_asset(
            "Imported copy", "mesh", "copy.obj", "text/plain", b"first",
            {"format": "OBJ"},
        )
        self.assertEqual(first["version"], 1)
        self.assertEqual(second["version"], 2)
        self.assertEqual(len(self.store.asset_history(first["id"])), 2)
        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(duplicate["id"], first["id"])

    def test_asset_names_cannot_escape_storage(self) -> None:
        with self.assertRaises(ValueError):
            self.store.create_asset(
                "..", "mesh", "mesh.obj", "text/plain", b"data", {},
            )

    def test_restart_recovers_incomplete_tasks_as_interrupted_with_request(self) -> None:
        request = {
            "kind": "mesh.cube",
            "name": "Cube",
            "parameters": {"size": 2},
            "priority": 0,
            "depends_on": [],
        }
        self.store.create_task("a" * 32, "mesh.cube", "Cube", "hash", request=request)
        self.store.update_task("a" * 32, status="running")
        self.store.checkpoint_task("a" * 32, progress=0.4, message="Building mesh")
        self.store.update_task("a" * 32, status="running")
        database = self.store.database_path
        self.store.close()
        self.store = AssetStore(Path(self.temporary.name))
        recovered = self.store.get_task("a" * 32)
        self.assertIsNotNone(recovered)
        self.assertEqual(recovered["status"], "interrupted")
        self.assertEqual(
            recovered["checkpoint"]["message"],
            "Interrupted by service restart; earlier saved progress is retained.",
        )
        self.assertTrue(recovered["resumable"])
        self.assertTrue(database.exists())

    def test_restart_marks_interrupted_world_area_as_failed(self) -> None:
        task_id = "b" * 32
        self.store.create_task(task_id, "world.plan", "North Quarter", "world-plan")
        self.store.reserve_world_area("north-quarter", task_id, "North Quarter", "european_residential")
        database = self.store.database_path
        self.store.close()
        self.store = AssetStore(Path(self.temporary.name))
        recovered = self.store.get_world_area("north-quarter")
        self.assertTrue(database.exists())
        self.assertIsNotNone(recovered)
        self.assertEqual(recovered["status"], "failed")
        self.assertIn("Service stopped", recovered["error"])

    def test_corrupt_latest_checkpoint_falls_back_to_last_intact_checkpoint(self) -> None:
        task_id = "9" * 32
        self.store.create_task(
            task_id,
            "mesh.cube",
            "Recoverable cube",
            "cache",
            request={
                "kind": "mesh.cube",
                "name": "Recoverable cube",
                "parameters": {},
                "priority": 0,
                "depends_on": [],
            },
        )
        self.store.checkpoint_task(task_id, progress=0.25, message="First durable step")
        self.store.checkpoint_task(task_id, progress=0.5, message="Second durable step")
        with self.store.connection:
            self.store.connection.execute(
                "UPDATE task_checkpoints SET sha256='invalid' WHERE task_id=? AND sequence=3",
                (task_id,),
            )

        recovered = self.store.get_task(task_id)
        self.assertEqual(recovered["checkpoint"]["message"], "First durable step")
        self.assertTrue(recovered["resumable"])
        self.assertFalse(recovered["checkpoints"][-1]["valid"])

    def test_generation_output_reference_is_persistent(self) -> None:
        task_id = "8" * 32
        self.store.create_task(task_id, "mesh.cube", "Cube", "cache")
        asset = self.store.create_asset("Cube", "mesh", "cube.obj", "text/plain", b"mesh", {})
        self.store.record_generation_output(task_id, canonical_hash({"cube": 1}), asset["id"])
        self.assertEqual(
            self.store.generation_output(task_id, canonical_hash({"cube": 1}))["id"],
            asset["id"],
        )

    def test_asset_is_rebuilt_when_a_recorded_output_file_is_missing(self) -> None:
        first = self.store.create_asset("Interrupted", "mesh", "mesh.obj", "text/plain", b"mesh", {})
        Path(first["path"]).unlink()

        recovered = self.store.create_asset("Interrupted", "mesh", "mesh.obj", "text/plain", b"mesh", {})

        self.assertEqual(recovered["id"], first["id"])
        self.assertEqual(recovered["version"], 2)
        self.assertTrue(Path(recovered["path"]).is_file())

    def test_failed_world_area_can_be_retried_without_replacing_planned_areas(self) -> None:
        first_task = "c" * 32
        retry_task = "d" * 32
        self.store.create_task(first_task, "world.plan", "Market Quarter", "first")
        self.store.create_task(retry_task, "world.plan", "Market Quarter", "retry")
        self.store.reserve_world_area("market-quarter", first_task, "Market Quarter", "village")
        self.store.fail_world_area("market-quarter", first_task, "failed", "Controlled failure")
        retry = self.store.reserve_world_area(
            "market-quarter", retry_task, "Market Quarter", "village"
        )
        self.assertEqual(retry["status"], "planning")
        self.assertEqual(retry["task_id"], retry_task)

        self.store.complete_world_area(
            "market-quarter",
            retry_task,
            "e" * 32,
            "f" * 32,
            {"status": "planned"},
        )
        with self.assertRaisesRegex(ValueError, "Planned areas are not overwritten"):
            self.store.reserve_world_area(
                "market-quarter", "a" * 32, "Market Quarter", "village"
            )


if __name__ == "__main__":
    unittest.main()
