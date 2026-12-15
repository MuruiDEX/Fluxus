"""Store the intent under the Engine task fence, then release the DB for delivery."""

import asyncio
import json
import re
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, select, update

from app.capabilities.registry import get_spec, resolve_grants
from app.capabilities.types import CapabilityContext, CapabilityOwnershipLost, CapabilityResult
from app.integrations.crypto import cipher_for
from app.llm.types import LlmError
from app.persistence.exceptions import new_id
from app.persistence.models.agent import Agent
from app.persistence.models.runtime_device import RuntimeDevice
from app.persistence.models.runtime_operation import RuntimeBinding, RuntimeOperation
from app.persistence.repositories.concrete import TaskRepository

OPERATIONS = {
    "workspace.list",
    "workspace.read",
    "workspace.search",
    "workspace.diff",
    "workspace.create",
    "workspace.edit",
}
WRITES = {"workspace.create", "workspace.edit"}
TERMINAL = {"succeeded", "failed", "expired", "cancelled", "unknown"}
MAX_TEXT = 16_384
WAIT_S = 85
_NAME = re.compile(r"[^<>:\"/\\|?*\x00-\x1f]{1,140}\Z")
_RESERVED = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$", re.I)
_FILES = (".txt", ".md", ".csv", ".json", ".tsv")


class WorkspaceExecutionFailed(LlmError):
    code = "workspace_operation_blocked"


class WorkspaceOutcomeUnknown(WorkspaceExecutionFailed):
    code = "workspace_outcome_unknown"


async def retire_operations(db, business, *scope):
    """Revocation fences queued work permanently, including across a later regrant."""
    await db.execute(
        update(RuntimeOperation)
        .where(
            RuntimeOperation.business_id == business,
            RuntimeOperation.status.not_in(TERMINAL),
            *scope,
        )
        .values(
            status=case((RuntimeOperation.status == "running", "unknown"), else_="cancelled"),
            updated_at=datetime.now(UTC),
        )
    )


def parameters(capability: str, args: dict) -> dict:
    path = args.get("path")
    directory = capability in {"workspace.list", "workspace.search"}
    if (
        not isinstance(path, list)
        or len(path) > 8
        or (path and path[0] not in ("inputs", "outputs", "reports"))
        or any(
            not isinstance(name, str)
            or not _NAME.fullmatch(name)
            or name.startswith(".")
            or name.endswith((".", " "))
            or _RESERVED.fullmatch(name.split(".")[0].rstrip())
            for name in path
        )
        or (not directory and (len(path) < 2 or not path[-1].lower().endswith(_FILES)))
    ):
        raise WorkspaceExecutionFailed("An allowed relative workspace path is required.")
    result = {"path": path}
    if capability in WRITES | {"workspace.diff"}:
        value = args.get("text")
        if not isinstance(value, str) or len(value.encode("utf-8")) > MAX_TEXT or "\x00" in value:
            raise WorkspaceExecutionFailed("The proposed workspace text is invalid or too large.")
        result["text"] = value
    if capability == "workspace.edit":
        revision = args.get("revision")
        if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision):
            raise WorkspaceExecutionFailed("A current workspace file revision is required.")
        result["revision"] = revision
    if capability == "workspace.search":
        query = args.get("query")
        if not isinstance(query, str) or not query.strip() or len(query) > 160:
            raise WorkspaceExecutionFailed("The workspace search query is empty or too large.")
        result["query"] = query
    return result


async def owned(db, operation: RuntimeOperation, *, lock: bool = True) -> bool:
    return await TaskRepository().owned_now(
        db,
        operation.business_id,
        operation.task_id,
        execution_generation=operation.generation,
        lease_owner=operation.lease_owner,
        lock=lock,
    )


async def applicable_binding(
    db, business, project, user, capability, *, device_id=None, lock=False
):
    statement = (
        select(RuntimeBinding)
        .join(RuntimeDevice, RuntimeDevice.id == RuntimeBinding.device_id)
        .where(
            RuntimeBinding.business_id == business,
            RuntimeBinding.project_id == project,
            RuntimeDevice.business_id == business,
            RuntimeDevice.user_id == user,
            RuntimeDevice.revoked_at.is_(None),
            RuntimeBinding.write_allowed.is_(True)
            if capability in WRITES
            else RuntimeBinding.read_allowed.is_(True),
        )
    )
    if device_id is not None:
        statement = statement.where(RuntimeBinding.device_id == device_id)
    if lock:
        statement = statement.with_for_update(read=True, of=(RuntimeDevice, RuntimeBinding))
    return await db.scalar(statement)


