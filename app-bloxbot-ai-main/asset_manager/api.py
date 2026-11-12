from __future__ import annotations

import asyncio
import hmac
import os
import re
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile  # type: ignore[reportMissingImports]
from fastapi.responses import FileResponse, JSONResponse  # type: ignore[reportMissingImports]
from fastapi.security import APIKeyHeader  # type: ignore[reportMissingImports]

from .models import AgentTaskCreate, TaskCreate
from .pipelines import (
    MAX_IMPORT_BYTES,
    PipelineExecutor,
    hardware_snapshot,
    probe_local_tools,
    validate_asset_file,
)
from .storage import AssetStore, canonical_hash

SERVICE_VERSION = "1.0.0"
AGENTS = {
    "world-ai": {"description": "Environment art direction, terrain, cities, maps, and traversal.", "task_kind": "mesh.city"},
    "3d-ai": {"description": "Roblox-compatible, profile-driven Blender assets.", "task_kind": "blender.asset"},
    "character-ai": {"description": "NPC rig and character module scaffolds.", "task_kind": "luau.module"},
    "gameplay-ai": {"description": "Server-authoritative gameplay module scaffolds.", "task_kind": "luau.module"},
    "graphics-ai": {"description": "Procedural PBR material map generation.", "task_kind": "texture.pbr"},
    "animation-ai": {"description": "Rig-aware animation controller scaffolds and static validation.", "task_kind": "luau.module"},
    "audio-ai": {"description": "Local procedural audio and supported WAV processing.", "task_kind": "audio.tone"},
    "vfx-ai": {"description": "Reusable, bounded Roblox VFX module scaffolds.", "task_kind": "luau.module"},
    "ui-ai": {"description": "Responsive Roblox UI module scaffolds.", "task_kind": "luau.module"},
    "scripting-ai": {"description": "Validated Luau module scaffolds; source is never executed.", "task_kind": "luau.module"},
    "qa-ai": {"description": "Static asset and Luau checks; no game runtime execution.", "task_kind": "qa.static"},
    "optimization-ai": {"description": "Local process, hardware, asset, and cache measurements.", "task_kind": "performance.report"},
}
AGENT_TEMPLATES = {
    "character-ai": "npc",
    "gameplay-ai": "gameplay",
    "animation-ai": "animation",
    "vfx-ai": "vfx",
    "ui-ai": "ui",
    "scripting-ai": "empty",
}
AGENT_INPUT_FIELDS = {
    "world-ai": {"grid", "spacing"},
    "3d-ai": {
        "shape",
        "size",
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
    "character-ai": set(),
    "gameplay-ai": set(),
    "graphics-ai": {"resolution", "seed"},
    "animation-ai": set(),
    "audio-ai": {"frequency", "duration", "volume", "template"},
    "vfx-ai": set(),
    "ui-ai": set(),
    "scripting-ai": set(),
    "qa-ai": {"asset_ids"},
    "optimization-ai": set(),
}
NON_CACHEABLE_TASK_KINDS = {
    "text.generate",
    "audio.stable",
    "audio.normalize",
    "triposr.image_to_3d",
    "material_maker.export",
    "audio.audacity",
    "world.plan",
}

api_key_header = APIKeyHeader(name="X-BloxBot-Token", auto_error=False)


def _storage_root() -> Path:
    value = os.environ.get("BLOXBOT_ASSET_HOME")
    if not value:
        raise RuntimeError("BLOXBOT_ASSET_HOME must point to a dedicated local data folder.")
    return Path(value).expanduser().resolve()


def _expected_token() -> str:
    return os.environ.get("BLOXBOT_ASSET_TOKEN", "")


async def require_local_token(token: str | None = Depends(api_key_header)) -> None:
    expected = _expected_token()
    if not expected or not token or not hmac.compare_digest(token, expected):
        raise HTTPException(status_code=401, detail="A valid BloxBot local-service token is required.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    root = _storage_root()
    store = AssetStore(root)
    app.state.store = store
    app.state.executor = PipelineExecutor(store, root)
    app.state.scheduler = TaskScheduler(store, app.state.executor)
    await app.state.scheduler.start()
    try:
        yield
    finally:
        await app.state.scheduler.stop()
        store.close()


app = FastAPI(
    title="BloxBot Local Asset Manager",
    version=SERVICE_VERSION,
    description=(
        "Loopback-only, free-only local asset and task API. It uses procedural algorithms or "
        "local Ollama/ComfyUI/Blender; it has no remote inference providers and never downloads models."
    ),
    lifespan=lifespan,
)


@app.middleware("http")
async def protect_local_api(request: Request, call_next):
    if request.url.path.startswith("/api/v1/"):
        expected = _expected_token()
        supplied = request.headers.get("X-BloxBot-Token", "")
        if not expected or not supplied or not hmac.compare_digest(supplied, expected):
            return JSONResponse(status_code=401, content={"detail": "A valid local-service token is required."})
        try:
            if int(request.headers.get("content-length", "0")) > MAX_IMPORT_BYTES + 65536:
                return JSONResponse(status_code=413, content={"detail": "Request exceeds the 20 MiB service limit."})
        except ValueError:
            return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
    return await call_next(request)


class TaskScheduler:
    def __init__(self, store: AssetStore, executor: PipelineExecutor) -> None:
        self.store = store
        self.executor = executor
        self.queue: asyncio.PriorityQueue[tuple[int, int, str, TaskCreate, str | None]] = asyncio.PriorityQueue()
        self.worker: asyncio.Task[None] | None = None
        self.running: dict[str, asyncio.Task[None]] = {}
        self.cancelled: set[str] = set()
        self.sequence = 0
        self.resume_lock = asyncio.Lock()

    async def start(self) -> None:
        self.worker = asyncio.create_task(self._run(), name="bloxbot-asset-worker")

    async def stop(self) -> None:
        self.store.interrupt_active_tasks()
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        for task in self.running.values():
            task.cancel()
        if self.running:
            await asyncio.gather(*self.running.values(), return_exceptions=True)
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)

    async def submit(self, task: TaskCreate, agent_id: str | None = None) -> dict[str, Any]:
        for dependency in task.depends_on:
            if not self.store.task_exists(dependency):
                raise ValueError(f"Dependency task {dependency} does not exist.")
        task_id = uuid.uuid4().hex
        key = canonical_hash({"kind": task.kind, "parameters": task.parameters})
        self.store.create_task(
            task_id,
            task.kind,
            task.name,
            key,
            agent_id,
            task.depends_on,
            request=task.model_dump(mode="json"),
            priority=task.priority,
        )
        cached = None if task.kind in NON_CACHEABLE_TASK_KINDS or task.depends_on else self.store.cached(key)
        if cached is not None:
            self.store.update_task(
                task_id, status="completed", progress=1, message="Completed from local cache.",
                route="cache", result=cached,
            )
        else:
            self.sequence += 1
            self.queue.put_nowait((-task.priority, self.sequence, task_id, task, agent_id))
        record = self.store.get_task(task_id)
        assert record is not None
        return record

    async def resume(self, task_id: str) -> dict[str, Any]:
        async with self.resume_lock:
            target = self.store.get_task(task_id)
            if target is None:
                raise KeyError(task_id)
            if target["status"] in {"queued", "running"}:
                return target
            if target["status"] != "interrupted":
                raise ValueError("Only interrupted tasks can be resumed.")

            ordered: list[tuple[str, TaskCreate, str | None]] = []
            visiting: set[str] = set()
            visited: set[str] = set()

            def visit(current_id: str) -> None:
                if current_id in visited:
                    return
                if current_id in visiting:
                    raise ValueError("The saved task dependency graph contains a cycle.")
                current = self.store.get_task(current_id)
                if current is None:
                    raise ValueError(f"Saved dependency task {current_id} no longer exists.")
                if current["status"] in {"failed", "cancelled"}:
                    raise ValueError(
                        f"Dependency {current_id} is {current['status']}; resolve it before resuming."
                    )
                if current["status"] == "completed":
                    visited.add(current_id)
                    return
                if current["status"] not in {"interrupted", "queued", "running"}:
                    raise ValueError(f"Dependency {current_id} cannot be resumed from {current['status']}.")
                visiting.add(current_id)
                for dependency in current["depends_on"]:
                    visit(dependency)
                visiting.remove(current_id)
                visited.add(current_id)
                if current["status"] == "interrupted":
                    saved_request = self.store.restore_request(current_id)
                    if saved_request is None or not current["resumable"]:
                        raise ValueError(
                            f"Task {current_id} has no intact saved request and checkpoint."
                        )
                    request = TaskCreate.model_validate(saved_request)
                    ordered.append((current_id, request, current["agent_id"]))

            visit(task_id)
            resumed_ids = self.store.prepare_resume([item[0] for item in ordered])
            resumed_set = set(resumed_ids)
            for current_id, request, agent_id in ordered:
                if current_id not in resumed_set:
                    continue
                self.sequence += 1
                self.queue.put_nowait((-request.priority, self.sequence, current_id, request, agent_id))
            refreshed = self.store.get_task(task_id)
            if refreshed is None:
                raise RuntimeError("Resumed task disappeared from persistent storage.")
            return refreshed

    async def cancel(self, task_id: str) -> dict[str, Any] | None:
        record = self.store.get_task(task_id)
        if record is None:
            return None
        if record["status"] in {"completed", "failed", "cancelled"}:
            return record
        self.cancelled.add(task_id)
        task = self.running.get(task_id)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            current = self.store.get_task(task_id)
            if current and current["status"] in {"queued", "running"}:
                self.store.update_task(task_id, status="cancelled", message="Cancelled.")
        else:
            self.store.update_task(task_id, status="cancelled", message="Cancelled while queued.")
            self.cancelled.discard(task_id)
        return self.store.get_task(task_id)

    async def _run(self) -> None:
        while True:
            _, _, task_id, request, agent_id = await self.queue.get()
            try:
                if task_id in self.cancelled:
                    self.store.update_task(task_id, status="cancelled", message="Cancelled before execution.")
                    self.cancelled.discard(task_id)
                    continue
                dependencies = self.store.task_dependencies(task_id)
                failed_dependencies = [
                    dependency
                    for dependency in dependencies
                    if dependency["status"] in {"failed", "cancelled"}
                ]
                if failed_dependencies:
                    summary = ", ".join(
                        f'{dependency["id"]} ({dependency["status"]})'
                        for dependency in failed_dependencies
                    )
                    self.store.update_task(
                        task_id,
                        status="failed",
                        progress=1,
                        message="Task failed because a prerequisite did not complete.",
                        error=f"Unsuccessful dependency task(s): {summary}",
                    )
                    continue
                if any(dependency["status"] != "completed" for dependency in dependencies):
                    self.sequence += 1
                    self.queue.put_nowait((11, self.sequence, task_id, request, agent_id))
                    await asyncio.sleep(0.05)
                    continue
                task = asyncio.create_task(self._execute(task_id, request, agent_id))
                self.running[task_id] = task
                await task
            except asyncio.CancelledError:
                record = self.store.get_task(task_id)
                if record and record["status"] in {"queued", "running"}:
                    self.store.update_task(task_id, status="cancelled", message="Cancelled.")
                self.cancelled.discard(task_id)
                if asyncio.current_task() and asyncio.current_task().cancelling():
                    raise
            finally:
                self.running.pop(task_id, None)
                self.queue.task_done()

    async def _execute(self, task_id: str, request: TaskCreate, agent_id: str | None) -> None:
        started = asyncio.get_running_loop().time()
        self.store.checkpoint_task(
            task_id,
            progress=max(self.store.get_task(task_id)["progress"], 0.01),
            message="Starting or safely retrying the current local operation.",
            route=self._route(request.kind),
        )

        async def report(progress: float, message: str) -> None:
            if task_id in self.cancelled:
                raise asyncio.CancelledError()
            self.store.checkpoint_task(
                task_id,
                progress=min(max(progress, 0), 0.99),
                message=message[:300],
                route=self._route(request.kind),
            )

        try:
            for attempt in range(2):
                try:
                    execution_request = request.model_copy(
                        update={
                            "parameters": {
                                **request.parameters,
                                "_generation_id": task_id,
                            }
                        }
                    )
                    if request.kind == "world.plan":
                        execution_request = request.model_copy(
                            update={
                                "parameters": {
                                    **request.parameters,
                                    "_generation_id": task_id,
                                    "_world_area_task_id": task_id,
                                }
                            }
                        )
                    result = await self.executor.execute(execution_request, report)
                    break
                except Exception as error:
                    error_type = type(error)
                    if (
                        error_type.__module__.split(".", 1)[0] != "httpx"
                        or error_type.__name__ not in {"ConnectError", "ConnectTimeout"}
                    ):
                        raise
                    if attempt:
                        raise
                    self.store.update_task(
                        task_id,
                        message=f"Transient local integration failure; retrying once ({type(error).__name__}).",
                    )
                    await asyncio.sleep(0.25)
            if task_id in self.cancelled:
                raise asyncio.CancelledError()
            if agent_id:
                result["agent_id"] = agent_id
            if request.kind not in NON_CACHEABLE_TASK_KINDS and not request.depends_on:
                key = canonical_hash({"kind": request.kind, "parameters": request.parameters})
                self.store.cache(key, result)
            elapsed_ms = int((asyncio.get_running_loop().time() - started) * 1000)
            result["duration_ms"] = elapsed_ms
            self.store.update_task(
                task_id, status="completed", progress=1, message="Task completed and outputs validated.",
                route=result.get("route", self._route(request.kind)), result=result,
            )
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self.store.update_task(
                task_id, status="failed", progress=1, message="Task failed.",
                route=self._route(request.kind), error=f"{type(error).__name__}: {str(error)[:1000]}",
            )

    @staticmethod
    def _route(kind: str) -> str:
        if kind == "world.plan":
            return "deterministic-world-planner"
        if kind == "text.generate":
            return "local-ollama-or-reject"
        if kind == "comfy.generate":
            return "local-comfyui-or-reject"
        if kind == "blender.mesh":
            return "local-blender-or-procedural"
        if kind == "orchestration.city":
            return "local-agent-orchestration"
        return "procedural-local"


def _store(request: Request) -> AssetStore:
    return request.app.state.store


def _scheduler(request: Request) -> TaskScheduler:
    return request.app.state.scheduler


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "version": SERVICE_VERSION, "free_only": True}


