"""Same-project managed execution against PostgreSQL with gated provider I/O."""

import asyncio
from dataclasses import replace
from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select, update

from app.execution import executor, scheduler
from app.execution.worker import serve
from app.llm.types import ProviderError
from app.persistence.engine import session_factory
from app.persistence.models.execution_event import ExecutionEvent
from app.persistence.models.project import Project
from app.persistence.models.task import Task
from app.persistence.models.usage import BudgetReservation, UsageRecord
from app.persistence.repositories.concrete import BusinessRepository
from app.usage import pricing
from app.usage.tariffs import Tariff
from tests.factories import BIZ, make_agent, make_task
from tests.test_finalize import _final_url
from tests.test_project_runs import RUN, _command, _seed
from tests.test_scheduler import SETTINGS, _due, _execute_candidate, _provider, _read, _start, _tick


def gated_provider():
    provider = _provider()
    entered, release = asyncio.Event(), asyncio.Event()
    complete = provider.complete

    async def hold(request):
        entered.set()
        await release.wait()
        return await complete(request)

    provider.complete = hold
    return provider, entered, release


@pytest.mark.parametrize("control", [None, "pause", "cancel"])
async def test_parallel_join_and_drain(session, api_client, test_engine, control, monkeypatch):
    headers = await _seed(session, api_client)
    await make_agent(session, "ag_b")
    await make_task(session, "t_b", owner_id="ag_b", status="not_started")
    await make_task(session, "t_join", status="not_started", depends_on=["t_1", "t_b"])
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    a, entered_a, release_a = gated_provider()
    b, entered_b, release_b = gated_provider()
    settled, promote = asyncio.Event(), asyncio.Event()
    finish = scheduler._finish_candidate

    async def wait_before_promotion(factory, candidate, result, settings):
        if candidate.task_id == "t_1":
            settled.set()
            await promote.wait()
        await finish(factory, candidate, result, settings)

    monkeypatch.setattr(scheduler, "_finish_candidate", wait_before_promotion)
    tasks = [asyncio.create_task(_tick(factory, a))]
    try:
        await asyncio.wait_for(entered_a.wait(), 5)
        tasks.append(asyncio.create_task(_tick(factory, b)))
        reads = await asyncio.gather(*(api_client.get(RUN) for _ in range(3)))
        await asyncio.wait_for(entered_b.wait(), 5)
        both = (await api_client.get(RUN)).json()
        assert both["activeTaskId"] == "t_1"
        assert both["activeAttempts"] == [
            {"taskId": "t_1", "agentId": "ag_1", "generation": 1, "status": "working"},
            {"taskId": "t_b", "agentId": "ag_b", "generation": 1, "status": "working"},
        ]
        for response in reads:
            snapshot = response.json()
            assert snapshot["activeTaskId"] == "t_1"
            assert snapshot["activeAttempts"] in (
                both["activeAttempts"][:1],
                both["activeAttempts"],
            )
        async with factory() as db:
            working = (await db.scalars(select(Task).where(Task.status == "working"))).all()
            assert {t.id for t in working} == {"t_1", "t_b"}
            assert len({t.lease_owner for t in working}) == 2
            holds = (await db.scalars(select(BudgetReservation))).all()
            assert {(h.task_id, h.execution_generation, h.status) for h in holds} == {
                ("t_1", 1, "active"),
                ("t_b", 1, "active"),
            }
        if control:
            assert (await _command(api_client, headers, control, 1)).status_code == 200
        other = _provider()
        release_a.set()
        await asyncio.wait_for(settled.wait(), 5)
        draining = (await api_client.get(RUN)).json()
        assert draining["activeTaskId"] == "t_1"  # Outstanding until the worker releases its slot.
        assert draining["activeAttempts"] == both["activeAttempts"][1:]
        promote.set()
        await tasks[0]
        remaining = (await api_client.get(RUN)).json()
        assert remaining["activeTaskId"] == "t_b"
        assert remaining["activeAttempts"] == both["activeAttempts"][1:]
        assert (await _read(factory)).active_task_id == "t_b"
        finalize = await api_client.post(_final_url("brief_1"), headers=headers)
        assert finalize.status_code == 409
        await _due(factory)
        await _tick(factory, other)
        assert not other.calls
    finally:
        promote.set()
        release_a.set()
        release_b.set()
        await asyncio.gather(*tasks)
    if control == "cancel":
        assert (await api_client.get(RUN)).json()["activeAttempts"] == []
        assert (await _read(factory)).state == "cancelled"
        assert not await _tick(factory, other)
    else:
        if control:
            assert (await _command(api_client, headers, "resume", 2)).status_code == 200
        assert await _tick(factory, other)
        assert await _tick(factory, other)
        assert len(other.calls) == 1
        assert (await _read(factory)).state == "completed"
    async with factory() as db:
        holds = (await db.scalars(select(BudgetReservation))).all()
        assert all(h.status == "consumed" for h in holds)
        assert all(h.attempt_end == "completed" and h.attempt_ended_at for h in holds)
        assert (
            len({h.usage_record_id for h in holds})
            == len(holds)
            == (2 if control == "cancel" else 3)
        )
        assignments = (
            await db.execute(
                select(ExecutionEvent.task_id, ExecutionEvent.generation).where(
                    ExecutionEvent.kind == "task_assignment"
                )
            )
        ).all()
        assert sorted(assignments) == sorted((h.task_id, h.execution_generation) for h in holds)


