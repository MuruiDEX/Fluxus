"""Scoped conversation, planning and business proposals through the real API."""

import json
from decimal import Decimal

from sqlalchemy import select

from app.llm.mock import MockProvider
from app.persistence.models.membership import Membership
from app.persistence.models.usage import UsageRecord
from app.usage.pricing import register_tariff
from app.usage.tariffs import Tariff
from tests.factories import BIZ, BIZ_OTHER
from tests.test_briefs import ANSWERS, SUMMARY_TEXT, VALID_TEXT, _authed, _mocked
from tests.test_finalize import _final_text, _settle
from tests.test_planning import PLAN_TEXT

BASE = f"/api/v1/businesses/{BIZ}"
CHAT = BASE + "/conversation"


class DeterministicProvider(MockProvider):
    name = "test-conversation"
    _default_model = "fixture/conversation"


async def test_conversational_brief_keeps_explicit_route_across_stages(
    session, api_client, monkeypatch
):
    headers = await _authed(session, api_client)
    provider = DeterministicProvider(texts=["Let's plan.", VALID_TEXT, SUMMARY_TEXT, PLAN_TEXT])
    calls = []

    async def selected(
        _session, _settings, business_id, *, connection_id=None, model_override=None
    ):
        assert business_id == BIZ
        assert (connection_id, model_override) == ("selected-connection", "fixture/conversation")
        calls.append(connection_id)
        return provider

    monkeypatch.setattr(api_client._transport.app.state.settings, "managed_providers_enabled", True)
    monkeypatch.setattr("app.api.v1.briefs.load_business_provider", selected)
    route = {"connectionId": "selected-connection", "model": "fixture/conversation"}
    turn = await api_client.post(
        CHAT, headers=headers, json={"expectedVersion": 0, "mode": "plan", "text": "Grow", **route}
    )
    assert turn.status_code == 200, turn.text
    created = await api_client.post(
        BASE + "/briefs", headers=headers, json={"goal": "Grow", "conversationVersion": 1, **route}
    )
    assert created.status_code == 200, created.text
    brief = BASE + "/briefs/" + created.json()["id"]
    answers = await api_client.post(brief + "/answers", headers=headers, json={"answers": ANSWERS})
    assert answers.status_code == 200, answers.text
    plan = await api_client.post(brief + "/plan", headers=headers)
    assert plan.status_code == 200, plan.text
    tasks = plan.json()["tasks"]
    await _settle(session, tasks, plan.json()["approvals"])
    register_tariff(
        Tariff(provider.name, provider._default_model, Decimal("0.04"), Decimal("0.05"))
    )
    provider._texts.append(_final_text(tasks, goal="Grow"))
    membership = await session.get(Membership, ("u_operator", BIZ))
    membership.role = "member"
    await session.commit()
    denied = await api_client.post(brief + "/finalize", headers=headers)
    assert denied.status_code == 403
    assert len(calls) == 4
    membership.role = "owner"
    await session.commit()
    report = await api_client.post(brief + "/finalize", headers=headers)
    assert report.status_code == 200, report.text
    membership.role = "member"
    await session.commit()
    replay = await api_client.post(brief + "/finalize", headers=headers)
    assert replay.json() == report.json()
    assert calls == ["selected-connection"] * 5


async def test_conversation_limit_preserves_history_and_skips_provider(
    session, api_client, monkeypatch
):
    headers = await _authed(session, api_client)
    provider = DeterministicProvider(texts=["Initial answer"])
    _mocked(monkeypatch, provider)
    monkeypatch.setattr("app.api.v1.conversations.HISTORY_LIMIT", 2)
    turn = await api_client.post(CHAT, headers=headers, json={"expectedVersion": 0, "text": "Goal"})
    assert turn.status_code == 200, turn.text
    assert len(turn.json()["messages"]) == 2

    rejected = await api_client.post(
        CHAT, headers=headers, json={"expectedVersion": 1, "text": "Continue"}
    )
    assert rejected.status_code == 409
    assert (
        rejected.json()["error"]["message"] == "This conversation reached its saved-message limit."
    )
    assert (await api_client.get(CHAT)).json() == turn.json()
    assert len(provider.calls) == 1