@app.post("/api/v1/shutdown", dependencies=[Depends(require_local_token)])
async def shutdown(request: Request) -> dict[str, str]:
    server = getattr(request.app.state, "uvicorn_server", None)
    if server is not None:
        server.should_exit = True
    return {"status": "shutting-down"}


@app.get("/api/v1/system", dependencies=[Depends(require_local_token)])
async def system_status(request: Request) -> dict[str, Any]:
    return await probe_local_tools(_store(request))


@app.get("/api/v1/agents", dependencies=[Depends(require_local_token)])
async def list_agents() -> list[dict[str, Any]]:
    return [{"id": name, **details} for name, details in AGENTS.items()]


@app.post("/api/v1/tasks", dependencies=[Depends(require_local_token)])
async def create_task(payload: TaskCreate, request: Request) -> dict[str, Any]:
    try:
        return await _scheduler(request).submit(payload)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.get("/api/v1/tasks", dependencies=[Depends(require_local_token)])
async def list_tasks(request: Request, limit: int = 50) -> list[dict[str, Any]]:
    return _store(request).list_tasks(limit)


@app.get("/api/v1/tasks/recoverable", dependencies=[Depends(require_local_token)])
async def list_recoverable_tasks(request: Request, limit: int = 100) -> list[dict[str, Any]]:
    return _store(request).recoverable_tasks(limit)


