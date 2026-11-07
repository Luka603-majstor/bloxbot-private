import asyncio
import tempfile
import unittest
from pathlib import Path

import httpx

from asset_manager.api import TaskScheduler
from asset_manager.models import TaskCreate
from asset_manager.storage import AssetStore


class BlockingExecutor:
    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.wait_forever = asyncio.Event()

    async def execute(self, _request, _report):
        self.started.set()
        await self.wait_forever.wait()
        return {}


class FailingExecutor:
    async def execute(self, _request, _report):
        raise RuntimeError("controlled failure")

class RetryingExecutor:
    def __init__(self) -> None:
        self.attempts = 0

    async def execute(self, _request, _report):
        self.attempts += 1
        if self.attempts == 1:
            raise httpx.ConnectError("temporary local connection failure")
        return {"route": "procedural-local"}


class RecordingExecutor:
    def __init__(self) -> None:
        self.started: list[str] = []

    async def execute(self, request, _report):
        self.started.append(request.name)
        return {"route": "procedural-local"}


class SchedulerTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_stops_running_task_and_records_cancelled_status(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            executor = BlockingExecutor()
            scheduler = TaskScheduler(store, executor)
            await scheduler.start()
            try:
                task = await scheduler.submit(TaskCreate(kind="mesh.cube", name="Slow"))
                await asyncio.wait_for(executor.started.wait(), timeout=1)
                result = await scheduler.cancel(task["id"])
                self.assertEqual(result["status"], "cancelled")
            finally:
                await scheduler.stop()
                store.close()

    async def test_failures_are_reported_in_task_history(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            scheduler = TaskScheduler(store, FailingExecutor())
            await scheduler.start()
            try:
                task = await scheduler.submit(TaskCreate(kind="mesh.cube", name="Fail"))
                for _ in range(100):
                    result = store.get_task(task["id"])
                    if result["status"] == "failed":
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(result["status"], "failed")
                self.assertIn("controlled failure", result["error"])
            finally:
                await scheduler.stop()
                store.close()

    async def test_transient_local_failure_is_retried_once(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            executor = RetryingExecutor()
            scheduler = TaskScheduler(store, executor)
            await scheduler.start()
            try:
                task = await scheduler.submit(TaskCreate(kind="mesh.cube", name="Retry"))
                for _ in range(100):
                    result = store.get_task(task["id"])
                    if result["status"] in {"completed", "failed"}:
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(result["status"], "completed")
                self.assertEqual(executor.attempts, 2)
            finally:
                await scheduler.stop()
                store.close()

    async def test_priority_queue_orders_pending_tasks(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            scheduler = TaskScheduler(store, BlockingExecutor())
            try:
                low = await scheduler.submit(TaskCreate(kind="mesh.cube", name="Low", priority=-2))
                high = await scheduler.submit(TaskCreate(kind="mesh.cube", name="High", priority=3))
                first = await scheduler.queue.get()
                self.assertEqual(first[2], high["id"])
                scheduler.queue.task_done()
                second = await scheduler.queue.get()
                self.assertEqual(second[2], low["id"])
                scheduler.queue.task_done()
            finally:
                await scheduler.stop()
                store.close()

    async def test_dependencies_run_before_high_priority_dependents(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            executor = RecordingExecutor()
            scheduler = TaskScheduler(store, executor)
            await scheduler.start()
            try:
                prerequisite = await scheduler.submit(
                    TaskCreate(kind="mesh.cube", name="Prerequisite", priority=-10)
                )
                dependent = await scheduler.submit(
                    TaskCreate(
                        kind="mesh.cube",
                        name="Dependent",
                        priority=10,
                        depends_on=[prerequisite["id"]],
                    )
                )
                for _ in range(100):
                    if store.get_task(dependent["id"])["status"] in {"completed", "failed"}:
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(store.get_task(dependent["id"])["status"], "completed")
                self.assertEqual(executor.started, ["Prerequisite", "Dependent"])
                self.assertEqual(store.get_task(dependent["id"])["depends_on"], [prerequisite["id"]])
            finally:
                await scheduler.stop()
                store.close()

    async def test_failed_prerequisite_fails_dependent_without_running_it(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = AssetStore(Path(directory))
            executor = FailingExecutor()
            scheduler = TaskScheduler(store, executor)
            await scheduler.start()
            try:
                prerequisite = await scheduler.submit(
                    TaskCreate(kind="mesh.cube", name="Prerequisite")
                )
                dependent = await scheduler.submit(
                    TaskCreate(
                        kind="mesh.cube",
                        name="Dependent",
                        depends_on=[prerequisite["id"]],
                    )
                )
                for _ in range(100):
                    if store.get_task(dependent["id"])["status"] in {"completed", "failed"}:
                        break
                    await asyncio.sleep(0.01)
                result = store.get_task(dependent["id"])
                self.assertEqual(result["status"], "failed")
                self.assertIn(prerequisite["id"], result["error"])
            finally:
                await scheduler.stop()
                store.close()


if __name__ == "__main__":
    unittest.main()