async def test_conversation_adopts_project_and_bounds_planning_context(
    session,
    api_client,
    monkeypatch,
):
    headers = await _authed(session, api_client)
    provider = DeterministicProvider(
        texts=[
            "Let's define the audience.",
            "We'll use the cohort.",
            VALID_TEXT,
            SUMMARY_TEXT,
            PLAN_TEXT,
        ]
    )
    _mocked(monkeypatch, provider)
    initial = await api_client.get(CHAT)
    assert initial.json()["messages"] == []
    assert (
        await api_client.post(CHAT, json={"expectedVersion": 0, "text": "Goal"})
    ).status_code == 403
    for version, goal in enumerate(("Analyze conversion", "Use the spring cohort")):
        turn = await api_client.post(
            CHAT,
            headers=headers,
            json={
                "expectedVersion": version,
                "text": goal,
                "mode": "plan",
                "context": {"agentIds": ["ag_1"]},
            },
        )
        assert turn.status_code == 200, turn.text
        assert turn.json()["version"] == version + 1
    prompt = json.loads(provider.calls[1].messages[-1].content)
    assert prompt["request"] == "Use the spring cohort"
    assert prompt["history"][0]["text"] == "Analyze conversion"
    assert prompt["context"]["selected_agents"][0]["id"] == "ag_1"
    assert (await api_client.get(BASE + "/projects")).json()["total"] == 1
    stale = await api_client.post(
        CHAT,
        headers=headers,
        json={
            "expectedVersion": 0,
            "text": "Stale",
        },
    )
    assert stale.status_code == 409 and len(provider.calls) == 2

    created = await api_client.post(
        BASE + "/briefs",
        headers=headers,
        json={
            "goal": "Analyze conversion for the spring cohort",
            "conversationVersion": 2,
        },
    )
    assert created.status_code == 200, created.text
    brief = BASE + "/briefs/" + created.json()["id"]
    answered = await api_client.post(brief + "/answers", headers=headers, json={"answers": ANSWERS})
    assert answered.status_code == 200, answered.text
    plan = await api_client.post(brief + "/plan", headers=headers)
    assert plan.status_code == 200, plan.text
    assert "Use the spring cohort" in provider.calls[-1].messages[-1].content
    project_id = plan.json()["project"]["id"]
    restored = await api_client.get(CHAT, params={"projectId": project_id})
    assert restored.json()["messages"] == turn.json()["messages"]
    assert (await api_client.get(CHAT)).json()["messages"] == []
    assert (
        await api_client.get(CHAT.replace(BIZ, BIZ_OTHER), params={"projectId": project_id})
    ).status_code == 404
    rows = await session.scalars(select(UsageRecord).where(UsageRecord.call_kind == "conversation"))
    assert len(rows.all()) == 2


