"""Exercise managed provider routing using real PostgreSQL and the production worker."""

import asyncio
import json
from decimal import Decimal
from functools import partial

import httpx
from pydantic import SecretStr
from sqlalchemy import select

from app.execution.worker import serve
from app.llm.adapters.openai_compat import OpenAICompatProvider
from app.persistence.engine import session_factory
from app.persistence.models.usage import UsageRecord
from app.usage.pricing import register_tariff
from app.usage.tariffs import Tariff
from tests.factories import BIZ, make_agent
from tests.test_briefs import ANSWERS, SUMMARY_TEXT, VALID_TEXT, _authed, _brief_url
from tests.test_finalize import _final_text, _final_url
from tests.test_planning import _plan, _plan_url
from tests.test_scheduler import SETTINGS


async def test_managed_provider_parallel_review_and_later_knowledge(
    session,
    api_client,
    test_engine,
    monkeypatch,
):
    headers = await _authed(session, api_client)
    await make_agent(session, "analyst")
    await make_agent(session, "reviewer", tools=["task.result", "knowledge.search"])
    await session.commit()

    settings = api_client._transport.app.state.settings
    settings.managed_providers_enabled = True
    settings.provider_encryption_key = SecretStr("test-encryption-key-for-workforce")
    denied = await api_client.post(
        _brief_url(), json={"goal": "Survey cohort review"}, headers=headers
    )
    assert denied.status_code == 503 and denied.json()["error"]["code"] == "provider_not_configured"
    root = f"/api/v1/businesses/{BIZ}"
    rate = Decimal("0.001")
    for model in ("lead-test", "analysis-test", "review-test"):
        register_tariff(Tariff("deepseek", model, rate, rate))
    connection = await api_client.post(
        f"{root}/providers",
        headers=headers,
        json={
            "name": "Managed rehearsal",
            "kind": "deepseek",
            "apiKey": "synthetic-workforce-key",
            "model": "lead-test",
        },
    )
    assert connection.status_code == 201, connection.text
    connection_id = connection.json()["id"]
    for agent, model in (
        (None, None),
        ("ag_1", "analysis-test"),
        ("analyst", "analysis-test"),
        ("reviewer", "review-test"),
    ):
        saved = await api_client.put(
            f"{root}/providers/selection",
            headers=headers,
            json={
                "connectionId": connection_id,
                "agentId": agent,
                "model": model,
            },
        )
        assert saved.status_code == 200, saved.text

    plan = _plan()
    plan["project"]["goal"] = "Survey cohort review"
    plan["tasks"] = [
        {"key": "sample", "title": "Check sample", "owner_agent_id": "ag_1"},
        {"key": "margin", "title": "Calculate margin", "owner_agent_id": "analyst"},
        {
            "key": "review",
            "title": "Review both analyses",
            "owner_agent_id": "reviewer",
            "depends_on": ["sample", "margin"],
        },
    ]
    observations = ("27 accepted surveys", "24 percent margin")
    learning = "Use cohort B as the comparison baseline."
    both_started = asyncio.Event()
    arrivals = set()
    lead_outputs = []
    calls = []

    def tools(capability, arguments):
        return json.dumps(
            {
                "summary": "Read evidence",
                "tool_requests": [
                    {"capability": capability, "arguments": row} for row in arguments
                ],
            }
        )

    async def completion(request):
        body = json.loads(request.content)
        model = body["model"]
        assert str(request.url) == "https://api.deepseek.com/chat/completions"
        assert request.headers["authorization"] == "Bearer synthetic-workforce-key"
        assert body["thinking"] == {"type": "disabled"}
        assert body["response_format"] == {"type": "json_object"}
        assert body["max_tokens"] > 0
        call_id = f"rehearsal-provider-{len(calls) + 1}"
        calls.append((model, call_id))
        prompt = body["messages"][-1]["content"]
        if model == "lead-test":
            assert lead_outputs, f"Unexpected Team Lead request in rehearsal: {prompt[:120]}"
            output = lead_outputs.pop(0)
        elif model == "analysis-test":
            fact = observations[0] if "Check sample" in prompt else observations[1]
            arrivals.add(fact)
            if len(arrivals) == 2:
                both_started.set()
            await asyncio.wait_for(both_started.wait(), 10)
            output = json.dumps({"summary": fact})
        elif prompt.startswith('{"toolResults"'):
            if "task.result" in prompt:
                assert all(fact in prompt for fact in observations)
                output = json.dumps({"summary": "Both analyses reviewed"})
            else:
                assert learning in prompt
                output = json.dumps({"summary": learning})
        elif "Review both analyses" in prompt:
            ids = json.loads(prompt.split("Completed prerequisite task IDs: ")[1])
            assert len(ids) == 2
            output = tools("task.result", [{"task_id": item} for item in ids])
        else:
            assert "Retrieve prior cohort guidance" in prompt
            output = tools("knowledge.search", [{"query": "cohort"}])
        return httpx.Response(
            200,
            json={
                "id": call_id,
                "model": model,
                "choices": [{"message": {"content": output}}],
                "usage": {"prompt_tokens": 60, "completion_tokens": 30},
            },
        )

    monkeypatch.setattr(
        "app.llm.connections.OpenAICompatProvider",
        partial(
            OpenAICompatProvider,
            transport=httpx.MockTransport(completion),
        ),
    )

    async def create_project(current_plan):
        lead_outputs.extend((VALID_TEXT, SUMMARY_TEXT, json.dumps(current_plan)))
        intake = await api_client.post(
            _brief_url(), json={"goal": "Survey cohort review"}, headers=headers
        )
        assert intake.status_code == 200, intake.text
        brief = intake.json()["id"]
        answers = await api_client.post(
            f"{_brief_url()}/{brief}/answers",
            json={"answers": ANSWERS},
            headers=headers,
        )
        assert answers.status_code == 200, answers.text
        planned = await api_client.post(_plan_url(brief), headers=headers)
        assert planned.status_code == 200, planned.text
        return brief, planned.json()

    async def run(project):
        path = f"{root}/projects/{project['project']['id']}"
        started = await api_client.post(
            f"{path}/run/start", headers=headers, json={"expectedVersion": 0}
        )
        assert started.status_code == 200, started.text
        async with asyncio.timeout(20):
            while True:
                status = (await api_client.get(f"{path}/run")).json()
                assert status["state"] != "needs_attention", status
                if status["state"] == "completed":
                    return
                await asyncio.sleep(0.1)

    brief, project = await create_project(plan)
    stop = asyncio.Event()
    worker_settings = SETTINGS.model_copy(
        update={
            "managed_providers_enabled": True,
            "provider_encryption_key": settings.provider_encryption_key,
        }
    )
    worker = asyncio.create_task(serve(session_factory(test_engine), worker_settings, stop))
    try:
        await run(project)
        assert arrivals == set(observations)
        report = json.loads(
            _final_text(
                project["tasks"],
                learnings=[
                    {"title": "Survey cohort", "category": "results", "body": learning},
                ],
            )
        )
        report["report"]["goal"] = "Survey cohort review"
        lead_outputs.append(json.dumps(report))
        final = await api_client.post(_final_url(brief), headers=headers)
        assert final.status_code == 200, final.text
        summaries = {task["summary"] for task in final.json()["report"]["completed_tasks"]}
        assert summaries == {*observations, "Both analyses reviewed"}

        brain = await api_client.get(
            f"{root}/brain", params={"project_id": project["project"]["id"]}
        )
        assert any(row["body"] == learning for row in brain.json()["items"])
        plan["tasks"] = [
            {
                "key": "reference",
                "title": "Retrieve prior cohort guidance",
                "owner_agent_id": "reviewer",
            }
        ]
        _, later = await create_project(plan)
        await run(later)

        async with session_factory(test_engine)() as db:
            usage = (
                await db.scalars(select(UsageRecord).where(UsageRecord.business_id == BIZ))
            ).all()
        assert {row.provider for row in usage} == {"deepseek"}
        assert {row.model for row in usage} == {"lead-test", "analysis-test", "review-test"}
        assert {row.provider_request_id for row in usage} >= {call_id for _, call_id in calls[:3]}
        assert all(row.prompt_tokens and row.completion_tokens for row in usage)
    finally:
        stop.set()
        await worker