async def test_contending_claims_and_simultaneous_settlement(
    session, api_client, test_engine, monkeypatch
):
    headers = await _seed(session, api_client)
    pricing.register_tariff(Tariff("mock", "mock", Decimal("5"), Decimal("10")))
    for task_id in ["b", "c"]:
        await make_task(session, task_id, status="not_started")
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    scope = await scheduler.claim_due_run(factory)
    first = await scheduler.prepare_candidate(factory, scope, SETTINGS)
    candidates = [replace(first, task_id=task_id) for task_id in ["t_1", "b", "c", "b"]]
    # Bring both transactions to the spend row after each has written its own ledger row.
    barrier = asyncio.Barrier(2)
    recalculate = executor.recalculate_project_spend

    async def settle_together(*args):
        await asyncio.wait_for(barrier.wait(), 10)
        return await recalculate(*args)

    monkeypatch.setattr(executor, "recalculate_project_spend", settle_together)
    flights = []
    gates = []
    for candidate in candidates:
        provider, _, gate = gated_provider()
        gates.append(gate)
        flights.append(asyncio.create_task(_execute_candidate(factory, candidate, provider)))
    try:
        async with asyncio.timeout(10):
            pending = set(flights)
            while len(pending) > 2:
                _, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
        for flight in set(flights) - pending:
            result = flight.result()
            assert result.error_code == "run_candidate_stale" or result.outcome == "already_running"
        assert len((await _read(factory)).active_attempts()) == 2
    finally:
        for gate in gates:
            gate.set()
        results = await asyncio.gather(*flights)
    for candidate, result in zip(candidates, results, strict=True):
        await scheduler._finish_candidate(factory, candidate, result, SETTINGS)
        await scheduler._finish_candidate(factory, candidate, result, SETTINGS)
    async with factory() as db:
        rows = (await db.scalars(select(BudgetReservation))).all()
        assert len(rows) == 2 and all(h.status == "consumed" for h in rows)
        assert len({h.task_id for h in rows}) == len({h.usage_record_id for h in rows}) == 2
        assert await db.scalar(select(func.count()).select_from(UsageRecord)) == 2
        charged = await db.scalar(select(func.sum(UsageRecord.cost_amount)))
        assert (await db.get(Project, "proj_1")).ai_spent == charged == Decimal("0.20")


