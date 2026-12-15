"""Desktop polls from its authenticated session. Operations are never sent to the web renderer."""

import json
from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict
from sqlalchemy import case, func, select, update
from sqlalchemy.dialects.postgresql import insert

from app.api.v1.executions import _factory, _settings
from app.api.v1.runtime_devices import Member, Proof, _device, _prove, router
from app.capabilities.registry import get_spec, resolve_grants
from app.capabilities.runtime import (
    MAX_TEXT,
    OPERATIONS,
    TERMINAL,
    WRITES,
    applicable_binding,
    owned,
    retire_operations,
)
from app.integrations.crypto import cipher_for
from app.persistence.models.agent import Agent
from app.persistence.models.project import Project
from app.persistence.models.runtime_device import RuntimeDevice
from app.persistence.models.runtime_operation import RuntimeBinding, RuntimeOperation
from app.persistence.models.task import Task


class BindingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    read: bool
    write: bool


class OperationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: Literal["succeeded", "failed", "unknown"]
    data: dict | None = None


class OperationJob(BaseModel):
    id: str
    taskId: str
    generation: int
    operation: str
    arguments: dict
    expiresAt: int


class Delivery(BaseModel):
    job: OperationJob | None = None
    pendingCount: int = 0


class OperationHistory(BaseModel):
    id: str
    startedAt: datetime | None = None
    startedBy: str | None = None
    taskId: str
    generation: int
    capability: str
    state: str


class ProjectRuntimeStatus(BaseModel):
    lastSeenAt: datetime
    read: bool
    write: bool
    pendingLocalApprovals: int
    recoveryRequired: int


@router.get("/project-status/{project_id}", response_model=ProjectRuntimeStatus | None)
async def project_runtime_status(
    business_id: str, project_id: str, request: Request, member: Member
):
    async with _factory(request)() as db:
        await _require_project(db, business_id, project_id)
        registered = (
            await db.execute(
                select(RuntimeBinding, RuntimeDevice)
                .join(RuntimeDevice, RuntimeDevice.id == RuntimeBinding.device_id)
                .where(
                    RuntimeBinding.business_id == business_id,
                    RuntimeBinding.project_id == project_id,
                    RuntimeDevice.business_id == business_id,
                    RuntimeDevice.user_id == member.user_id,
                    RuntimeDevice.revoked_at.is_(None),
                )
            )
        ).one_or_none()
        if registered is None:
            return None
        binding, device = registered
        now = datetime.now(UTC)
        states = dict((await db.execute(
            select(RuntimeOperation.status, func.count())
            .where(
                RuntimeOperation.business_id == business_id,
                RuntimeOperation.project_id == project_id,
                RuntimeOperation.authorizer_id == member.user_id,
                RuntimeOperation.device_id == device.id,
                (RuntimeOperation.status == "unknown")
                | ((RuntimeOperation.status == "running") & (RuntimeOperation.expires_at <= now))
                | (
                    (RuntimeOperation.status == "awaiting_approval")
                    & (RuntimeOperation.expires_at > now)
                ),
            )
            .group_by(RuntimeOperation.status)
        )).all())
        return ProjectRuntimeStatus(
            lastSeenAt=device.last_seen_at, read=binding.read_allowed, write=binding.write_allowed,
            pendingLocalApprovals=states.get("awaiting_approval", 0),
            recoveryRequired=states.get("unknown", 0) + states.get("running", 0),
        )


@router.get("/{device_id}/projects/{project_id}/operations")
async def runtime_history(
    business_id: str,
    device_id: str,
    project_id: str,
    request: Request,
    member: Member,
    proof: Proof,
) -> list[OperationHistory]:
    async with _factory(request)() as db:
        await _registered(db, business_id, member.user_id, device_id, proof)
        await _require_project(db, business_id, project_id)
        rows = await db.scalars(
            _scope(business_id, project_id, member.user_id, device_id)
            .order_by(RuntimeOperation.created_at.desc())
            .limit(30)
        )
        now = datetime.now(UTC)
        return [
            OperationHistory(
                id=row.id,
                startedAt=row.started_at,
                startedBy=row.started_by,
                taskId=row.task_id,
                generation=row.generation,
                capability=row.capability,
                state=row.status
                if row.status in TERMINAL or row.expires_at > now
                else "unknown"
                if row.status == "running"
                else "expired",
            )
            for row in rows
        ]


