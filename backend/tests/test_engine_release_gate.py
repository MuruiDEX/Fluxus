"""Independent worker processes sharing one project and real PostgreSQL locks."""

import asyncio
import multiprocessing
import os
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.execution import worker
from app.persistence.engine import create_engine_from_url, session_factory
from app.persistence.models.project import Project
from app.persistence.models.task import Task
from app.persistence.models.usage import BudgetReservation
from app.usage import pricing
from app.usage.tariffs import Tariff
from tests.factories import BIZ, BIZ_OTHER, make_task, make_world
from tests.test_project_runs import RUN, _seed
from tests.test_scheduler import SETTINGS, _provider, _start


def _replica(url, cap, lanes, directory, interrupt):
    async def run():
        engine = create_engine_from_url(url)
        settings = SETTINGS.model_copy(update={
            "execution_worker_concurrency": lanes,
            "max_active_tasks_per_project": cap,
        })
        if interrupt:
            settings = settings.model_copy(update={
                "execution_lease_ttl_s": 4, "execution_heartbeat_interval_s": 0.5,
            })
        pricing.register_tariff(Tariff("mock", "mock", Decimal("5"), Decimal("10")))

        def gated(_settings):
            provider = _provider()
            complete = provider.complete

            async def call(request):
                marker = directory / f"{os.getpid()}-{uuid4().hex}.call"
                marker.touch()
                while not (directory / "drain").exists() and not marker.with_suffix(".go").exists():
                    await asyncio.sleep(0.05)
                return await complete(request)

            provider.complete = call
            return provider

        run_once = worker.run_once

        async def observed_poll(*args):
            result = await run_once(*args)
            (directory / f"{os.getpid()}.ready").touch()
            return result

        worker.run_once = observed_poll
        stop = asyncio.Event()
        task = asyncio.create_task(worker.serve(session_factory(engine), settings, stop,
                                                provider_factory=gated))
        try:
            while not (directory / "stop").exists():
                await asyncio.sleep(0.1)
        finally:
            stop.set()
            await task
            await engine.dispose()

    asyncio.run(run())


@pytest.mark.parametrize(("cap", "interrupt"), [(2, False), (4, False), (8, False), (16, False),
                                                pytest.param(2, True, id="replica-loss")])
async def test_replica_capacity(cap, interrupt, test_db_url, session, api_client, tmp_path):
    headers = await _seed(session, api_client)
    siblings = ["t_1", *[f"s{i:02}" for i in range(cap)]]
    for task_id in siblings[1:]:
        await make_task(session, task_id, status="not_started")
    await make_task(session, "join", depends_on=siblings, status="not_started")
    await make_world(session, BIZ_OTHER, agent_id="other_agent", project_id="other_project")
    await make_task(session, "other_task", BIZ_OTHER, "other_project", "other_agent",
                    status="not_started")
    await session.commit()
    await _start(api_client, headers)
    ctx = multiprocessing.get_context("spawn")
    replicas = []

    def launch(lanes):
        process = ctx.Process(target=_replica, args=(test_db_url, cap, lanes, tmp_path, interrupt))
        process.start()
        replicas.append(process)

    def calls():
        return sorted(tmp_path.glob("*.call"), key=lambda p: p.stat().st_mtime_ns)

    try:
        launch(cap // 2)
        launch(cap // 2)
        async with asyncio.timeout(90):
            while len(calls()) < cap:
                assert all(p.is_alive() for p in replicas)
                await asyncio.sleep(0.1)
        initial = calls()
        assert len(initial) == cap
        assert len({p.name.split("-")[0] for p in initial}) == 2
        launch(1)
        # Wait until the spare process has polled the saturated project.
        # A sibling is eligible even while all admitted calls remain gated.
        async with asyncio.timeout(30):
            while not (tmp_path / f"{replicas[-1].pid}.ready").exists():
                assert replicas[-1].is_alive()
                await asyncio.sleep(0.1)
        assert len(calls()) == cap
        run = (await api_client.get(RUN)).json()
        assert len(run["activeAttempts"]) == cap
        assert "join" not in {a["taskId"] for a in run["activeAttempts"]}
        other_run = RUN.replace(BIZ, BIZ_OTHER).replace("proj_1", "other_project")
        assert (await api_client.get(other_run)).status_code in (403, 404)
        if interrupt:
            replicas[0].terminate()
            await asyncio.to_thread(replicas[0].join, 10)
            async with asyncio.timeout(35):
                while (await api_client.get(RUN)).json()["state"] != "needs_attention":
                    await asyncio.sleep(0.1)
            (tmp_path / "drain").touch()
            async with asyncio.timeout(30):
                while (await api_client.get(RUN)).json()["activeAttempts"]:
                    await asyncio.sleep(0.1)
            holds = (await session.scalars(select(BudgetReservation))).all()
            assert sorted((h.status, h.attempt_end) for h in holds) == [
                ("ambiguous", "lease_expired"), ("consumed", "completed"),
            ]
            assert len(calls()) == cap
            assert (await session.get(Task, "join")).execution_generation == 0
            assert (await session.get(Task, "other_task")).execution_generation == 0
            return
        initial[-1].with_suffix(".go").touch()
        async with asyncio.timeout(30):
            while len(calls()) <= cap:
                await asyncio.sleep(0.05)
        assert len(calls()) == cap + 1
        (tmp_path / "drain").touch()
        async with asyncio.timeout(60):
            while (await api_client.get(RUN)).json()["state"] != "completed":
                await asyncio.sleep(0.15)
        assert len(calls()) == cap + 2
        holds = (await session.scalars(select(BudgetReservation))).all()
        assert {h.task_id for h in holds} == {*siblings, "join"}
        assert all(h.business_id == BIZ and h.status == "consumed" and h.attempt_end == "completed"
                   and h.execution_generation == 1 for h in holds)
        assert len({h.usage_record_id for h in holds}) == len(holds) == cap + 2
        assert (await session.get(Project, "proj_1")).ai_spent == Decimal("0.10") * len(holds)
    finally:
        (tmp_path / "drain").touch()
        (tmp_path / "stop").touch()
        for process in replicas:
            await asyncio.to_thread(process.join, 12)
            if process.is_alive():
                process.terminate()
                process.join()