async def enqueue(ctx: CapabilityContext, capability: str, args: dict) -> str:
    bound = await applicable_binding(
        ctx.session, ctx.business_id, ctx.project_id, ctx.authorizer_id, capability, lock=True
    )
    agent = await ctx.session.scalar(
        select(Agent)
        .where(
            Agent.id == ctx.agent_id,
            Agent.business_id == ctx.business_id,
            Agent.hired.is_(True),
        )
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if agent is None or get_spec(capability) not in resolve_grants(agent.tools, agent.permissions):
        raise WorkspaceExecutionFailed("Agent workspace access was withdrawn.")
    cipher = cipher_for(ctx.settings)
    if not cipher.configured:
        raise WorkspaceExecutionFailed("Workspace payload encryption is unavailable.")
    if bound is None:
        raise WorkspaceExecutionFailed("No authorized Desktop device for this project.")
    item = new_id()
    now = datetime.now(UTC)
    ctx.session.add(
        RuntimeOperation(
            id=item,
            business_id=ctx.business_id,
            project_id=ctx.project_id,
            task_id=ctx.task_id,
            generation=ctx.execution_generation,
            lease_owner=ctx.lease_owner,
            authorizer_id=ctx.authorizer_id,
            device_id=bound.device_id,
            capability=capability,
            payload=cipher.encrypt(json.dumps(parameters(capability, args), ensure_ascii=False)),
            status="pending",
            created_at=now,
            updated_at=now,
            expires_at=now + timedelta(seconds=WAIT_S),
        )
    )
    return item


async def receive(ctx: CapabilityContext, item: str, capability: str) -> CapabilityResult:
    try:
        while True:
            async with ctx.session.begin():
                operation = await ctx.session.scalar(
                    select(RuntimeOperation)
                    .where(
                        RuntimeOperation.id == item,
                        RuntimeOperation.business_id == ctx.business_id,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                if operation is None or not await owned(ctx.session, operation, lock=False):
                    raise CapabilityOwnershipLost
                if operation.status == "succeeded":
                    result = json.loads(cipher_for(ctx.settings).decrypt(operation.result))
                    return CapabilityResult(capability, True, {**result, "operationId": item})
                if operation.status == "unknown":
                    raise WorkspaceOutcomeUnknown("Check the local file before further action.")
                if operation.status in TERMINAL:
                    raise WorkspaceExecutionFailed(
                        f"Desktop workspace operation ended as {operation.status}."
                    )
                now = datetime.now(UTC)
                if operation.expires_at <= now:
                    operation.status = "unknown" if operation.status == "running" else "expired"
                    operation.updated_at = now
                    uncertain = operation.status == "unknown"
                    break
            await asyncio.sleep(0.25)
    except (asyncio.CancelledError, CapabilityOwnershipLost):
        async with ctx.session.begin():
            operation = await ctx.session.scalar(
                select(RuntimeOperation)
                .where(
                    RuntimeOperation.id == item,
                    RuntimeOperation.business_id == ctx.business_id,
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if operation is not None and operation.status not in TERMINAL:
                operation.status = "unknown" if operation.status == "running" else "cancelled"
                operation.updated_at = datetime.now(UTC)
        raise
    if uncertain:
        raise WorkspaceOutcomeUnknown("Desktop lost contact during the operation.")
    raise WorkspaceExecutionFailed(
        "Desktop went offline or did not confirm the workspace operation."
    )


async def report_artifacts(db, settings, business: str, project: str, tasks: list) -> list[dict]:
    completed = {task.id: task.execution_generation for task in tasks if task.status == "completed"}
    if not completed:
        return []
    rows = await db.scalars(
        select(RuntimeOperation)
        .where(
            RuntimeOperation.business_id == business,
            RuntimeOperation.project_id == project,
            RuntimeOperation.status == "succeeded",
            RuntimeOperation.capability.in_(WRITES),
            RuntimeOperation.task_id.in_(completed),
        )
        .order_by(RuntimeOperation.created_at.desc())
        .limit(200)
    )
    cipher = cipher_for(settings)
    return [
        {**json.loads(cipher.decrypt(row.result)), "operationId": row.id}
        for row in rows
        if row.result and completed[row.task_id] == row.generation
    ][:50]
