"""Keyset-paged execution metadata and projections of authoritative approval records."""

from datetime import datetime
from typing import Any

from sqlalchemy import Integer, String, func, literal, or_, select, tuple_, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.persistence.models.agent import Agent
from app.persistence.models.approval import Approval
from app.persistence.models.execution_event import ExecutionEvent
from app.persistence.models.task import Task
from app.persistence.models.usage import BudgetReservation, UsageReconciliation, UsageRecord

EventPosition = tuple[datetime, str]
_EXECUTION_FIELDS = (
    "id",
    "kind",
    "status",
    "occurred_at",
    "task_id",
    "related_task_id",
    "actor_agent_id",
    "recipient_agent_id",
    "generation",
    "sequence",
    "call_index",
    "tool_name",
    "provider",
    "model",
)


def _cutoff(at, event_id, before: EventPosition | None):
    return literal(True) if before is None else tuple_(at, event_id) < tuple_(*before)


def _approvals(
    business_id: str,
    project_id: str,
    *,
    decided: bool,
    agent_id: str | None,
    task_id: str | None,
    before: EventPosition | None,
    limit: int,
):
    kind = "approval_decided" if decided else "approval_requested"
    at = Approval.updated_at if decided else Approval.created_at
    event_id = literal(kind + ":") + Approval.id
    statement = (
        select(
            event_id.label("id"),
            literal(kind).label("kind"),
            (Approval.status if decided else literal("pending")).label("status"),
            at.label("occurred_at"),
            Task.id.label("task_id"),
            literal(None, String).label("related_task_id"),
            (literal(None, String) if decided else Agent.id).label("actor_agent_id"),
            (Agent.id if decided else literal(None, String)).label("recipient_agent_id"),
            *(
                literal(None, Integer).label(name)
                for name in ("generation", "sequence", "call_index")
            ),
            *(literal(None, String).label(name) for name in ("tool_name", "provider", "model")),
            Approval.id.label("approval_id"),
            Approval.status.label("approval_status"),
        )
        .select_from(Approval)
        .outerjoin(
            Task,
            (Task.id == Approval.gates_task_id)
            & (Task.business_id == Approval.business_id)
            & (Task.project_id == Approval.project_id),
        )
        .outerjoin(
            Agent,
            (Agent.id == Approval.requested_by_agent_id)
            & (Agent.business_id == Approval.business_id),
        )
        .where(Approval.business_id == business_id, Approval.project_id == project_id)
        .where(_cutoff(at, event_id, before))
        .order_by(at.desc(), Approval.id.desc())
        .limit(limit)
    )
    if decided:
        statement = statement.where(Approval.status.in_(("approved", "rejected")))
    if task_id is not None:
        statement = statement.where(Task.id == task_id)
    if agent_id is not None:
        statement = statement.where(Agent.id == agent_id)
    return statement


async def list_project_events(
    session: AsyncSession,
    business_id: str,
    project_id: str,
    *,
    kind: str | None,
    agent_id: str | None,
    task_id: str | None,
    generation: int | None = None,
    before: EventPosition | None,
    limit: int,
) -> list[dict[str, Any]]:
    sources = []
    if kind not in {"approval_requested", "approval_decided"}:
        event = ExecutionEvent
        statement = (
            select(
                *(getattr(event, name) for name in _EXECUTION_FIELDS),
                Approval.id.label("approval_id"),
                Approval.status.label("approval_status"),
            )
            .select_from(event)
            .outerjoin(
                Approval,
                (Approval.id == event.approval_id)
                & (Approval.business_id == event.business_id)
                & (Approval.project_id == event.project_id),
            )
            .where(event.business_id == business_id, event.project_id == project_id)
            .where(_cutoff(event.occurred_at, event.id, before))
            .order_by(event.occurred_at.desc(), event.id.desc())
            .limit(limit)
        )
        if kind is not None:
            statement = statement.where(event.kind == kind)
        if agent_id is not None:
            statement = statement.where(
                or_(event.actor_agent_id == agent_id, event.recipient_agent_id == agent_id)
            )
        if generation is not None:
            statement = statement.where(event.task_id == task_id, event.generation == generation)
        elif task_id is not None:
            statement = statement.where(
                or_(event.task_id == task_id, event.related_task_id == task_id)
            )
        sources.append(statement)
    for approval_kind, decided in (("approval_requested", False), ("approval_decided", True)):
        if generation is None and kind in {None, approval_kind}:
            sources.append(
                _approvals(
                    business_id,
                    project_id,
                    decided=decided,
                    agent_id=agent_id,
                    task_id=task_id,
                    before=before,
                    limit=limit,
                )
            )
    if not sources:
        return []
    merged = (union_all(*sources) if len(sources) > 1 else sources[0]).subquery()
    result = await session.execute(
        select(merged).order_by(merged.c.occurred_at.desc(), merged.c.id.desc()).limit(limit)
    )
    return [dict(row) for row in result.mappings()]


async def task_attempts(
    session: AsyncSession, business: str, project: str, task: str
) -> list[dict[str, Any]]:
    event = ExecutionEvent
    generations = await session.scalars(
        select(event.generation)
        .distinct()
        .where(event.business_id == business, event.project_id == project, event.task_id == task)
    )
    attempts = {generation: {"generation": generation} for generation in generations}
    hold, usage, decision = BudgetReservation, UsageRecord, UsageReconciliation
    rows = await session.execute(
        select(
            hold.execution_generation,
            hold.created_at,
            hold.attempt_end,
            hold.failure_code,
            hold.attempt_ended_at,
            hold.status,
            func.coalesce(usage.cost_amount, decision.amount),
            func.coalesce(usage.currency, decision.currency),
            func.count().over(partition_by=hold.execution_generation),
        )
        .select_from(hold)
        .outerjoin(
            decision,
            (decision.reservation_id == hold.id)
            & (decision.business_id == business)
            & (decision.project_id == project)
            & (decision.task_id == task)
            & (decision.execution_generation == hold.execution_generation)
            & (decision.outcome == "no_charge"),
        )
        .outerjoin(
            usage,
            (usage.id == hold.usage_record_id)
            & (usage.business_id == business)
            & (usage.project_id == project)
            & (usage.task_id == task)
            & (usage.usage_status == "confirmed")
            & hold.status.in_(("consumed", "reconciled")),
        )
        .where(
            hold.business_id == business,
            hold.project_id == project,
            hold.task_id == task,
            hold.execution_generation.is_not(None),
        )
    )
    for generation, admitted, end, failure_code, ended_at, status, cost, currency, count in rows:
        if count != 1:
            # The scheduler also requires exactly one hold for a claimed generation.
            attempts[generation] = {"generation": generation}
            continue
        attempts[generation] = dict(
            generation=generation,
            admittedAt=admitted,
            failureCode=failure_code,
            terminalOutcome=end if end in ("completed", "failed") else None,
            completedAt=ended_at if end in ("completed", "failed") else None,
            endReason=end if end in ("lease_expired", "reverted") else None,
            reservationStatus=status,
            confirmedCost=cost,
            currency=currency,
        )
    return [attempts[key] for key in sorted(attempts, reverse=True)]