async def _registered(db, business, owner, device, proof, *, lock=False):
    stmt = _device(business, owner, device)
    value = await db.scalar(stmt.with_for_update(read=True) if lock else stmt)
    _prove(value, proof)


async def _require_project(db, business, project):
    if (
        await db.scalar(
            select(Project.id).where(
                Project.business_id == business,
                Project.id == project,
            )
        )
        is None
    ):
        raise HTTPException(404, "Project unavailable in this scope.")


def _scope(business, project, owner, device):
    return select(RuntimeOperation).where(
        RuntimeOperation.business_id == business,
        RuntimeOperation.project_id == project,
        RuntimeOperation.authorizer_id == owner,
        RuntimeOperation.device_id == device,
    )


async def _current(db, operation):
    active = (
        operation.expires_at > datetime.now(UTC)
        and await applicable_binding(
            db,
            operation.business_id,
            operation.project_id,
            operation.authorizer_id,
            operation.capability,
            device_id=operation.device_id,
        )
        is not None
        and await owned(db, operation)
    )
    if not active:
        return False
    agent = await db.scalar(
        select(Agent)
        .join(Task, Task.owner_agent_id == Agent.id)
        .where(
            Task.id == operation.task_id,
            Task.business_id == operation.business_id,
            Task.project_id == operation.project_id,
            Agent.business_id == operation.business_id,
            Agent.hired.is_(True),
        )
    )
    return agent is not None and get_spec(operation.capability) in resolve_grants(
        agent.tools,
        agent.permissions,
    )


@router.put("/{device_id}/projects/{project_id}")
async def bind_runtime_project(
    business_id: str,
    device_id: str,
    project_id: str,
    request: Request,
    member: Member,
    proof: Proof,
    body: BindingInput,
) -> BindingInput:
    async with _factory(request)() as db, db.begin():
        await _registered(db, business_id, member.user_id, device_id, proof, lock=True)
        # Lock only this project to serialize competing first bindings.
        locked = await db.scalar(
            select(Project.id)
            .where(
                Project.business_id == business_id,
                Project.id == project_id,
            )
            .with_for_update()
        )
        if locked is None:
            raise HTTPException(404, "Project unavailable in this scope.")
        binding = await db.get(RuntimeBinding, (business_id, project_id), with_for_update=True)
        if binding is not None and binding.device_id != device_id:
            # Another member cannot seize a current binding while its device is active.
            from app.persistence.models.runtime_device import RuntimeDevice

            existing = await db.get(RuntimeDevice, binding.device_id)
            if (
                existing
                and not existing.revoked_at
                and (binding.read_allowed or binding.write_allowed)
            ):
                raise HTTPException(
                    409, "Revoke the existing project binding before switching devices."
                )
        if binding is not None:
            removed = set()
            if binding.write_allowed and not body.write:
                removed.update(WRITES)
            if binding.read_allowed and not body.read:
                removed.update(OPERATIONS - WRITES)
            if removed:
                await retire_operations(
                    db,
                    business_id,
                    RuntimeOperation.project_id == project_id,
                    RuntimeOperation.device_id == binding.device_id,
                    RuntimeOperation.capability.in_(removed),
                )
        await db.execute(
            insert(RuntimeBinding)
            .values(
                business_id=business_id,
                project_id=project_id,
                device_id=device_id,
                read_allowed=body.read,
                write_allowed=body.write,
            )
            .on_conflict_do_update(
                index_elements=[RuntimeBinding.business_id, RuntimeBinding.project_id],
                set_=dict(device_id=device_id, read_allowed=body.read, write_allowed=body.write),
            )
        )
    return body