async def test_architect_proposal_has_no_creation_effect(session, api_client, monkeypatch):
    headers = await _authed(session, api_client)
    proposal = {
        "name": "Workshop",
        "industry": "Repair",
        "context": "Repair small appliances.",
        "team": ["Operations analyst"],
        "workspace": "Store intake summaries in project folders.",
    }
    provider = DeterministicProvider(
        texts=[
            json.dumps({"reply": "What repairs do you take?", "proposal": None}),
            json.dumps({"reply": "Here is the proposal.", "proposal": proposal}),
        ]
    )
    _mocked(monkeypatch, provider)
    for version, goal in enumerate(("Start a repair studio", "We fix small appliances")):
        response = await api_client.post(
            CHAT + "?architect=true",
            headers=headers,
            json={
                "expectedVersion": version,
                "text": goal,
                "context": {
                    "businessType": "Service",
                    "importIntent": "Bring our existing process",
                },
            },
        )
        assert response.status_code == 200, response.text
    assert response.json()["proposal"] == proposal
    for request in provider.calls:
        structured = request.structured
        assert structured.mode == "json_schema" and structured.strict
        schema = structured.schema
        assert set(schema["required"]) == {"reply", "proposal"}
        assert schema["additionalProperties"] is False
        assert {"type": "null"} in schema["properties"]["proposal"]["anyOf"]
        profile = schema["$defs"]["BusinessProposal"]
        assert set(profile["required"]) == set(proposal)
        assert profile["properties"]["team"]["items"]["type"] == "string"
    assert (await api_client.get(CHAT + "?architect=true")).json() == response.json()
    assert (await api_client.get("/api/v1/auth/me")).json()["businesses"] == [BIZ]
    approved = await api_client.post(
        "/api/v1/businesses",
        headers=headers,
        json={
            "name": "Edited Workshop",
            "industry": proposal["industry"],
            "context": proposal["context"],
        },
    )
    assert approved.status_code == 201, approved.text
    assert approved.json()["name"] == "Edited Workshop"
    assert (await api_client.get(f"/api/v1/businesses/{approved.json()['id']}/agents")).json()[
        "total"
    ] == 0


async def test_stream_turn_saves_only_final_answer(session, api_client, monkeypatch):
    headers = await _authed(session, api_client)
    provider = DeterministicProvider(chunks=[["Hello", " world"]])
    _mocked(monkeypatch, provider)
    turn = {"expectedVersion": 0, "text": "Hello", "stream": True}
    response = await api_client.post(CHAT, headers=headers, json=turn)
    assert response.status_code == 200, response.text
    frames = [json.loads(line) for line in response.text.splitlines()]
    assert frames[:-1] == [{"delta": "Hello"}, {"delta": " world"}]
    saved = (await api_client.get(CHAT)).json()
    assert frames[-1]["thread"] == saved
    assert saved["messages"][-1]["text"] == "Hello world"
    assert (await api_client.post(CHAT, headers=headers, json=turn)).status_code == 409
    assert len(provider.calls) == 1
    assert len((await session.scalars(select(UsageRecord))).all()) == 1


async def test_conversation_instructions_are_bounded_and_scoped(session, api_client, monkeypatch):
    headers = await _authed(session, api_client)
    provider = DeterministicProvider(texts=["Understood"])
    _mocked(monkeypatch, provider)
    turn = {"expectedVersion": 0, "text": "Review", "context": {"instructions": "x" * 601}}
    assert (await api_client.post(CHAT, headers=headers, json=turn)).status_code == 422
    assert not provider.calls
    turn["context"]["instructions"] = "Use metric units"
    result = await api_client.post(CHAT, headers=headers, json=turn)
    assert result.status_code == 200
    assert result.json()["context"]["instructions"] == "Use metric units"
    prompt = json.loads(provider.calls[0].messages[-1].content)
    assert prompt["context"]["selected_context"]["instructions"] == "Use metric units"


async def test_broken_stream_never_commits_partial_text(session, api_client, monkeypatch):
    from app.llm.types import LlmChunk

    class Broken(DeterministicProvider):
        async def stream(self, request):
            yield LlmChunk(delta="Incomplete")

    headers = await _authed(session, api_client)
    _mocked(monkeypatch, Broken())
    response = await api_client.post(
        CHAT, headers=headers, json={"expectedVersion": 0, "text": "Check", "stream": True}
    )
    frames = [json.loads(line) for line in response.text.splitlines()]
    assert frames[0] == {"delta": "Incomplete"}
    assert frames[-1]["error"]["status"] == 502
    assert (await api_client.get(CHAT)).json()["messages"] == []


