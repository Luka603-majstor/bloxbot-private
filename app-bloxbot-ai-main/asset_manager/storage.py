from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def canonical_hash(value: Any) -> str:
    payload = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def validate_slug(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}[A-Za-z0-9]|[A-Za-z0-9]", value):
        raise ValueError("Invalid asset name.")
    return value.strip()


class AssetStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.assets_root = self.root / "assets"
        self.assets_root.mkdir(parents=True, exist_ok=True)
        self.root.mkdir(parents=True, exist_ok=True)
        self.database_path = self.root / "asset-manager.sqlite3"
        self.connection = sqlite3.connect(self.database_path, check_same_thread=False)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute("PRAGMA synchronous=FULL")
        self.connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                current_version INTEGER NOT NULL, sha256 TEXT NOT NULL,
                media_type TEXT NOT NULL, file_name TEXT NOT NULL,
                size_bytes INTEGER NOT NULL, metadata_json TEXT NOT NULL,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS assets_sha256_idx ON assets(sha256);
            CREATE INDEX IF NOT EXISTS assets_name_idx ON assets(name, kind);
            CREATE TABLE IF NOT EXISTS asset_versions (
                asset_id TEXT NOT NULL, version INTEGER NOT NULL,
                sha256 TEXT NOT NULL, media_type TEXT NOT NULL, file_name TEXT NOT NULL,
                size_bytes INTEGER NOT NULL, metadata_json TEXT NOT NULL,
                created_at TEXT NOT NULL, PRIMARY KEY(asset_id, version),
                FOREIGN KEY(asset_id) REFERENCES assets(id)
            );
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
                status TEXT NOT NULL, progress REAL NOT NULL, message TEXT NOT NULL,
                route TEXT, result_json TEXT, error TEXT, agent_id TEXT,
                cache_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                request_json TEXT, request_sha256 TEXT, priority INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS tasks_created_idx ON tasks(created_at DESC);
            CREATE TABLE IF NOT EXISTS task_checkpoints (
                task_id TEXT NOT NULL REFERENCES tasks(id),
                sequence INTEGER NOT NULL,
                progress REAL NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                PRIMARY KEY(task_id, sequence)
            );
            CREATE TABLE IF NOT EXISTS generation_outputs (
                task_id TEXT NOT NULL REFERENCES tasks(id),
                output_key TEXT NOT NULL,
                asset_id TEXT NOT NULL REFERENCES assets(id),
                created_at TEXT NOT NULL,
                PRIMARY KEY(task_id, output_key)
            );
            CREATE TABLE IF NOT EXISTS task_cache (
                cache_key TEXT PRIMARY KEY, result_json TEXT NOT NULL,
                created_at TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS task_dependencies (
                task_id TEXT NOT NULL REFERENCES tasks(id),
                depends_on TEXT NOT NULL REFERENCES tasks(id),
                PRIMARY KEY(task_id, depends_on),
                CHECK(task_id != depends_on)
            );
            CREATE TABLE IF NOT EXISTS world_areas (
                area_key TEXT PRIMARY KEY,
                task_id TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                theme TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('planning','planned','failed','cancelled')),
                blueprint_asset_id TEXT REFERENCES assets(id),
                blockout_asset_id TEXT REFERENCES assets(id),
                blueprint_json TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS world_areas_updated_idx ON world_areas(updated_at DESC);
            """
        )
        columns = {row["name"] for row in self.connection.execute("PRAGMA table_info(tasks)")}
        if "agent_id" not in columns:
            self.connection.execute("ALTER TABLE tasks ADD COLUMN agent_id TEXT")
        for column, declaration in (
            ("request_json", "TEXT"),
            ("request_sha256", "TEXT"),
            ("priority", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if column not in columns:
                self.connection.execute(f"ALTER TABLE tasks ADD COLUMN {column} {declaration}")
        world_columns = {
            row["name"] for row in self.connection.execute("PRAGMA table_info(world_areas)")
        }
        if "blockout_asset_id" not in world_columns:
            self.connection.execute(
                "ALTER TABLE world_areas ADD COLUMN blockout_asset_id TEXT REFERENCES assets(id)"
            )
        active_rows = self.connection.execute(
            "SELECT id,progress FROM tasks WHERE status IN ('queued','running')"
        ).fetchall()
        self.connection.execute(
            "UPDATE tasks SET status='interrupted', error='Service stopped before task completed', "
            "message='Interrupted; saved progress is available for review', updated_at=? "
            "WHERE status IN ('queued','running')",
            (utc_now(),),
        )
        for row in active_rows:
            self._insert_checkpoint(
                row["id"],
                row["progress"],
                "Interrupted by service restart; earlier saved progress is retained.",
                utc_now(),
            )
        self.connection.execute(
            "UPDATE world_areas SET status=CASE "
            "WHEN EXISTS(SELECT 1 FROM tasks WHERE tasks.id=world_areas.task_id AND tasks.status='cancelled') "
            "THEN 'cancelled' ELSE 'failed' END, "
            "error='Service stopped during world planning; resume to retry safely',updated_at=? "
            "WHERE status='planning'",
            (utc_now(),),
        )
        self.connection.commit()

    def close(self) -> None:
        self.connection.close()

    def create_task(
        self,
        task_id: str,
        kind: str,
        name: str,
        cache_key: str,
        agent_id: str | None = None,
        depends_on: list[str] | None = None,
        request: dict[str, Any] | None = None,
        priority: int = 0,
    ) -> None:
        now = utc_now()
        request_json = json.dumps(request, sort_keys=True, separators=(",", ":")) if request is not None else None
        request_hash = canonical_hash(request) if request is not None else None
        with self.connection:
            self.connection.execute(
                "INSERT INTO tasks (id,kind,name,status,progress,message,cache_key,agent_id,created_at,updated_at,"
                "request_json,request_sha256,priority) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (task_id, kind, name, "queued", 0, "Queued", cache_key, agent_id, now, now,
                 request_json, request_hash, priority),
            )
            self.connection.executemany(
                "INSERT INTO task_dependencies(task_id,depends_on) VALUES(?,?)",
                [(task_id, dependency) for dependency in depends_on or []],
            )
            self._insert_checkpoint(task_id, 0, "Queued", now)

    def _insert_checkpoint(self, task_id: str, progress: float, message: str, created_at: str) -> None:
        row = self.connection.execute(
            "SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence FROM task_checkpoints WHERE task_id=?",
            (task_id,),
        ).fetchone()
        sequence = int(row["next_sequence"])
        payload = {
            "task_id": task_id,
            "sequence": sequence,
            "progress": progress,
            "message": message,
            "created_at": created_at,
        }
        self.connection.execute(
            "INSERT INTO task_checkpoints(task_id,sequence,progress,message,created_at,sha256) "
            "VALUES(?,?,?,?,?,?)",
            (task_id, sequence, progress, message, created_at, canonical_hash(payload)),
        )

    def checkpoint_task(
        self,
        task_id: str,
        *,
        progress: float,
        message: str,
        route: str | None = None,
    ) -> None:
        now = utc_now()
        with self.connection:
            result = self.connection.execute(
                "UPDATE tasks SET status='running',progress=?,message=?,route=COALESCE(?,route),updated_at=? "
                "WHERE id=? AND status IN ('queued','running')",
                (progress, message, route, now, task_id),
            )
            if result.rowcount != 1:
                raise RuntimeError(f"Task {task_id} is no longer active; checkpoint was not saved.")
            self._insert_checkpoint(task_id, progress, message, now)

    def interrupt_active_tasks(self, message: str = "Paused for service shutdown.") -> None:
        now = utc_now()
        with self.connection:
            rows = self.connection.execute(
                "SELECT id,progress FROM tasks WHERE status IN ('queued','running')"
            ).fetchall()
            self.connection.execute(
                "UPDATE tasks SET status='interrupted',message=?,error=?,updated_at=? "
                "WHERE status IN ('queued','running')",
                (message, message, now),
            )
            for row in rows:
                self._insert_checkpoint(row["id"], row["progress"], message, now)

    def prepare_resume(self, task_ids: list[str]) -> list[str]:
        resumed: list[str] = []
        now = utc_now()
        with self.connection:
            for task_id in task_ids:
                row = self.connection.execute(
                    "SELECT status,progress,message FROM tasks WHERE id=?", (task_id,)
                ).fetchone()
                if row is None or row["status"] != "interrupted":
                    continue
                checkpoint = self.latest_checkpoint(task_id)
                message = (
                    f"Resuming after saved step: {checkpoint['message']}"
                    if checkpoint
                    else "Resuming from the saved task request."
                )
                changed = self.connection.execute(
                    "UPDATE tasks SET status='queued',message=?,error=NULL,updated_at=? "
                    "WHERE id=? AND status='interrupted'",
                    (message[:300], now, task_id),
                )
                if changed.rowcount == 1:
                    resumed.append(task_id)
                    self._insert_checkpoint(task_id, row["progress"], message[:300], now)
        return resumed

    def latest_checkpoint(self, task_id: str) -> dict[str, Any] | None:
        rows = self.connection.execute(
            "SELECT * FROM task_checkpoints WHERE task_id=? ORDER BY sequence DESC",
            (task_id,),
        ).fetchall()
        for row in rows:
            payload = {
                "task_id": task_id,
                "sequence": row["sequence"],
                "progress": row["progress"],
                "message": row["message"],
                "created_at": row["created_at"],
            }
            if canonical_hash(payload) == row["sha256"]:
                return payload
        return None

    def generation_output(self, task_id: str, output_key: str) -> dict[str, Any] | None:
        row = self.connection.execute(
            "SELECT asset_id FROM generation_outputs WHERE task_id=? AND output_key=?",
            (task_id, output_key),
        ).fetchone()
        return self.get_asset(row["asset_id"]) if row else None

    def record_generation_output(self, task_id: str, output_key: str, asset_id: str) -> None:
        now = utc_now()
        with self.connection:
            self.connection.execute(
                "INSERT INTO generation_outputs(task_id,output_key,asset_id,created_at) VALUES(?,?,?,?) "
                "ON CONFLICT(task_id,output_key) DO UPDATE SET asset_id=excluded.asset_id,created_at=excluded.created_at",
                (task_id, output_key, asset_id, now),
            )
            task = self.connection.execute(
                "SELECT progress FROM tasks WHERE id=?", (task_id,)
            ).fetchone()
            if task is not None:
                message = f"Generated output committed and indexed ({output_key[:12]})."
                self.connection.execute(
                    "UPDATE tasks SET message=?,updated_at=? WHERE id=? AND status='running'",
                    (message, now, task_id),
                )
                self._insert_checkpoint(task_id, task["progress"], message, now)

    def update_task(
        self,
        task_id: str,
        *,
        status: str | None = None,
        progress: float | None = None,
        message: str | None = None,
        route: str | None = None,
        result: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> None:
        with self.connection:
            current = self.connection.execute(
                "SELECT * FROM tasks WHERE id=?", (task_id,)
            ).fetchone()
            if current is None:
                raise KeyError(task_id)
            values = {
                "status": status if status is not None else current["status"],
                "progress": progress if progress is not None else current["progress"],
                "message": message if message is not None else current["message"],
                "route": route if route is not None else current["route"],
                "result_json": json.dumps(result) if result is not None else current["result_json"],
                "error": error if error is not None else current["error"],
                "updated_at": utc_now(),
            }
            self.connection.execute(
                "UPDATE tasks SET status=?,progress=?,message=?,route=?,result_json=?,error=?,updated_at=? WHERE id=?",
                (*values.values(), task_id),
            )
            if status in {"completed", "failed", "cancelled"}:
                self._insert_checkpoint(
                    task_id, values["progress"], values["message"], values["updated_at"]
                )

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        row = self.connection.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        return self._task(row) if row else None

    def task_exists(self, task_id: str) -> bool:
        return self.connection.execute(
            "SELECT 1 FROM tasks WHERE id=?", (task_id,)
        ).fetchone() is not None

    def reserve_world_area(
        self, area_key: str, task_id: str, name: str, theme: str
    ) -> dict[str, Any]:
        now = utc_now()
        try:
            with self.connection:
                self.connection.execute(
                    "INSERT INTO world_areas(area_key,task_id,name,theme,status,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (area_key, task_id, name, theme, "planning", now, now),
                )
        except sqlite3.IntegrityError as error:
            existing = self.get_world_area(area_key)
            if existing and existing["status"] in {"failed", "cancelled"}:
                with self.connection:
                    updated = self.connection.execute(
                        "UPDATE world_areas SET task_id=?,name=?,theme=?,status='planning',"
                        "blueprint_asset_id=NULL,blockout_asset_id=NULL,blueprint_json=NULL,"
                        "error=NULL,updated_at=? WHERE area_key=? AND status IN ('failed','cancelled')",
                        (task_id, name, theme, now, area_key),
                    )
                if updated.rowcount == 1:
                    area = self.get_world_area(area_key)
                    if area is not None:
                        return area
            status = existing["status"] if existing else "already reserved"
            raise ValueError(
                f"World area '{name}' already exists (status: {status}); choose a new area name. "
                "Planned areas are not overwritten or regenerated."
            ) from error
        area = self.get_world_area(area_key)
        if area is None:
            raise RuntimeError("World area reservation was not persisted.")
        return area

    def complete_world_area(
        self,
        area_key: str,
        task_id: str,
        blueprint_asset_id: str,
        blockout_asset_id: str,
        blueprint: dict[str, Any],
    ) -> dict[str, Any]:
        now = utc_now()
        with self.connection:
            result = self.connection.execute(
                "UPDATE world_areas SET status='planned',blueprint_asset_id=?,blockout_asset_id=?,blueprint_json=?,"
                "error=NULL,updated_at=? WHERE area_key=? AND task_id=? AND status='planning'",
                (
                    blueprint_asset_id,
                    blockout_asset_id,
                    json.dumps(blueprint, sort_keys=True),
                    now,
                    area_key,
                    task_id,
                ),
            )
            if result.rowcount != 1:
                raise RuntimeError("World area reservation was not available to complete.")
        area = self.get_world_area(area_key)
        if area is None:
            raise RuntimeError("Completed world area could not be read.")
        return area

    def fail_world_area(self, area_key: str, task_id: str, status: str, error: str | None = None) -> None:
        if status not in {"failed", "cancelled"}:
            raise ValueError("Invalid terminal world area status.")
        with self.connection:
            self.connection.execute(
                "UPDATE world_areas SET status=?,error=?,updated_at=? "
                "WHERE area_key=? AND task_id=? AND status='planning'",
                (status, error[:1000] if error else None, utc_now(), area_key, task_id),
            )

    def get_world_area(self, area_key: str) -> dict[str, Any] | None:
        row = self.connection.execute(
            "SELECT * FROM world_areas WHERE area_key=?", (area_key,)
        ).fetchone()
        return self._world_area(row) if row else None

    def list_world_areas(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT * FROM world_areas ORDER BY updated_at DESC LIMIT ?",
            (min(max(limit, 1), 200),),
        )
        return [self._world_area(row, include_blueprint=False) for row in rows]

    @staticmethod
    def _world_area(row: sqlite3.Row, include_blueprint: bool = True) -> dict[str, Any]:
        area = {
            "area_key": row["area_key"],
            "task_id": row["task_id"],
            "name": row["name"],
            "theme": row["theme"],
            "status": row["status"],
            "blueprint_asset_id": row["blueprint_asset_id"],
            "blockout_asset_id": row["blockout_asset_id"],
            "blueprint": (
                json.loads(row["blueprint_json"])
                if include_blueprint and row["blueprint_json"]
                else None
            ),
            "error": row["error"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        return area

    def task_dependencies(self, task_id: str) -> list[dict[str, str]]:
        rows = self.connection.execute(
            "SELECT d.depends_on, t.status FROM task_dependencies d "
            "JOIN tasks t ON t.id=d.depends_on WHERE d.task_id=? ORDER BY d.rowid",
            (task_id,),
        )
        return [{"id": row["depends_on"], "status": row["status"]} for row in rows]

    def list_tasks(self, limit: int = 50) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?", (min(max(limit, 1), 200),)
        )
        return [self._task(row, include_recovery=False) for row in rows]

    def _task(self, row: sqlite3.Row, include_recovery: bool = True) -> dict[str, Any]:
        dependencies = [
            item["depends_on"]
            for item in self.connection.execute(
                "SELECT depends_on FROM task_dependencies WHERE task_id=? ORDER BY rowid",
                (row["id"],),
            )
        ]
        try:
            request = json.loads(row["request_json"]) if row["request_json"] else None
        except json.JSONDecodeError:
            request = None
        if request is not None and canonical_hash(request) != row["request_sha256"]:
            request = None
        checkpoint = self.latest_checkpoint(row["id"]) if include_recovery else None
        checkpoint_rows = (
            self.connection.execute(
                "SELECT sequence,progress,message,created_at,sha256 FROM task_checkpoints "
                "WHERE task_id=? ORDER BY sequence DESC LIMIT 20",
                (row["id"],),
            ).fetchall()
            if include_recovery
            else []
        )
        checkpoints = []
        for item in checkpoint_rows:
            payload = {
                "task_id": row["id"],
                "sequence": item["sequence"],
                "progress": item["progress"],
                "message": item["message"],
                "created_at": item["created_at"],
            }
            checkpoints.append(payload | {"valid": canonical_hash(payload) == item["sha256"]})
        return {
            "id": row["id"], "kind": row["kind"], "name": row["name"],
            "status": row["status"], "progress": row["progress"], "message": row["message"],
            "route": row["route"],
            "agent_id": row["agent_id"],
            "depends_on": dependencies,
            "result": json.loads(row["result_json"]) if row["result_json"] else None,
            "error": row["error"], "created_at": row["created_at"], "updated_at": row["updated_at"],
            "request": request,
            "resumable": include_recovery and request is not None and checkpoint is not None,
            "checkpoint": checkpoint,
            "checkpoints": list(reversed(checkpoints)),
        }

    def recoverable_tasks(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT * FROM tasks WHERE status='interrupted' ORDER BY updated_at DESC LIMIT ?",
            (min(max(limit, 1), 200),),
        )
        return [self._task(row) for row in rows]

    def restore_request(self, task_id: str) -> dict[str, Any] | None:
        row = self.connection.execute(
            "SELECT request_json,request_sha256 FROM tasks WHERE id=?", (task_id,)
        ).fetchone()
        if row is None or not row["request_json"]:
            return None
        try:
            request = json.loads(row["request_json"])
        except json.JSONDecodeError:
            return None
        return (
            request
            if isinstance(request, dict) and canonical_hash(request) == row["request_sha256"]
            else None
        )

    def cached(self, key: str) -> dict[str, Any] | None:
        row = self.connection.execute("SELECT result_json FROM task_cache WHERE cache_key=?", (key,)).fetchone()
        if not row:
            return None
        self.connection.execute("UPDATE task_cache SET hits=hits+1 WHERE cache_key=?", (key,))
        self.connection.commit()
        return json.loads(row["result_json"])

    def cache(self, key: str, result: dict[str, Any]) -> None:
        self.connection.execute(
            "INSERT OR REPLACE INTO task_cache(cache_key,result_json,created_at,hits) VALUES(?,?,?,0)",
            (key, json.dumps(result), utc_now()),
        )
        self.connection.commit()

    def create_asset(
        self,
        name: str,
        kind: str,
        file_name: str,
        media_type: str,
        contents: bytes,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        name = validate_slug(name)
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,16}", Path(file_name).suffix):
            raise ValueError("Invalid asset file extension.")
        sha256 = hashlib.sha256(contents).hexdigest()
        duplicate = self.connection.execute(
            "SELECT asset_id,version FROM asset_versions WHERE sha256=? ORDER BY version DESC LIMIT 1",
            (sha256,),
        ).fetchone()
        if duplicate:
            existing = self.get_asset(duplicate["asset_id"])
            if existing is not None:
                version = self.connection.execute(
                    "SELECT * FROM asset_versions WHERE asset_id=? AND version=?",
                    (duplicate["asset_id"], duplicate["version"]),
                ).fetchone()
                if version is not None:
                    path = (self.root / version["file_name"]).resolve()
                    if not path.is_relative_to(self.root):
                        raise ValueError("Stored asset path escapes storage root.")
                    if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == version["sha256"]:
                        return {
                            **existing,
                            "version": version["version"],
                            "sha256": version["sha256"],
                            "media_type": version["media_type"],
                            "file_name": Path(version["file_name"]).name,
                            "size_bytes": version["size_bytes"],
                            "metadata": json.loads(version["metadata_json"]),
                            "updated_at": version["created_at"],
                            "path": str(path),
                            "duplicate": True,
                        }

        same_name = self.connection.execute(
            "SELECT * FROM assets WHERE name=? AND kind=? ORDER BY current_version DESC LIMIT 1",
            (name, kind),
        ).fetchone()
        now = utc_now()
        if same_name:
            asset_id = same_name["id"]
            version = int(same_name["current_version"]) + 1
            created_at = same_name["created_at"]
        else:
            asset_id = uuid.uuid4().hex
            version = 1
            created_at = now

        version_directory = (self.assets_root / asset_id).resolve()
        if not version_directory.is_relative_to(self.assets_root):
            raise ValueError("Asset path escapes storage root.")
        version_directory.mkdir(parents=True, exist_ok=True)
        stored_name = f"v{version}_{Path(file_name).name}"
        destination = version_directory / stored_name
        temporary = destination.with_suffix(destination.suffix + ".tmp")
        temporary.write_bytes(contents)
        temporary.replace(destination)
        relative = destination.relative_to(self.root).as_posix()
        metadata_json = json.dumps(metadata, sort_keys=True)

        self.connection.execute(
            "INSERT OR REPLACE INTO assets(id,name,kind,current_version,sha256,media_type,file_name,"
            "size_bytes,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (asset_id, name, kind, version, sha256, media_type, relative, len(contents),
             metadata_json, created_at, now),
        )
        self.connection.execute(
            "INSERT INTO asset_versions(asset_id,version,sha256,media_type,file_name,size_bytes,metadata_json,created_at) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (asset_id, version, sha256, media_type, relative, len(contents), metadata_json, now),
        )
        self.connection.commit()
        return {**self.get_asset(asset_id), "duplicate": False}

    def get_asset(self, asset_id: str) -> dict[str, Any] | None:
        row = self.connection.execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        if row is None:
            return None
        path = (self.root / row["file_name"]).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("Stored asset path escapes storage root.")
        return {
            "id": row["id"], "name": row["name"], "kind": row["kind"],
            "version": row["current_version"], "sha256": row["sha256"],
            "media_type": row["media_type"], "file_name": Path(row["file_name"]).name,
            "size_bytes": row["size_bytes"], "metadata": json.loads(row["metadata_json"]),
            "created_at": row["created_at"], "updated_at": row["updated_at"],
            "path": str(path),
        }

    def list_assets(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT id FROM assets ORDER BY updated_at DESC LIMIT ?", (min(max(limit, 1), 500),)
        )
        return [item for row in rows if (item := self.get_asset(row["id"])) is not None]

    def asset_history(self, asset_id: str) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT * FROM asset_versions WHERE asset_id=? ORDER BY version DESC", (asset_id,)
        )
        return [
            {
                "version": row["version"], "sha256": row["sha256"],
                "media_type": row["media_type"], "file_name": Path(row["file_name"]).name,
                "size_bytes": row["size_bytes"], "metadata": json.loads(row["metadata_json"]),
                "created_at": row["created_at"],
            }
            for row in rows
        ]

    def cache_metrics(self) -> dict[str, int]:
        tasks = self.connection.execute("SELECT COUNT(*) AS n FROM tasks").fetchone()["n"]
        hits = self.connection.execute("SELECT COALESCE(SUM(hits),0) AS n FROM task_cache").fetchone()["n"]
        entries = self.connection.execute("SELECT COUNT(*) AS n FROM task_cache").fetchone()["n"]
        return {"tasks": tasks, "cache_entries": entries, "cache_hits": hits}

    def disk_usage(self) -> dict[str, int]:
        total = 0
        for path in self.assets_root.rglob("*"):
            if path.is_file():
                try:
                    total += path.stat().st_size
                except OSError:
                    continue
        free = 0
        try:
            import shutil
            free = shutil.disk_usage(self.root).free
        except OSError:
            pass
        return {"asset_bytes": total, "free_bytes": free}


__all__ = ["AssetStore", "canonical_hash", "utc_now"]