@router.post("/{device_id}/projects/{project_id}/poll")
async def poll_runtime(
    business_id: str,
    device_id: str,
    project_id: str,
    request: Request,
    member: Member,
    proof: Proof,
) -> Delivery:
    async with _factory(request)() as db, db.begin():
        await _registered(db, business_id, member.user_id, device_id, proof, lock=True)
        await _require_project(db, business_id, project_id)
        now = datetime.now(UTC)
        await db.execute(
            update(RuntimeOperation)
            .where(
                RuntimeOperation.business_id == business_id,
                RuntimeOperation.project_id == project_id,
                RuntimeOperation.device_id == device_id,
                RuntimeOperation.authorizer_id == member.user_id,
                RuntimeOperation.status.not_in(TERMINAL),
                RuntimeOperation.expires_at <= now,
            )
            .values(
                status=case((RuntimeOperation.status == "running", "unknown"), else_="expired"),
                updated_at=now,
            )
        )
        pending = _scope(business_id, project_id, member.user_id, device_id).where(
            RuntimeOperation.status.in_(("pending", "delivered", "awaiting_approval")),
            RuntimeOperation.expires_at > now,
        )
        operations = await db.scalars(
            pending.order_by(RuntimeOperation.created_at, RuntimeOperation.id)
            .limit(12)
            .with_for_update(skip_locked=True)
        )
        for operation in operations:
            if not await _current(db, operation):
                operation.status = "cancelled"
                operation.updated_at = datetime.now(UTC)
                continue
            arguments = json.loads(cipher_for(_settings(request)).decrypt(operation.payload))
            operation.status = (
                "awaiting_approval" if operation.capability in WRITES else "delivered"
            )
            operation.updated_at = datetime.now(UTC)
            return Delivery(
                pendingCount=await db.scalar(select(func.count()).select_from(pending.subquery())),
                job=OperationJob(
                    id=operation.id,
                    taskId=operation.task_id,
                    generation=operation.generation,
                    operation=operation.capability,
                    arguments=arguments,
                    expiresAt=int(operation.expires_at.timestamp() * 1000),
                ),
            )
    return Delivery()


async def _delivery(db, business, device, project, owner, proof, item):
    await _registered(db, business, owner, device, proof, lock=True)
    operation = await db.scalar(
        _scope(business, project, owner, device)
        .where(RuntimeOperation.id == item)
        .with_for_update()
    )
    if operation is None:
        raise HTTPException(404, "Workspace operation unavailable in this scope.")
    return operation


@router.post("/{device_id}/projects/{project_id}/operations/{operation_id}/start")
async def start_runtime_operation(
    business_id: str,
    device_id: str,
    project_id: str,
    operation_id: str,
    request: Request,
    member: Member,
    proof: Proof,
) -> dict[str, str]:
    async with _factory(request)() as db, db.begin():
        item = await _delivery(
            db, business_id, device_id, project_id, member.user_id, proof, operation_id
        )
        if item.status not in {"delivered", "awaiting_approval"} or not await _current(db, item):
            raise HTTPException(409, "The workspace operation is no longer startable.")
        # Authenticated device start, not proof of who physically clicked the dialog.
        item.started_by = member.user_id
        item.started_at = datetime.now(UTC)
        item.status = "running"
        item.updated_at = datetime.now(UTC)
    return {"state": "running"}


@router.post("/{device_id}/projects/{project_id}/operations/{operation_id}/result")
async def finish_runtime_operation(
    business_id: str,
    device_id: str,
    project_id: str,
    operation_id: str,
    request: Request,
    member: Member,
    proof: Proof,
    body: OperationResult,
) -> dict[str, str]:
    async with _factory(request)() as db, db.begin():
        item = await _delivery(
            db, business_id, device_id, project_id, member.user_id, proof, operation_id
        )
        if not await _current(db, item):
            raise HTTPException(409, "The task attempt or project permission is no longer active.")
        if item.status in TERMINAL:
            raise HTTPException(409, "The workspace operation already has an outcome.")
        if item.status != "running" and not (
            item.status in {"delivered", "awaiting_approval"} and body.state == "failed"
        ):
            raise HTTPException(409, "The workspace operation did not start.")
        if body.state == "succeeded":
            data = body.data if body.data is not None else {}
            if item.capability in WRITES:
                args = json.loads(cipher_for(_settings(request)).decrypt(item.payload))
                revision, size = data.get("revision"), data.get("bytes")
                proposed = args["text"].encode("utf-8")
                if (
                    revision != sha256(proposed).hexdigest()
                    or type(size) is not int
                    or size != len(proposed)
                ):
                    raise HTTPException(422, "Missing workspace artifact provenance.")
                data = {
                    "path": args["path"],
                    "revision": revision,
                    "bytes": size,
                    "taskId": item.task_id,
                    "generation": item.generation,
                }
            try:
                result = json.dumps(data, ensure_ascii=False, allow_nan=False)
            except (TypeError, ValueError) as exc:
                raise HTTPException(422, "Invalid workspace result.") from exc
            if len(result.encode("utf-8")) > 3 * MAX_TEXT:
                raise HTTPException(422, "The workspace result is too large.")
            item.result = cipher_for(_settings(request)).encrypt(result)
        item.status = body.state
        item.updated_at = datetime.now(UTC)
    return {"state": body.state}