async def test_turn_attachment_is_one_turn_only(session, api_client, monkeypatch):
    from hashlib import sha256

    headers = await _authed(session, api_client)
    provider = DeterministicProvider(texts=["Read", "Next"])
    _mocked(monkeypatch, provider)
    text = "synthetic local information"
    attachment = {
        "path": ["inputs", "sample.txt"],
        "text": text,
        "revision": sha256(text.encode()).hexdigest(),
    }
    body = {"text": "Analyze", "expectedVersion": 0, "attachment": attachment}
    assert (await api_client.post(CHAT, headers=headers, json=body)).status_code == 422
    url = CHAT + "?projectId=proj_1"
    for invalid in ({"path": ["..", "sample.txt"]}, {"text": "tampered"}, {"text": "a" * 6001}):
        response = await api_client.post(
            url, headers=headers, json={**body, "attachment": {**attachment, **invalid}}
        )
        assert response.status_code == 422
        assert attachment["text"] not in response.text and "tampered" not in response.text
    assert not provider.calls
    response = await api_client.post(url, headers=headers, json=body)
    assert response.status_code == 200
    assert text in provider.calls[0].messages[-1].content
    assert text not in response.text
    assert text not in (await api_client.get(url)).text
    response = await api_client.post(
        url, headers=headers, json={"expectedVersion": 1, "text": "Next"}
    )
    assert response.status_code == 200
    assert text not in provider.calls[1].messages[-1].content


async def test_proposed_agent_needs_confirmation_and_is_idempotent(
    session, api_client, monkeypatch
):
    from app.persistence.models.agent import Agent
    from app.persistence.models.provider_connection import ProviderConnection

    headers = await _authed(session, api_client)
    monkeypatch.setattr(api_client._transport.app.state.settings, "managed_providers_enabled", True)

    async def selected(*args, **kwargs):
        return provider

    monkeypatch.setattr("app.api.v1.briefs.load_business_provider", selected)
    session.add(
        ProviderConnection(
            id="route",
            business_id=BIZ,
            name="Local",
            kind="openai_compat",
            base_url="https://example.test",
            encrypted_key="unused",
            model="fixture/conversation",
        )
    )
    await session.commit()
    proposal = dict(
        name="Survey expert",
        role="Analyst",
        responsibilities=["Compare surveys"],
        instructions="Check totals",
        capabilities=[],
        budget="0.75",
    )
    provider = DeterministicProvider(
        texts=[json.dumps({"reply": "Review this specialist", "agent": proposal})]
    )
    _mocked(monkeypatch, provider)
    response = await api_client.post(
        CHAT,
        headers=headers,
        json={"text": "Review surveys", "expectedVersion": 0, "proposeAgent": True},
    )
    assert response.status_code == 200, response.text
    assert response.json()["messages"][-1]["agent"]["name"] == proposal["name"]
    query = select(Agent).where(Agent.business_id == BIZ, Agent.name == proposal["name"])
    assert not (await session.scalars(query)).all()
    body = {**proposal, "version": 1, "connectionId": "route", "model": "fixture/conversation"}
    url = CHAT + "/confirm-agent"
    assert (await api_client.post(url, headers=headers, json=body)).status_code == 422
    body["confirmed"] = True
    membership = await session.get(Membership, ("u_operator", BIZ))
    membership.role = "member"
    await session.commit()
    assert (await api_client.post(url, headers=headers, json=body)).status_code == 403
    membership.role = "owner"
    await session.commit()
    for change in ({"version": 2}, {"connectionId": "missing"}):
        rejected = await api_client.post(url, headers=headers, json={**body, **change})
        assert rejected.status_code == 409
    assert not (await session.scalars(query)).all()
    initial = await api_client.post(url, headers=headers, json=body)
    assert initial.status_code == 200, initial.text
    repeated = await api_client.post(url, headers=headers, json=body)
    assert repeated.json() == initial.json()
    saved = (await session.scalars(query)).one()
    assert saved.ai_budget == Decimal("0.75") and saved.llm_connection_id == "route"
    assert (await api_client.get(CHAT)).json()["messages"][0]["text"] == "Review surveys"