@app.post("/api/v1/tasks/{task_id}/resume", dependencies=[Depends(require_local_token)])
async def resume_task(task_id: str, request: Request) -> dict[str, Any]:
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=422, detail="Invalid task ID.")
    try:
        return await _scheduler(request).resume(task_id)
    except KeyError as error:
        raise HTTPException(status_code=404, detail="Task not found.") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/world/areas", dependencies=[Depends(require_local_token)])
async def list_world_areas(request: Request, limit: int = 100) -> list[dict[str, Any]]:
    return _store(request).list_world_areas(limit)


@app.get("/api/v1/world/areas/{area_key}", dependencies=[Depends(require_local_token)])
async def get_world_area(area_key: str, request: Request) -> dict[str, Any]:
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", area_key) or len(area_key) > 64:
        raise HTTPException(status_code=422, detail="Invalid world area key.")
    area = _store(request).get_world_area(area_key)
    if area is None:
        raise HTTPException(status_code=404, detail="World area not found.")
    return area


@app.get("/api/v1/tasks/{task_id}", dependencies=[Depends(require_local_token)])
async def get_task(task_id: str, request: Request) -> dict[str, Any]:
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=422, detail="Invalid task ID.")
    task = _store(request).get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found.")
    return task


@app.delete("/api/v1/tasks/{task_id}", dependencies=[Depends(require_local_token)])
async def cancel_task(task_id: str, request: Request) -> dict[str, Any]:
    if not re.fullmatch(r"[a-f0-9]{32}", task_id):
        raise HTTPException(status_code=422, detail="Invalid task ID.")
    task = await _scheduler(request).cancel(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found.")
    return task


@app.post("/api/v1/agents/{agent_id}/tasks", dependencies=[Depends(require_local_token)])
async def create_agent_task(agent_id: str, payload: AgentTaskCreate, request: Request) -> dict[str, Any]:
    if agent_id not in AGENTS:
        raise HTTPException(status_code=404, detail="Unknown specialist agent.")
    unknown = set(payload.input) - AGENT_INPUT_FIELDS[agent_id]
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unsupported inputs for {agent_id}: {', '.join(sorted(unknown))}")
    template = AGENT_TEMPLATES.get(agent_id)
    kind = AGENTS[agent_id]["task_kind"]
    if agent_id == "world-ai":
        parameters = {key: payload.input[key] for key in ("grid", "spacing") if key in payload.input}
    elif agent_id == "graphics-ai":
        parameters = {key: payload.input[key] for key in ("resolution", "seed") if key in payload.input}
    elif agent_id == "qa-ai":
        parameters = {"asset_ids": payload.input.get("asset_ids", [])}
    elif agent_id == "optimization-ai":
        parameters = {}
    elif agent_id == "audio-ai":
        if payload.input.get("template") == "audio":
            kind = "luau.module"
            parameters = {"template": "audio"}
        elif "template" in payload.input:
            raise HTTPException(status_code=422, detail="audio-ai template must be 'audio' when requested.")
        else:
            parameters = {key: payload.input[key] for key in ("frequency", "duration", "volume") if key in payload.input}
    elif agent_id == "3d-ai":
        legacy_model_fields = {"shape", "size"}
        if legacy_model_fields.intersection(payload.input):
            if set(payload.input) - legacy_model_fields - {"format"}:
                raise HTTPException(
                    status_code=422,
                    detail="Legacy shape/size inputs cannot be mixed with profile-based Blender inputs.",
                )
            kind = "blender.mesh"
            parameters = {
                key: payload.input[key]
                for key in ("shape", "size", "format")
                if key in payload.input
            }
        else:
            parameters = {
                key: payload.input[key]
                for key in AGENT_INPUT_FIELDS[agent_id] - {"shape", "size"}
                if key in payload.input
            }
    elif template:
        parameters = {"template": template}
    else:
        parameters = {}
    try:
        task = TaskCreate(kind=kind, name=payload.name, parameters=parameters)
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    task = task.model_copy(update={"depends_on": payload.depends_on})
    try:
        return await _scheduler(request).submit(task, agent_id=agent_id)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post("/api/v1/orchestrations/city", dependencies=[Depends(require_local_token)])
async def create_city_orchestration(payload: TaskCreate, request: Request) -> dict[str, Any]:
    if payload.kind != "orchestration.city":
        raise HTTPException(status_code=422, detail="Use kind orchestration.city.")
    return await _scheduler(request).submit(payload)


@app.get("/api/v1/assets", dependencies=[Depends(require_local_token)])
async def list_assets(request: Request, limit: int = 100) -> list[dict[str, Any]]:
    return [
        {key: value for key, value in asset.items() if key != "path"}
        for asset in _store(request).list_assets(limit)
    ]


@app.post("/api/v1/assets/import", dependencies=[Depends(require_local_token)])
async def import_asset(request: Request, name: str, kind: str, file: UploadFile = File(...)) -> dict[str, Any]:
    if len(name) > 64 or len(kind) > 32 or not re.fullmatch(r"[A-Za-z0-9 _.-]{1,64}", name):
        raise HTTPException(status_code=422, detail="Invalid asset name or kind.")
    if Path(file.filename or "").name != file.filename:
        raise HTTPException(status_code=422, detail="Filename must not contain a path.")
    contents = await file.read(MAX_IMPORT_BYTES + 1)
    if len(contents) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="Asset exceeds the 20 MiB import limit.")
    path = Path(file.filename or "asset").name
    media_type = file.content_type or "application/octet-stream"
    if Path(path).suffix.lower() not in {
        ".obj", ".glb", ".png", ".jpg", ".jpeg", ".wav", ".lua", ".txt", ".zip", ".ptex"
    }:
        raise HTTPException(status_code=415, detail="Unsupported asset format.")
    store = _store(request)
    try:
        asset = store.create_asset(name, kind, path, media_type, contents, {"source": "user-import"})
        issues = validate_asset_file(Path(asset["path"]), media_type)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return {key: value for key, value in asset.items() if key != "path"} | {
        "validation": {"valid": not issues, "issues": issues}
    }


