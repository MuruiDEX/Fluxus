"""Goal-to-knowledge collaboration via the scoped API and production worker loop."""

import asyncio
import json
from decimal import Decimal

from sqlalchemy import select

from app.execution.worker import serve
from app.llm.mock import MockProvider
from app.llm.types import ProviderError
from app.persistence.engine import session_factory
from app.persistence.models.usage import BudgetReservation
from app.usage import pricing
from app.usage.tariffs import Tariff
from tests.factories import BIZ, make_agent
from tests.test_briefs import _authed, _mocked
from tests.test_finalize import _final_text, _final_url
from tests.test_planning import _make_plannable, _plan, _plan_url
from tests.test_scheduler import SETTINGS


async def test_workforce_handoff(session, api_client, test_engine, monkeypatch):
    headers = await _authed(session, api_client)
    await make_agent(session, "recipient", tools=["task.result", "knowledge.search"])
    await session.commit()
    pricing.register_tariff(Tariff("mock", "mock", Decimal("0.01"), Decimal("0.01")))
    projects = f"/api/v1/businesses/{BIZ}/projects"
    plan = _plan()
    first, second = plan["tasks"]
    second.pop("gate")
    second["owner_agent_id"] = "recipient"

    async def plan_project(plan):
        brief, planner = await _make_plannable(api_client, headers, monkeypatch, [json.dumps(plan)])
        response = await api_client.post(_plan_url(brief), headers=headers)
        assert response.status_code == 200, response.text
        roster = planner.calls[0].messages[-1].content.splitlines()
        assert any("recipient —" in row and "can read task results" in row for row in roster)
        return brief, response.json()

    brief, created = await plan_project(plan)
    tasks = created["tasks"]
    source = next(t["id"] for t in tasks if t["title"] == first["title"])
    target = next(t["id"] for t in tasks if t["title"] == second["title"])
    project = f"{projects}/{created['project']['id']}"
    evidence = "Cohort B returned 27 verified surveys."
    learning = "Use cohort B as the baseline for the next survey."
    error = ProviderError("synthetic rejection")
    error.ambiguous = False

    def tool(name, **arguments):
        return json.dumps({"summary": "Read source", "tool_requests": [
            {"capability": name, "arguments": arguments},
        ]})

    class WorkforceStub(MockProvider):
        async def complete(self, request):
            self.calls.append(request)
            prompt = request.messages[-1].content
            if len(self.calls) == 1:
                raise error
            if prompt.startswith('{"toolResults"'):
                result = json.loads(prompt)["toolResults"][0]
                if result["capability"] == "task.result":
                    summary = "Decision based on evidence: " + result["data"]["summary"]
                else:
                    summary = result["data"]["results"][0]["body"]
                answer = json.dumps({"summary": summary})
            elif second["title"] in prompt:
                ids = json.loads(prompt.split("Completed prerequisite task IDs: ")[1])
                answer = tool("task.result", task_id=ids[0])
            elif "Find prior guidance" in prompt:
                answer = tool("knowledge.search", query="cohort")
            else:
                answer = json.dumps({"summary": evidence})
            return await MockProvider(texts=[answer]).complete(request)

    provider = WorkforceStub()
    stop = asyncio.Event()
    worker = asyncio.create_task(serve(session_factory(test_engine), SETTINGS, stop,
                                       provider_factory=lambda _: provider))

    async def wait_state(path, state):
        async with asyncio.timeout(25):
            while True:
                response = await api_client.get(f"{path}/run")
                assert response.status_code == 200
                if response.json()["state"] == state:
                    return response.json()
                await asyncio.sleep(0.1)

    async def start(path):
        response = await api_client.post(f"{path}/run/start", headers=headers,
                                         json={"expectedVersion": 0})
        assert response.status_code == 200, response.text

    try:
        await start(project)
        failed = await wait_state(project, "needs_attention")
        assert len(provider.calls) == 1 and failed["blockerId"] == source
        retry = await api_client.post(f"{project}/run/retry", headers=headers, json={
            "expectedVersion": failed["version"], "taskId": source, "expectedTaskGeneration": 1,
        })
        assert retry.status_code == 200, retry.text
        await wait_state(project, "completed")
        assert len(provider.calls) == 4
        assert source in provider.calls[2].messages[-1].content
        assert evidence not in provider.calls[2].messages[-1].content
        assert evidence in provider.calls[3].messages[-1].content
        events = (await api_client.get(f"{project}/observability")).json()["items"]
        assert any(e["kind"] == "result_retrieved" and e["taskId"] == target
                   and e["relatedTaskId"] == source and e["actorAgentId"] == "recipient"
                   for e in events)
        holds = (await session.scalars(select(BudgetReservation).where(
            BudgetReservation.task_id == source
        ).order_by(BudgetReservation.execution_generation))).all()
        assert [(h.execution_generation, h.attempt_end) for h in holds] == [
            (1, "failed"), (2, "completed"),
        ]
        report = _final_text(tasks, learnings=[
            {"title": "Survey cohort", "category": "results", "body": learning},
        ])
        _mocked(monkeypatch, MockProvider(texts=[report]))
        final = await api_client.post(_final_url(brief), headers=headers)
        assert final.status_code == 200, final.text
        outputs = {t["id"]: t["summary"] for t in final.json()["report"]["completed_tasks"]}
        assert outputs == {source: evidence, target: f"Decision based on evidence: {evidence}"}

        learned = await api_client.get(f"/api/v1/businesses/{BIZ}/brain", params={
            "source_type": "project_learning", "project_id": created["project"]["id"],
        })
        assert learned.status_code == 200
        (entry,) = learned.json()["items"]
        assert entry["sourceProjectId"] == created["project"]["id"]
        assert entry["sourceProjectTitle"] == created["project"]["title"]
        assert entry["sourceBriefId"] == brief and entry["body"] == learning

        plan["tasks"] = [dict(first, owner_agent_id="recipient", title="Find prior guidance")]
        _, later = await plan_project(plan)
        later_project = f"{projects}/{later['project']['id']}"
        assert later_project != project
        await start(later_project)
        await wait_state(later_project, "completed")
        assert len(provider.calls) == 6 and learning in provider.calls[-1].messages[-1].content
    finally:
        stop.set()
        await worker
