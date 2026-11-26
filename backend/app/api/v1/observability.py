"""Read-only, tenant-scoped execution observability."""

import hashlib
import json
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.executions import _factory, _settings
from app.api.v1.schemas import (
    ObservabilityBlockedTask,
    ObservabilityQuestionState,
    ObservationEventResponse,
    ObservationKind,
    ProjectHumanInputResponse,
    ProjectObservabilityResponse,
)
from app.core.auth import check_client_contract
from app.core.identity import Identity, require_business
from app.persistence.exceptions import ID_RE
from app.persistence.models.approval import Approval
from app.persistence.models.brief import Brief
from app.persistence.models.execution_event import ExecutionEvent
from app.persistence.models.project import Project
from app.persistence.models.task import Task
from app.persistence.repositories.concrete import MembershipRepository
from app.persistence.repositories.observability import (
    EventPosition,
    list_project_events,
    task_attempts,
)

router = APIRouter(dependencies=[Depends(check_client_contract)])
_PATH = "/businesses/{business_id}/projects/{project_id}/observability"
_LIMIT = Query(default=50, ge=1, le=100)
IdFilter = Annotated[str | None, Query(pattern=ID_RE.pattern)]


def _position(cursor: str | None, scope: str) -> EventPosition | None:
    if cursor is None:
        return None
    try:
        bound, stamp, key = cursor.split("~", 2)
        if bound != scope:
            raise ValueError
        at = datetime.fromisoformat(stamp)
        prefix, _, underlying_id = key.partition(":")
        record_id = underlying_id if prefix in {"approval_requested", "approval_decided"} else key
        if at.utcoffset() is None or not ID_RE.fullmatch(record_id):
            raise ValueError
        return at, key
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid observability cursor.") from None


async def _check_scope(
    session: AsyncSession, identity: Identity, business: str, project: str
) -> None:
    if not await MembershipRepository().lock_role(session, identity.user_id, business):
        raise HTTPException(status_code=404, detail="Project not found in scope.")
    exists = await session.scalar(
        select(Project.id).where(
            Project.business_id == business,
            Project.id == project,
        )
    )
    if exists is None:
        raise HTTPException(status_code=404, detail="Project not found in scope.")


@router.get(_PATH, response_model=ProjectObservabilityResponse)
async def project_observability(
    business_id: str,
    project_id: str,
    request: Request,
    identity: Annotated[Identity, Depends(require_business)],
    limit: int = _LIMIT,
    cursor: str | None = Query(default=None, min_length=1, max_length=300),
    agent_id: IdFilter = None,
    task_id: IdFilter = None,
    generation: Annotated[int | None, Query(ge=1, le=2_147_483_647)] = None,
    event_type: ObservationKind | None = None,
) -> ProjectObservabilityResponse:
    """Newest first. Reuse the returned cursor with the same filters.

    Executor coverage is best effort. Approval requests and decisions are
    projections, with decision time taken from the authoritative row update.
    """
    async with _factory(request)() as session:
        await _check_scope(session, identity, business_id, project_id)
        if generation is not None and task_id is None:
            raise HTTPException(status_code=422, detail="Generation requires a task_id.")
        filters = (business_id, project_id, task_id, generation, agent_id, event_type)
        scope = hashlib.sha256(json.dumps(filters).encode()).hexdigest()
        before = _position(cursor, scope)
        if generation is not None:
            task = await session.scalar(
                select(Task.id).where(
                    Task.business_id == business_id,
                    Task.project_id == project_id,
                    Task.id == task_id,
                )
            )
            if task is None:
                raise HTTPException(status_code=404, detail="Task not found in scope.")
        rows = await list_project_events(
            session,
            business_id,
            project_id,
            kind=event_type,
            agent_id=agent_id,
            task_id=task_id,
            generation=generation,
            before=before,
            limit=limit + 1,
        )
        attempts = (
            await task_attempts(session, business_id, project_id, task_id)
            if task_id is not None and cursor is None
            else None
        )
        recorded = await session.scalar(
            select(ExecutionEvent.id)
            .where(
                ExecutionEvent.business_id == business_id, ExecutionEvent.project_id == project_id
            )
            .limit(1)
        )
    page = rows[:limit]
    return ProjectObservabilityResponse(
        attempts=attempts,
        items=[
            ObservationEventResponse(
                **row,
                targetIntegration="gmail"
                if (row["tool_name"] or "").startswith("gmail.")
                else None,
            )
            for row in page
        ],
        nextCursor=f"{scope}~{page[-1]['occurred_at'].isoformat()}~{page[-1]['id']}"
        if len(rows) > limit
        else None,
        executionCoverage="partial" if recorded else "no_recorded_events",
        contract=_settings(request).contract_version,
    )


@router.get(_PATH + "/human-input", response_model=ProjectHumanInputResponse)
async def project_human_input(
    business_id: str,
    project_id: str,
    request: Request,
    identity: Annotated[Identity, Depends(require_business)],
    limit: int = _LIMIT,
    after_task_id: IdFilter = None,
) -> ProjectHumanInputResponse:
    """Return linked brief question states and a page of persisted waiting tasks."""
    async with _factory(request)() as session:
        await _check_scope(session, identity, business_id, project_id)
        brief = (
            await session.execute(
                select(Brief.id, Brief.status, Brief.questions, Brief.answers)
                .where(Brief.business_id == business_id, Brief.project_id == project_id)
                .order_by(Brief.created_at.desc(), Brief.id.desc())
                .limit(1)
            )
        ).first()
        statement = (
            select(Task.id, Task.status, Approval.id.label("approval_id"))
            .select_from(Task)
            .outerjoin(
                Approval,
                (Approval.id == Task.approval_gate_id)
                & (Approval.business_id == Task.business_id)
                & (Approval.project_id == Task.project_id),
            )
            .where(Task.business_id == business_id, Task.project_id == project_id)
            .where(Task.status.in_(("waiting_approval", "waiting_assets")))
            .order_by(Task.id)
            .limit(limit + 1)
        )
        if after_task_id is not None:
            statement = statement.where(Task.id > after_task_id)
        tasks = (await session.execute(statement)).all()
    question_count = answered_count = awaiting_count = None
    questions: list[ObservabilityQuestionState] = []
    if brief is not None:
        answered = {
            a["question_id"]
            for a in brief.answers
            if isinstance(a, dict)
            and isinstance(a.get("question_id"), str)
            and isinstance(a.get("text"), str)
            and a["text"].strip()
        }
        unanswered = "awaiting_response" if brief.status == "questions_ready" else "unanswered"
        questions = [
            ObservabilityQuestionState(
                position=index,
                status="answered" if question["id"] in answered else unanswered,
            )
            for index, question in enumerate(brief.questions, start=1)
            if isinstance(question, dict) and isinstance(question.get("id"), str)
        ]
        question_count = len(questions)
        answered_count = sum(question.status == "answered" for question in questions)
        awaiting_count = sum(question.status == "awaiting_response" for question in questions)
    return ProjectHumanInputResponse(
        briefId=brief.id if brief else None,
        questionCount=question_count,
        answeredCount=answered_count,
        awaitingResponseCount=awaiting_count,
        questions=questions,
        blockedTasks=[
            ObservabilityBlockedTask(
                taskId=task.id, status=task.status, approvalId=task.approval_id
            )
            for task in tasks[:limit]
        ],
        nextTaskCursor=tasks[limit - 1].id if len(tasks) > limit else None,
        contract=_settings(request).contract_version,
    )