@app.get("/api/v1/assets/{asset_id}", dependencies=[Depends(require_local_token)])
async def get_asset(asset_id: str, request: Request) -> dict[str, Any]:
    if not re.fullmatch(r"[a-f0-9]{32}", asset_id):
        raise HTTPException(status_code=422, detail="Invalid asset ID.")
    asset = _store(request).get_asset(asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found.")
    return {key: value for key, value in asset.items() if key != "path"}


@app.get("/api/v1/assets/{asset_id}/history", dependencies=[Depends(require_local_token)])
async def asset_history(asset_id: str, request: Request) -> list[dict[str, Any]]:
    if not re.fullmatch(r"[a-f0-9]{32}", asset_id):
        raise HTTPException(status_code=422, detail="Invalid asset ID.")
    if not _store(request).get_asset(asset_id):
        raise HTTPException(status_code=404, detail="Asset not found.")
    return _store(request).asset_history(asset_id)


@app.get("/api/v1/assets/{asset_id}/content", dependencies=[Depends(require_local_token)])
async def asset_content(asset_id: str, request: Request) -> FileResponse:
    if not re.fullmatch(r"[a-f0-9]{32}", asset_id):
        raise HTTPException(status_code=422, detail="Invalid asset ID.")
    asset = _store(request).get_asset(asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found.")
    path = Path(asset["path"]).resolve()
    if not path.is_relative_to(_store(request).assets_root):
        raise HTTPException(status_code=400, detail="Invalid stored asset path.")
    return FileResponse(path, media_type=asset["media_type"], filename=asset["file_name"])


@app.get("/api/v1/profiler", dependencies=[Depends(require_local_token)])
async def profiler(request: Request) -> dict[str, Any]:
    hardware = hardware_snapshot(_store(request).root)
    return {
        "hardware": hardware,
        "cache": _store(request).cache_metrics(),
        "storage": _store(request).disk_usage(),
        "cpu_usage_percent": hardware.get("cpu_usage_percent"),
        "process_memory_bytes": hardware.get("process_memory_bytes"),
        "cpu_usage_limitation": None if hardware.get("cpu_usage_percent") is not None else "psutil is not installed; CPU usage is unavailable.",
        "roblox_runtime": None,
        "roblox_runtime_limitation": "Roblox FPS, draw calls, network traffic, and live instance counts require Studio's runtime profiler.",
    }


@app.get("/api/v1/logs", dependencies=[Depends(require_local_token)])
async def logs(request: Request, limit: int = 50) -> list[dict[str, Any]]:
    return _store(request).list_tasks(limit)


def main() -> None:
    import uvicorn  # type: ignore[reportMissingImports]

    if not _expected_token():
        raise SystemExit("BLOXBOT_ASSET_TOKEN must be set.")
    if not os.environ.get("BLOXBOT_ASSET_HOME"):
        raise SystemExit("BLOXBOT_ASSET_HOME must be set.")
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=int(os.environ.get("BLOXBOT_ASSET_PORT", "8765")),
            log_level="warning",
        )
    )
    app.state.uvicorn_server = server
    server.run()


if __name__ == "__main__":
    main()
