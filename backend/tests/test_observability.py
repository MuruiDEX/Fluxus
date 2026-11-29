"""Project observability against an isolated PostgreSQL database."""

import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import Settings
from app.execution import observability
from app.execution.executor import ExecutionRequest, execute_task
from app.execution.observability import ExecutionJournal
from app.llm.mock import MockProvider
from app.llm.types import LlmUsage, ProviderError
from app.persistence.engine import session_factory
from app.persistence.models.approval import Approval
from app.persistence.models.brief import Brief
from app.persistence.models.execution_event import ExecutionEvent
from app.persistence.models.membership import Membership
from app.persistence.models.task import Task
from tests.conftest import login_as, seed_operator
from tests.factories import (
    BIZ,
    BIZ_OTHER,
    make_agent,
    make_approval,
    make_project,
    make_task,
    make_world,
)
from tests.factories import agents as agents_repo

PATH = f"/api/v1/businesses/{BIZ}/projects/proj_1/observability"
SECRET = "should-not-appear-in-observability"


async def _timeline(client: httpx.AsyncClient, **params) -> dict:
    response = await client.get(PATH, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _request() -> ExecutionRequest:
    return ExecutionRequest(
        business_id=BIZ,
        project_id="proj_1",
        task_id="t_1",
        settings=Settings(execution_capabilities_enabled=True),
    )


async def test_execution_records_only_safe_metadata_and_real_handoffs(
    session: AsyncSession,
    api_client: httpx.AsyncClient,
) -> None:
    await make_world(session)
    await make_agent(session, "ag_recipient")
    agent = await agents_repo.get(session, BIZ, "ag_1")
    agent.tools = ["task.result", "task.delegate"]
    await make_task(session, status="not_started")
    await make_task(session, "t_done", status="completed", summary=SECRET)
    await seed_operator(session)
    csrf = await login_as(api_client)
    call_specs = [
        {"capability": "task.result", "arguments": {"task_id": "t_done"}, "request_id": SECRET},
        {"capability": "task.result", "arguments": {"task_id": SECRET}},
        {
            "capability": "task.delegate",
            "arguments": {
                "owner_agent_id": "ag_recipient",
                "title": "Review result",
                "notes": SECRET,
            },
        },
        {"capability": SECRET, "arguments": {}},
    ]
    provider = MockProvider(
        texts=[
            json.dumps({"summary": SECRET, "tool_requests": call_specs}),
            json.dumps({"summary": SECRET}),
        ]
    )
    result = await execute_task(session, provider, _request())
    assert result.outcome == "completed"

    timeline = await _timeline(api_client)
    assert timeline["executionCoverage"] == "partial"
    assert timeline["agentMessagesAvailable"] is False
    assert timeline["historicalBackfill"] is False
    assert SECRET not in json.dumps(timeline)
    events = timeline["items"]
    model = [e for e in events if e["kind"] == "model_outcome"]
    assert [(e["callIndex"], e["provider"], e["model"]) for e in model] == [
        (2, "mock", "mock"),
        (1, "mock", "mock"),
    ]
    retained = [e for e in events if e["generation"] is not None]
    assert [e["sequence"] for e in retained] == sorted(
        [e["sequence"] for e in retained],
        reverse=True,
    )
    assert {e["generation"] for e in retained} == {1}
    assert retained[-1]["kind"] == "task_assignment"
    assert retained[-1]["recipientAgentId"] == "ag_1"

    observed_tools = await _timeline(api_client, event_type="tool_outcome", task_id="t_1")
    tool_events = observed_tools["items"]
    assert [(e["toolName"], e["status"]) for e in tool_events] == [
        ("task.delegate", "pending_approval"),
        ("task.result", "failed"),
        ("task.result", "succeeded"),
    ]
    invocations = await _timeline(api_client, event_type="tool_invocation")
    assert {e["callIndex"] for e in tool_events} == {e["callIndex"] for e in invocations["items"]}
    handoffs = await _timeline(api_client, event_type="agent_handoff", agent_id="ag_recipient")
    (handoff,) = handoffs["items"]
    assert handoff["actorAgentId"] == "ag_1"
    assert handoff["recipientAgentId"] == "ag_recipient"
    assert handoff["relatedTaskId"] is not None
    approval_id = handoff["approvalId"]
    retrieved = await _timeline(api_client, event_type="result_retrieved", task_id="t_done")
    assert retrieved["items"][0]["relatedTaskId"] == "t_done"
    scoped = await _timeline(api_client, task_id="t_done", generation=1)
    assert scoped["items"] == scoped["attempts"] == []
    requested = await _timeline(api_client, event_type="approval_requested")
    assert requested["items"][0]["approvalStatus"] == "pending"
    response = await api_client.post(
        f"/api/v1/businesses/{BIZ}/approvals/{approval_id}/approve",
        headers={"X-CSRF-Token": csrf},
    )
    assert response.status_code == 200, response.text
    decided = await _timeline(api_client, event_type="approval_decided")
    assert decided["items"][0]["status"] == "approved"
    assert decided["items"][0]["actorAgentId"] is None
    assert decided["items"][0]["approvalId"] == approval_id
    assert SECRET not in json.dumps(decided)


async def test_retry_uses_new_generation_and_never_duplicates_events(
    session: AsyncSession,
    api_client: httpx.AsyncClient,
    test_engine: AsyncEngine,
) -> None:
    await make_world(session)
    await make_task(session, status="not_started")
    await seed_operator(session)
    await login_as(api_client)
    result = await execute_task(session, MockProvider(errors=[ProviderError(SECRET)]), _request())
    assert result.outcome == "failed"
    provider = MockProvider(
        texts=['{"summary":"Recovered"}'],
        usage=LlmUsage(reported=True, cost_estimate=Decimal("0.13")),
    )
    assert (await execute_task(session, provider, _request())).outcome == "completed"
    before_duplicate = (await _timeline(api_client, task_id="t_1"))["attempts"]
    assert (await execute_task(session, provider, _request())).outcome == "already_completed"
    assert (await _timeline(api_client, task_id="t_1"))["attempts"] == before_duplicate
    rows = (await _timeline(api_client))["items"]
    assert [e["generation"] for e in rows] == [2, 2, 2, 1, 1, 1]
    assert [e["status"] for e in rows if e["kind"] == "model_outcome"] == ["succeeded", "failed"]
    assert SECRET not in json.dumps(rows)
    journal = ExecutionJournal(BIZ, "proj_1", "t_1")
    journal.claim(session_factory(test_engine), "ag_1", 2)
    await journal.persist()
    await journal.persist()
    assert (await _timeline(api_client))["items"] == rows
    for generation in (1, 2):
        query = {"task_id": "t_1", "generation": generation, "limit": 1}
        head = await _timeline(api_client, **query)
        assert [attempt["generation"] for attempt in head["attempts"]] == [2, 1]
        assert all(attempt["admittedAt"] for attempt in head["attempts"])
        assert [a["terminalOutcome"] for a in head["attempts"]] == ["completed", "failed"]
        assert all(
            datetime.fromisoformat(a["completedAt"]).utcoffset() is not None
            for a in head["attempts"]
        )
        assert head["attempts"][1]["failureCode"] == "provider_error"
        assert head["attempts"][1]["confirmedCost"] is None
        assert head["attempts"][0]["confirmedCost"] == "0.13"
        assert head["attempts"][0]["currency"] == "USD"
        cursor = head["nextCursor"]
        for changed in ({"generation": 3}, {"task_id": "t_other"}, {"event_type": "model_outcome"}):
            params = {**query, **changed, "cursor": cursor}
            assert (await api_client.get(PATH, params=params)).status_code == 422
        items = list(head["items"])
        while cursor is not None:
            page = await _timeline(api_client, **query, cursor=cursor)
            items.extend(page["items"])
            cursor = page["nextCursor"]
        assert items == [event for event in rows if event["generation"] == generation]
    assert (await _timeline(api_client, task_id="t_1", generation=99))["items"] == []
    for query in ({"generation": 1}, {"task_id": "t_1", "generation": 0}):
        assert (await api_client.get(PATH, params=query)).status_code == 422


async def test_projection_preserves_scope_keyset_order_and_current_membership(
    session: AsyncSession,
    api_client: httpx.AsyncClient,
    test_engine: AsyncEngine,
) -> None:
    await make_world(session)
    await make_task(session, status="not_started")
    await make_project(session, "proj_same_business")
    await make_task(session, "t_other_project", project_id="proj_same_business")
    await make_world(session, BIZ_OTHER)
    await make_task(
        session,
        "t_other_business",
        biz_id=BIZ_OTHER,
        project_id=f"proj_{BIZ_OTHER}",
        owner_id=f"ag_{BIZ_OTHER}",
    )
    await make_approval(session, gates_task_id="t_1")
    await seed_operator(session)
    await session.execute(
        update(Membership).where(Membership.business_id == BIZ).values(role="member")
    )
    await session.commit()
    await login_as(api_client)
    for business, project, task, agent in [
        (BIZ, "proj_1", "t_1", "ag_1"),
        (BIZ, "proj_same_business", "t_other_project", "ag_1"),
        (BIZ_OTHER, f"proj_{BIZ_OTHER}", "t_other_business", f"ag_{BIZ_OTHER}"),
    ]:
        journal = ExecutionJournal(business, project, task)
        journal.claim(session_factory(test_engine), agent, 1)
        journal.add("model_invocation", "started", call_index=1, provider="mock", model=SECRET)
        await journal.persist()
    at = datetime(2026, 1, 1, tzinfo=UTC)
    await session.execute(update(ExecutionEvent).values(occurred_at=at))
    await session.execute(update(Approval).values(created_at=at))
    await session.commit()

    page = await _timeline(api_client, limit=1)
    items = page["items"]
    while page["nextCursor"] is not None and len(items) <= 3:
        page = await _timeline(api_client, limit=1, cursor=page["nextCursor"])
        items.extend(page["items"])
    assert len(items) == 3
    scoped = {"task_id": "t_1", "generation": 1, "limit": 1}
    first = await _timeline(api_client, **scoped)
    legacy, = first["attempts"]
    assert legacy["terminalOutcome"] is legacy["completedAt"] is legacy["endReason"] is None
    cursor = first["nextCursor"]
    other = PATH.replace("proj_1", "proj_same_business")
    assert (await api_client.get(other, params={**scoped, "cursor": cursor})).status_code == 422
    assert (await _timeline(api_client, **scoped, event_type="approval_requested"))["items"] == []
    # A newer write after page one must not move the older-page boundary.
    journal = ExecutionJournal(BIZ, "proj_1", "t_1")
    journal.claim(session_factory(test_engine), "ag_1", 1)
    journal.add("model_invocation", "started")
    journal.add("model_outcome", "succeeded")
    await journal.persist()
    second = await _timeline(api_client, **scoped, cursor=cursor)
    assert second["nextCursor"] is None
    assert second["items"][0]["id"] in {item["id"] for item in items} - {first["items"][0]["id"]}
    assert [e["id"] for e in items] == sorted({e["id"] for e in items}, reverse=True)
    assert {e["taskId"] for e in items} == {"t_1"}
    assert SECRET not in json.dumps(items)
    assert (await _timeline(api_client, task_id="t_other_project"))["items"] == []
    assert (await _timeline(api_client, task_id="t_other_business"))["items"] == []
    for foreign_task in ("t_other_business", "t_other_project", "t_missing"):
        response = await api_client.get(PATH, params={"task_id": foreign_task, "generation": 1})
        assert response.status_code == 404
    assert (await api_client.get(PATH, params={"limit": 101})).status_code == 422
    assert (await api_client.get(PATH, params={"cursor": "invalid"})).status_code == 422
    assert (await api_client.get(PATH, params={"agent_id": "\0"})).status_code == 422
    misplaced = PATH.replace("/proj_1/", f"/proj_{BIZ_OTHER}/")
    assert (await api_client.get(misplaced)).status_code == 404
    foreign = misplaced.replace(f"/{BIZ}/", f"/{BIZ_OTHER}/")
    assert (await api_client.get(foreign)).status_code == 404
    for out_of_scope in (misplaced, foreign):
        assert (await api_client.get(out_of_scope, params=scoped)).status_code == 404
    await session.execute(delete(Membership).where(Membership.business_id == BIZ))
    await session.commit()
    assert (await api_client.get(PATH)).status_code == 404
    assert (await api_client.get(PATH + "/human-input")).status_code == 404


async def test_historical_project_and_authoritative_human_input(
    session: AsyncSession,
    api_client: httpx.AsyncClient,
) -> None:
    await make_world(session)
    await make_project(session, "proj_same_business")
    await make_approval(session, "ap_other", project_id="proj_same_business")
    await make_task(session, "t_assets", status="waiting_assets", approval_gate_id="ap_other")
    await make_task(session, "t_waiting", status="waiting_approval")
    await make_approval(session, gates_task_id="t_waiting", rationale=SECRET)
    session.add(
        Brief(
            id="brief_obs",
            business_id=BIZ,
            project_id="proj_1",
            goal=SECRET,
            status="questions_ready",
            questions=[{"id": "a", "text": SECRET}, {"id": "b"}],
            answers=[{"question_id": "a", "text": SECRET}],
        )
    )
    await seed_operator(session)
    await login_as(api_client)
    timeline = await _timeline(api_client)
    assert timeline["executionCoverage"] == "no_recorded_events"
    assert [e["kind"] for e in timeline["items"]] == ["approval_requested"]
    response = await api_client.get(PATH + "/human-input", params={"limit": 1})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["briefId"] == "brief_obs"
    assert result["questions"] == [
        {"position": 1, "status": "answered"},
        {"position": 2, "status": "awaiting_response"},
    ]
    assert (result["questionCount"], result["answeredCount"], result["awaitingResponseCount"]) == (
        2,
        1,
        1,
    )
    assert result["blockedTasks"][0]["status"] == "waiting_assets"
    assert result["blockedTasks"][0]["approvalId"] is None
    more = await api_client.get(
        PATH + "/human-input",
        params={
            "limit": 1,
            "after_task_id": result["nextTaskCursor"],
        },
    )
    assert more.json()["blockedTasks"][0]["status"] == "waiting_approval"
    assert more.json()["nextTaskCursor"] is None
    assert SECRET not in response.text + more.text + json.dumps(timeline)


async def test_observation_write_failure_cannot_undo_completed_task(
    session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await make_world(session)
    await make_task(session, status="not_started")
    await session.commit()

    def unavailable(*_args):
        raise RuntimeError(SECRET)

    monkeypatch.setattr(observability, "insert", unavailable)
    result = await execute_task(session, MockProvider(texts=['{"summary":"Done"}']), _request())
    assert result.outcome == "completed"
    assert await session.scalar(select(Task.status).where(Task.id == "t_1")) == "completed"
    assert await session.scalar(select(func.count()).select_from(ExecutionEvent)) == 0
