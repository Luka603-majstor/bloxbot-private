import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from asset_manager.api import app
from asset_manager.models import TaskCreate
from asset_manager.pipelines import PipelineExecutor, find_blender


class AssetManagerApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.previous_home = os.environ.get("BLOXBOT_ASSET_HOME")
        self.previous_token = os.environ.get("BLOXBOT_ASSET_TOKEN")
        os.environ["BLOXBOT_ASSET_HOME"] = self.temporary.name
        os.environ["BLOXBOT_ASSET_TOKEN"] = "test-token"
        self.client_context = TestClient(app)
        self.client = self.client_context.__enter__()
        self.headers = {"X-BloxBot-Token": "test-token"}

    def tearDown(self) -> None:
        self.client_context.__exit__(None, None, None)
        if self.previous_home is None:
            os.environ.pop("BLOXBOT_ASSET_HOME", None)
        else:
            os.environ["BLOXBOT_ASSET_HOME"] = self.previous_home
        if self.previous_token is None:
            os.environ.pop("BLOXBOT_ASSET_TOKEN", None)
        else:
            os.environ["BLOXBOT_ASSET_TOKEN"] = self.previous_token
        self.temporary.cleanup()

    def wait_for_task(self, task_id: str, timeout: float = 90) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            task = self.client.get(f"/api/v1/tasks/{task_id}", headers=self.headers).json()
            if task["status"] in {"completed", "failed", "cancelled", "interrupted"}:
                return task
            time.sleep(0.05)
        return self.client.get(f"/api/v1/tasks/{task_id}", headers=self.headers).json()

    def test_loopback_api_auth_and_free_only_schema(self) -> None:
        self.assertEqual(self.client.get("/health").json()["status"], "ok")
        self.assertEqual(self.client.get("/api/v1/system").status_code, 401)
        self.assertEqual(
            self.client.post(
                "/api/v1/tasks",
                headers=self.headers,
                json={
                    "kind": "mesh.cube",
                    "name": "Cube",
                    "provider": "openai",
                    "parameters": {},
                },
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/agents/audio-ai/tasks",
                headers=self.headers,
                json={"name": "Bad", "input": {"provider": "openai"}},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/agents/audio-ai/tasks",
                headers=self.headers,
                json={"name": "Bad template", "input": {"template": "arbitrary"}},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/agents/3d-ai/tasks",
                headers=self.headers,
                json={"name": "Bad Blender profile", "input": {"profile": "run_python"}},
            ).status_code,
            422,
        )
        for parameters in (
            {"shape": "motorcycle", "format": "glb"},
            {"shape": "scooter", "format": "obj"},
        ):
            self.assertEqual(
                self.client.post(
                    "/api/v1/tasks",
                    headers=self.headers,
                    json={"kind": "blender.mesh", "name": "Invalid Blender task", "parameters": parameters},
                ).status_code,
                422,
            )

    def test_task_creation_asset_import_and_version_history(self) -> None:
        response = self.client.post(
            "/api/v1/tasks",
            headers=self.headers,
            json={"kind": "mesh.cube", "name": "Generated cube", "parameters": {"size": 2}},
        )
        self.assertEqual(response.status_code, 200, response.text)
        task_id = response.json()["id"]
        task = self.wait_for_task(task_id)
        self.assertEqual(task["status"], "completed", task["error"])
        asset = task["result"]["asset"]
        self.assertTrue(task["result"]["validation"]["valid"])
        self.assertEqual(
            len(self.client.get(f"/api/v1/assets/{asset['id']}/history", headers=self.headers).json()),
            1,
        )
        cached = self.client.post(
            "/api/v1/tasks",
            headers=self.headers,
            json={"kind": "mesh.cube", "name": "Same cube", "parameters": {"size": 2}},
        )
        self.assertEqual(cached.status_code, 200)
        self.assertEqual(cached.json()["status"], "completed")
        self.assertEqual(cached.json()["route"], "cache")
        self.assertGreaterEqual(
            self.client.get("/api/v1/system", headers=self.headers).json()["cache"]["cache_hits"],
            1,
        )
        imported = self.client.post(
            "/api/v1/assets/import?name=Imported&kind=mesh",
            headers=self.headers,
            files={"file": ("valid.obj", b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "text/plain")},
        )
        self.assertEqual(imported.status_code, 200, imported.text)
        self.assertTrue(imported.json()["validation"]["valid"])
        history = self.client.get(f"/api/v1/assets/{imported.json()['id']}/history", headers=self.headers)
        self.assertEqual(history.status_code, 200)

    def test_recovery_requires_user_action_restores_dependencies_and_reuses_outputs(self) -> None:
        store = app.state.store
        parent_id = "1" * 32
        child_id = "2" * 32
        parent_request = TaskCreate(kind="mesh.cube", name="Recovered base", parameters={"size": 2})
        child_request = TaskCreate(kind="mesh.cube", name="Recovered child", parameters={"size": 3})
        store.create_task(
            parent_id,
            parent_request.kind,
            parent_request.name,
            "parent-cache",
            request=parent_request.model_dump(mode="json"),
        )
        store.create_task(
            child_id,
            child_request.kind,
            child_request.name,
            "child-cache",
            depends_on=[parent_id],
            request=child_request.model_dump(mode="json"),
        )
        for task_id in (parent_id, child_id):
            store.update_task(task_id, status="running")
        store.checkpoint_task(parent_id, progress=0.35, message="Base mesh checkpoint")
        store.checkpoint_task(child_id, progress=0.2, message="Child mesh checkpoint")
        store.interrupt_active_tasks("Simulated process termination.")

        recoverable = self.client.get("/api/v1/tasks/recoverable", headers=self.headers)
        self.assertEqual(recoverable.status_code, 200, recoverable.text)
        self.assertEqual({task["id"] for task in recoverable.json()}, {parent_id, child_id})
        self.assertEqual(store.get_task(child_id)["status"], "interrupted")

        async def no_progress(_progress: float, _message: str) -> None:
            return None

        executor = PipelineExecutor(store, Path(self.temporary.name))
        existing_output = asyncio.run(
            executor.execute(
                parent_request.model_copy(
                    update={"parameters": {**parent_request.parameters, "_generation_id": parent_id}}
                ),
                no_progress,
            )
        )
        asset_count = len(store.list_assets())

        resumed = self.client.post(f"/api/v1/tasks/{child_id}/resume", headers=self.headers)
        self.assertEqual(resumed.status_code, 200, resumed.text)
        completed_child = self.wait_for_task(child_id)
        self.assertEqual(completed_child["status"], "completed", completed_child.get("error"))
        completed_parent = self.wait_for_task(parent_id)
        self.assertEqual(completed_parent["status"], "completed", completed_parent.get("error"))
        self.assertEqual(len(store.list_assets()), asset_count + 1)
        self.assertEqual(
            completed_parent["result"]["asset"]["id"],
            existing_output["asset"]["id"],
        )

    def test_resume_reuses_planned_world_after_task_completion_write_was_interrupted(self) -> None:
        store = app.state.store
        task_id = "3" * 32
        request = TaskCreate(
            kind="world.plan",
            name="Recovery District",
            parameters={"theme": "village", "grid": 2, "spacing": 48, "seed": 19},
        )
        store.create_task(
            task_id,
            request.kind,
            request.name,
            "world-cache",
            request=request.model_dump(mode="json"),
        )
        store.update_task(task_id, status="running")
        store.checkpoint_task(task_id, progress=0.65, message="Saving world plan")
        store.update_task(task_id, status="interrupted", message="Simulated crash after planning")

        async def no_progress(_progress: float, _message: str) -> None:
            return None

        executor = PipelineExecutor(store, Path(self.temporary.name))
        execution_request = request.model_copy(
            update={
                "parameters": {
                    **request.parameters,
                    "_generation_id": task_id,
                    "_world_area_task_id": task_id,
                }
            }
        )
        first_result = asyncio.run(executor.execute(execution_request, no_progress))
        asset_count = len(store.list_assets())

        resumed = self.client.post(f"/api/v1/tasks/{task_id}/resume", headers=self.headers)
        self.assertEqual(resumed.status_code, 200, resumed.text)
        recovered = self.wait_for_task(task_id)
        self.assertEqual(recovered["status"], "completed", recovered.get("error"))
        self.assertEqual(len(store.list_assets()), asset_count)
        self.assertEqual(
            recovered["result"]["area"]["blueprint_asset_id"],
            first_result["area"]["blueprint_asset_id"],
        )

    def test_specialist_task_is_executed_and_recorded(self) -> None:
        prerequisite_response = self.client.post(
            "/api/v1/tasks",
            headers=self.headers,
            json={"kind": "mesh.cube", "name": "Prerequisite", "parameters": {}},
        )
        self.assertEqual(prerequisite_response.status_code, 200, prerequisite_response.text)
        prerequisite_id = prerequisite_response.json()["id"]
        self.assertEqual(self.wait_for_task(prerequisite_id)["status"], "completed")
        response = self.client.post(
            "/api/v1/agents/audio-ai/tasks",
            headers=self.headers,
            json={
                "name": "Click",
                "input": {"frequency": 660, "duration": 0.1},
                "depends_on": [prerequisite_id],
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["depends_on"], [prerequisite_id])
        task_id = response.json()["id"]
        task = self.wait_for_task(task_id)
        self.assertEqual(task["status"], "completed", task["error"])
        self.assertEqual(task["agent_id"], "audio-ai")
        self.assertEqual(task["result"]["asset"]["kind"], "audio")

    def test_world_blueprint_persists_and_duplicate_area_is_not_overwritten(self) -> None:
        response = self.client.post(
            "/api/v1/tasks",
            headers=self.headers,
            json={
                "kind": "world.plan",
                "name": "Old Town North",
                "parameters": {
                    "theme": "european_residential",
                    "grid": 2,
                    "spacing": 48,
                    "seed": 9,
                },
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        result = self.wait_for_task(response.json()["id"])
        self.assertEqual(result["status"], "completed", result["error"])
        self.assertEqual(result["result"]["status"], "planned")
        self.assertTrue(result["result"]["validation"]["valid"])
        self.assertTrue(result["result"]["validation"]["connected_road_network"])
        self.assertTrue(result["result"]["blockout"]["validation"]["valid"])
        self.assertEqual(len(result["result"]["assets"]), 2)

        areas_response = self.client.get("/api/v1/world/areas", headers=self.headers)
        self.assertEqual(areas_response.status_code, 200, areas_response.text)
        areas = areas_response.json()
        self.assertEqual(len(areas), 1)
        self.assertEqual(areas[0]["area_key"], "old-town-north")
        self.assertEqual(areas[0]["status"], "planned")
        self.assertIsNone(areas[0]["blueprint"])
        self.assertEqual(areas[0]["blueprint_asset_id"], result["result"]["asset"]["id"])
        self.assertEqual(
            areas[0]["blockout_asset_id"],
            result["result"]["blockout"]["asset"]["id"],
        )
        details = self.client.get(
            "/api/v1/world/areas/old-town-north", headers=self.headers
        )
        self.assertEqual(details.status_code, 200, details.text)
        self.assertEqual(details.json()["blueprint"]["name"], "Old Town North")

        duplicate = self.client.post(
            "/api/v1/tasks",
            headers=self.headers,
            json={"kind": "world.plan", "name": "old town north", "parameters": {"grid": 3}},
        )
        self.assertEqual(duplicate.status_code, 200, duplicate.text)
        duplicate_result = self.wait_for_task(duplicate.json()["id"])
        self.assertEqual(duplicate_result["status"], "failed")
        self.assertIn("not overwritten or regenerated", duplicate_result["error"])
        self.assertEqual(
            self.client.get("/api/v1/world/areas", headers=self.headers).json()[0]["blueprint_asset_id"],
            result["result"]["asset"]["id"],
        )

    def test_all_twelve_specialists_execute_bounded_tasks(self) -> None:
        agents = self.client.get("/api/v1/agents", headers=self.headers).json()
        self.assertEqual(len(agents), 12)
        for agent in agents:
            response = self.client.post(
                f"/api/v1/agents/{agent['id']}/tasks",
                headers=self.headers,
                json={"name": f"Task {agent['id']}", "input": {}},
            )
            self.assertEqual(response.status_code, 200, response.text)
            task_id = response.json()["id"]
            task = self.wait_for_task(task_id)
            if agent["id"] == "3d-ai" and find_blender() is None:
                self.assertEqual(task["status"], "failed", (agent["id"], task["error"]))
                self.assertIn("requires Blender", task["error"])
            else:
                self.assertEqual(task["status"], "completed", (agent["id"], task["error"]))
            self.assertEqual(task["agent_id"], agent["id"])
            if agent["id"] in {"animation-ai", "vfx-ai", "ui-ai"}:
                asset_id = task["result"]["asset"]["id"]
                asset_response = self.client.get(
                    f"/api/v1/assets/{asset_id}/content",
                    headers=self.headers,
                )
                self.assertEqual(asset_response.status_code, 200, agent["id"])
                source = asset_response.content.decode("utf-8")
                if agent["id"] == "animation-ai":
                    self.assertIn("humanoid.RigType", source)
                    self.assertIn("AnimationId == \"\"", source)
                    self.assertIn("AnimationController", source)
                elif agent["id"] == "vfx-ai":
                    self.assertIn("Debris:AddItem", source)
                    self.assertIn("ParticleEmitter", source)
                    self.assertIn("MAX_ACTIVE_EMITTERS", source)
                    self.assertIn("emitter.Destroying:Once", source)
                    self.assertIn("function VFXLibrary.highlight", source)
                else:
                    self.assertIn("UDim2.fromScale", source)
                    self.assertIn("ViewportSize", source)
                    self.assertIn("UITextSizeConstraint", source)
                    self.assertIn("refusing to replace it", source)
                    self.assertIn("UIListLayout", source)
                    self.assertIn("UIGridLayout", source)

    def test_audio_specialist_can_create_a_reusable_sound_module(self) -> None:
        response = self.client.post(
            "/api/v1/agents/audio-ai/tasks",
            headers=self.headers,
            json={"name": "Scene audio service", "input": {"template": "audio"}},
        )
        self.assertEqual(response.status_code, 200, response.text)
        task = self.wait_for_task(response.json()["id"])
        self.assertEqual(task["status"], "completed", task["error"])
        self.assertEqual(task["kind"], "luau.module")
        source = self.client.get(
            f"/api/v1/assets/{task['result']['asset']['id']}/content",
            headers=self.headers,
        ).content.decode("utf-8")
        self.assertIn("verifiedSoundId", source)
        self.assertIn("SoundGroup", source)
        self.assertIn("RollOffMaxDistance", source)
        self.assertIn("TweenService:Create", source)
        self.assertIn("tween.Completed:Once", source)
        self.assertIn("function AudioService.waitUntilLoaded", source)

    def test_city_orchestration_runs_specialists_qa_and_profiling(self) -> None:
        response = self.client.post(
            "/api/v1/orchestrations/city",
            headers=self.headers,
            json={
                "kind": "orchestration.city",
                "name": "Orchestrated city",
                "parameters": {"grid": 1, "spacing": 8, "resolution": 32},
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        task_id = response.json()["id"]
        task = self.wait_for_task(task_id)
        self.assertEqual(task["status"], "completed", task["error"])
        result = task["result"]
        self.assertIn("qa-ai", result["agents"])
        self.assertIn("optimization-ai", result["agents"])
        self.assertTrue(result["qa"]["valid"])
        self.assertFalse(result["runtime_verified"])
        self.assertGreaterEqual(len(result["artifacts"]), 5)


if __name__ == "__main__":
    unittest.main()