@pytest.mark.parametrize("extra_slot", [False, True])
async def test_recover_sibling_while_primary_drains(session, api_client, test_engine, extra_slot):
    headers = await _seed(session, api_client)
    if extra_slot:
        await make_task(session, "t_a", status="not_started")
    await make_task(session, "t_b", status="not_started")
    await make_task(session, "z_join", status="not_started", depends_on=["t_1", "t_b"])
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    a, entered_a, release_a = gated_provider()
    b, entered_b, release_b = gated_provider()
    settings = SETTINGS.model_copy(update={"max_active_tasks_per_project": 3 if extra_slot else 2})

    async def tick(provider):
        return await scheduler.run_once(factory, settings, lambda _: provider, asyncio.Event())

    middle, entered_middle, release_middle = gated_provider()
    flights = [asyncio.create_task(tick(a))]
    observer = _provider()
    try:
        await asyncio.wait_for(entered_a.wait(), 5)
        if extra_slot:
            flights.append(asyncio.create_task(tick(middle)))
            await asyncio.wait_for(entered_middle.wait(), 5)
        flights.append(asyncio.create_task(tick(b)))
        await asyncio.wait_for(entered_b.wait(), 5)
        async with factory() as db, db.begin():
            await db.execute(
                update(Task)
                .where(Task.id == "t_b")
                .values(lease_expires_at=func.clock_timestamp() - timedelta(seconds=1))
            )
        before_recovery = (await api_client.get(RUN)).json()
        siblings = ["t_1", "t_a"] if extra_slot else ["t_1"]
        assert [a["taskId"] for a in before_recovery["activeAttempts"]] == siblings
        await _due(factory)
        await tick(observer)
        recovered = await _read(factory)
        live = (await api_client.get(RUN)).json()["activeAttempts"]
        assert [a["taskId"] for a in live] == siblings
        assert recovered.state == "needs_attention"
        if extra_slot:
            assert recovered.extra_slot("t_b").recovered_generation == 2
        else:
            assert recovered.second_recovered_generation == 2
        history = await api_client.get(
            RUN.removesuffix("/run") + "/observability", params={"task_id": "t_b", "generation": 1}
        )
        assert history.status_code == 200
        attempts = history.json()["attempts"]
        assert [entry["generation"] for entry in attempts] == [1]
        assert attempts[0]["reservationStatus"] == "ambiguous"
        assert attempts[0]["endReason"] == "lease_expired"
        assert attempts[0]["terminalOutcome"] is attempts[0]["completedAt"] is None
        assert attempts[0]["confirmedCost"] is None
        release_b.set()
        await flights[-1]
        async with factory() as db:
            assert (await db.get(Task, "t_1")).status == "working"
            target = await db.get(Task, "t_b")
            assert target.execution_generation == 2 and not target.summary
            hold = await db.scalar(
                select(BudgetReservation).where(BudgetReservation.task_id == "t_b")
            )
            assert hold.status == "ambiguous" and hold.usage_record_id is None
            assert (await db.get(Task, "z_join")).execution_generation == 0
        assert not observer.calls
    finally:
        release_middle.set()
        release_a.set()
        release_b.set()
        await asyncio.gather(*flights)
    promoted = await _read(factory)
    assert promoted.active_task_id == "t_b" and promoted.recovered_task_generation == 2
    resolved = await api_client.post(
        f"/api/v1/businesses/{BIZ}/usage/ambiguous-reservations/{hold.id}/confirm-no-charge",
        headers=headers,
        json={
            "taskId": "t_b",
            "executionGeneration": 1,
            "attemptKey": hold.attempt_key,
            "evidence": "Verified the synthetic provider invoice",
            "attestation": True,
        },
    )
    assert resolved.status_code == 200, resolved.text
    settled_history = await api_client.get(
        RUN.removesuffix("/run") + "/observability", params={"task_id": "t_b", "generation": 1}
    )
    reconciled = settled_history.json()["attempts"][0]
    assert reconciled["terminalOutcome"] is reconciled["completedAt"] is None
    assert reconciled["endReason"] == "lease_expired"
    assert reconciled["confirmedCost"] == "0.00"
    await tick(observer)
    run = await _read(factory)
    retry = await _command(
        api_client, headers, "retry", run.version, taskId="t_b", expectedTaskGeneration=2
    )
    assert retry.status_code == 200, retry.text
    for _ in range(3):
        assert await _tick(factory, _provider())
    assert (await _read(factory)).state == "completed"
    async with factory() as db:
        rows = (
            await db.scalars(
                select(BudgetReservation)
                .where(BudgetReservation.task_id == "t_b")
                .order_by(BudgetReservation.execution_generation)
            )
        ).all()
        assert [(h.execution_generation, h.status) for h in rows] == [
            (1, "released"),
            (3, "consumed"),
        ]


async def test_budget_refuses_second_branch_before_provider(session, api_client, test_engine):
    headers = await _seed(session, api_client)
    await make_task(session, "t_b", status="not_started")
    await session.commit()
    pricing.register_tariff(Tariff("mock", "mock", Decimal("5"), Decimal("10")))
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    provider, entered, release = gated_provider()
    flight = asyncio.create_task(_tick(factory, provider))
    second = _provider()
    try:
        await asyncio.wait_for(entered.wait(), 5)
        async with factory() as db, db.begin():
            hold = await db.scalar(select(BudgetReservation))
            assert hold.amount > 0
            await BusinessRepository().update(db, BIZ, BIZ, {"ai_budget": hold.amount})
        await _tick(factory, second)
        assert not second.calls
        assert (await _read(factory)).reason_code == "budget_exceeded"
    finally:
        release.set()
        await flight
    async with factory() as db:
        assert (await db.get(Task, "t_b")).execution_generation == 0
        assert (await db.scalars(select(BudgetReservation.status))).all() == ["consumed"]


async def test_failed_branch_blocks_join_and_retry_waits_for_sibling(
    session, api_client, test_engine
):
    headers = await _seed(session, api_client)
    await make_task(session, "t_b", status="not_started")
    await make_task(session, "z_join", status="not_started", depends_on=["t_1", "t_b"])
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    healthy, entered, release = gated_provider()
    flight = asyncio.create_task(_tick(factory, healthy))
    error = ProviderError("synthetic rejection")
    error.ambiguous = False
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert await _tick(factory, _provider(errors=[error]))
        failed = await _read(factory)
        assert (failed.reason_code, failed.blocker_id, failed.active_task_id) == (
            "task_failed",
            "t_b",
            "t_1",
        )
        response = await _command(
            api_client, headers, "retry", failed.version, taskId="t_b", expectedTaskGeneration=1
        )
        assert response.status_code == 409
    finally:
        release.set()
        await flight
    async with factory() as db:
        assert (await db.get(Task, "t_1")).status == "completed"
        assert (await db.get(Task, "z_join")).execution_generation == 0
    run = await _read(factory)
    response = await _command(
        api_client, headers, "retry", run.version, taskId="t_b", expectedTaskGeneration=1
    )
    assert response.status_code == 200, response.text
    provider = _provider(2)
    for _ in range(3):
        assert await _tick(factory, provider)
    assert len(provider.calls) == 2 and (await _read(factory)).state == "completed"


async def test_restart_recovers_both_lanes_and_requires_two_explicit_retries(
    session, api_client, test_engine
):
    headers = await _seed(session, api_client)
    await make_task(session, "t_b", status="not_started")
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    a, entered_a, release_a = gated_provider()
    b, entered_b, release_b = gated_provider()
    providers = iter([a, b])
    stop = asyncio.Event()
    worker = asyncio.create_task(
        serve(factory, SETTINGS, stop, provider_factory=lambda _: next(providers))
    )
    observer = _provider()
    try:
        await asyncio.wait_for(asyncio.gather(entered_a.wait(), entered_b.wait()), 10)
        stop.set()
        async with factory() as db, db.begin():
            await db.execute(
                update(Task)
                .where(Task.status == "working")
                .values(lease_expires_at=func.clock_timestamp() - timedelta(seconds=1))
            )
        await _due(factory)
        await _tick(factory, observer)
        run = await _read(factory)
        assert run.recovered_task_generation == run.second_recovered_generation == 2
    finally:
        stop.set()
        release_a.set()
        release_b.set()
        await worker
    async with factory() as db:
        holds = (await db.scalars(select(BudgetReservation))).all()
        assert len(holds) == 2 and all(h.status == "ambiguous" for h in holds)
    for hold in holds:
        response = await api_client.post(
            f"/api/v1/businesses/{BIZ}/usage/ambiguous-reservations/{hold.id}/confirm-no-charge",
            headers=headers,
            json={
                "taskId": hold.task_id,
                "executionGeneration": 1,
                "attemptKey": hold.attempt_key,
                "evidence": "Verified synthetic invoice",
                "attestation": True,
            },
        )
        assert response.status_code == 200, response.text
    retried = set()
    for _ in range(2):
        await _tick(factory, observer)
        run = await _read(factory)
        assert run.reason_code == "retry_required" and run.blocker_id not in retried
        retried.add(run.blocker_id)
        response = await _command(
            api_client,
            headers,
            "retry",
            run.version,
            taskId=run.blocker_id,
            expectedTaskGeneration=2,
        )
        assert response.status_code == 200, response.text
        assert await _tick(factory, _provider())
    assert not observer.calls
    assert retried == {"t_1", "t_b"}
    assert await _tick(factory, observer)
    assert (await _read(factory)).state == "completed"


async def test_four_slots_fence_capacity_and_promote(session, api_client, test_engine):
    headers = await _seed(session, api_client)
    for key in ("t_b", "t_c", "t_d", "t_e"):
        await make_task(session, key, status="not_started")
    await session.commit()
    await _start(api_client, headers)
    factory = session_factory(test_engine)
    settings = SETTINGS.model_copy(update={"max_active_tasks_per_project": 4})

    async def tick(provider):
        await _due(factory)
        return await scheduler.run_once(factory, settings, lambda _: provider, asyncio.Event())

    gates = [gated_provider() for _ in range(4)]
    flights = []
    try:
        for provider, entered, _ in gates:
            flights.append(asyncio.create_task(tick(provider)))
            await asyncio.wait_for(entered.wait(), 10)
        extra = _provider()
        await tick(extra)
        assert not extra.calls
        assert len((await api_client.get(RUN)).json()["activeAttempts"]) == 4
        for index in (2, 0, 3, 1):
            gates[index][2].set()
            await flights[index]
            live = (await api_client.get(RUN)).json()["activeAttempts"]
            assert len(live) == sum(not gate[2].is_set() for gate in gates)
        await tick(extra)
        assert len(extra.calls) == 1
        async with factory() as db:
            holds = (await db.scalars(select(BudgetReservation))).all()
            assert len(holds) == 5
            assert all(h.attempt_end == "completed" and h.status == "consumed" for h in holds)
    finally:
        for _, _, release in gates:
            release.set()
        await asyncio.gather(*flights)
