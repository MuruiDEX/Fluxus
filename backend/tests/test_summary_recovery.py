import json
from datetime import datetime
from decimal import Decimal

import httpx
import pytest

from app.core.config import Settings
from app.execution.prompts import build_system_prompt
from app.llm.adapters.openai_compat import OpenAICompatProvider
from app.llm.mock import MockProvider
from app.persistence.repositories.concrete import BusinessRepository
from app.teamlead.finalize import generate_finalization
from app.teamlead.planning import generate_plan
from app.teamlead.prompts import build_plan_user_prompt
from app.teamlead.questions import BriefGenerationError, generate_questions
from app.teamlead.summary import generate_summary, validate_summary
from app.usage import pricing
from app.usage.tariffs import Tariff
from tests.factories import BIZ
from tests.test_briefs import (
    _STORED_QUESTIONS,
    ANSWERS,
    SUMMARY_TEXT,
    VALID_TEXT,
    _authed,
    _brief_url,
    _mocked,
)
from tests.test_finalize import _facts, _final_text
from tests.test_planning import PLAN_TEXT, _make_plannable, _plan_url
from tests.test_teamlead_cap import _rows


@pytest.mark.parametrize("conflict", [{"max_chars": 1000}, {"total_usd": 460}, {}])
async def test_plan_cannot_drop_or_change_explicit_output_limits(conflict):
    goal = "Allocate exactly 480 USD. Create outputs/strategy.md. Maximum 950 characters."
    plan = json.loads(PLAN_TEXT)
    plan["tasks"][1]["acceptance"] = {"artifact": "outputs/strategy.md", **conflict}
    provider = MockProvider(texts=[json.dumps(plan)] * 2)
    with pytest.raises(BriefGenerationError):
        await generate_plan(provider, Settings(), goal, {}, [])
    assert len(provider.calls) == 2


async def test_contradictory_totals_stop_before_generation():
    goal = "Allocate exactly 480 USD. Allocate exactly 500 USD. Create outputs/strategy.md."
    provider = MockProvider(texts=[PLAN_TEXT] * 2)
    with pytest.raises(BriefGenerationError):
        await generate_plan(provider, Settings(), goal, {}, [])
    assert not provider.calls


async def test_review_requires_a_source_before_the_plan_is_saved():
    plan = json.loads(PLAN_TEXT)
    plan["tasks"][0]["acceptance"] = {"review": True}
    provider = MockProvider(texts=[json.dumps(plan)] * 2)
    with pytest.raises(BriefGenerationError):
        await generate_plan(provider, Settings(), "Review a dependency", {}, [])


MODEL = "deepseek/deepseek-v4-flash-0731"


async def test_architect_recovers_without_creating_a_business(session, api_client, monkeypatch):
    headers = await _authed(session, api_client)
    seen = []
    provider = adapter(seen, [("length", None), ("stop", '{"reply":"Ready","proposal":null}')])
    _mocked(monkeypatch, provider)
    response = await api_client.post(
        f"/api/v1/businesses/{BIZ}/conversation?architect=true",
        headers=headers,
        json={"expectedVersion": 0, "text": "Plan a repair service"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["version"] == 1
    assert [r["max_tokens"] for r in seen] == [2048, 4096]
    assert (await api_client.get("/api/v1/auth/me")).json()["businesses"] == [BIZ]


def adapter(seen, replies):
    def handle(request):
        seen.append(json.loads(request.content))
        reason, text = replies[len(seen) - 1]
        size = 2048 if reason == "length" else 100
        return httpx.Response(
            200,
            json={
                "id": f"gen-{len(seen)}",
                "model": MODEL,
                "provider": "Cohere",
                "choices": [{"finish_reason": reason, "message": {"content": text}}],
                "usage": {
                    "prompt_tokens": 630,
                    "completion_tokens": size,
                    "completion_tokens_details": {
                        "reasoning_tokens": size if reason == "length" else 0
                    },
                    "cost": "0.00060336",
                },
            },
        )

    provider = OpenAICompatProvider(
        api_key="test",
        default_model=MODEL,
        transport=httpx.MockTransport(handle),
        openrouter_max_price={"prompt": 0.1, "completion": 10, "request": 0},
    )
    provider.name = "openrouter"
    return provider


@pytest.mark.parametrize("limited", [True, False])
async def test_summary_route_reprices_truncation(session, api_client, monkeypatch, limited):
    headers = await _authed(session, api_client)
    _mocked(monkeypatch, MockProvider(texts=[VALID_TEXT]))
    goal = "Grow fast. Партнёрства | 480 USD. outputs/strategy.md, 950 символов."
    created = await api_client.post(_brief_url(), json={"goal": goal}, headers=headers)
    bid = created.json()["id"]
    pricing.register_tariff(
        Tariff(
            provider="openrouter",
            model=MODEL,
            input_per_1k=Decimal("0.0001"),
            output_per_1k=Decimal("0.01"),
        )
    )
    await BusinessRepository().update(
        session, BIZ, BIZ, {"ai_budget": Decimal("0.04" if limited else "1")}
    )
    await session.commit()
    seen = []
    _mocked(monkeypatch, adapter(seen, [("length", None), ("stop", SUMMARY_TEXT)]))
    result = await api_client.post(
        f"{_brief_url()}/{bid}/answers", json={"answers": ANSWERS}, headers=headers
    )
    assert [x["max_tokens"] for x in seen] == ([2048] if limited else [2048, 4096]), result.text
    if limited:
        assert result.status_code >= 400 and "budget" in result.text
    else:
        assert result.status_code == 200, result.text
        assert seen[0]["messages"] != seen[1]["messages"]
    for req in seen:
        assert req["reasoning"] == {"enabled": False}
        assert req["response_format"]["json_schema"]["strict"]
        assert goal in req["messages"][1]["content"]
        assert "Solo founders" in req["messages"][1]["content"]
        assert datetime.now().astimezone().date().isoformat() in req["messages"][0]["content"]
    rows, _ = await _rows(session)
    usage = [r for r in rows if r.call_kind == "brief_summary"]
    assert len(usage) == len(seen)
    first = next(r for r in usage if r.provider_request_id == "gen-1")
    assert first.reasoning_tokens == first.completion_tokens == 2048
    assert first.generations[0]["reasoningTokens"] == 2048
    assert first.total_tokens == 2678 and first.cost_amount == Decimal("0.00060336")
    assert goal in build_plan_user_prompt(goal, json.loads(SUMMARY_TEXT), [])


async def test_bad_json_is_not_a_reason_to_raise_cap():
    seen = []
    provider = adapter(seen, [("stop", "{"), ("stop", "{")])
    with pytest.raises(BriefGenerationError):
        await generate_summary(
            provider, Settings(), "goal", _STORED_QUESTIONS, ANSWERS, max_generations=8
        )
    assert [x["max_tokens"] for x in seen] == [2048, 2048]
    assert validate_summary({**json.loads(SUMMARY_TEXT), "extra": True})


async def test_explicit_cap_and_second_truncation_are_terminal():
    seen = []
    provider = adapter(seen, [("length", SUMMARY_TEXT), ("length", None)])
    with pytest.raises(BriefGenerationError):
        await generate_summary(
            provider,
            Settings(team_lead_max_tokens=2048),
            "goal",
            _STORED_QUESTIONS,
            ANSWERS,
            max_generations=9,
        )
    assert [r["max_tokens"] for r in seen] == [2048, 2048]
    assert seen[0]["messages"] != seen[1]["messages"]


def test_execution_has_local_date_and_offset():
    now = datetime.now().astimezone()
    prompt = build_system_prompt("Review Lead", [])
    assert now.date().isoformat() in prompt and now.strftime("%z") in prompt


@pytest.mark.parametrize("stage", ["questions", "plan", "final"])
async def test_structured_stages_recover_only_once(stage):
    seen = []
    tasks = [{"id": "one", "title": "Draft"}]
    text = {"questions": VALID_TEXT, "plan": PLAN_TEXT, "final": _final_text(tasks)}[stage]
    provider = adapter(seen, [("length", None), ("stop", text)])
    fn, args = {
        "questions": (generate_questions, ("Brand", "IT", "goal")),
        "plan": (generate_plan, ("goal", {}, [])),
        "final": (generate_finalization, (_facts(tasks),)),
    }[stage]
    await fn(provider, Settings(), *args)
    assert seen[0]["messages"] != seen[1]["messages"]
    assert seen[0]["reasoning"] == ({"max_tokens": 512} if stage == "plan" else {"enabled": False})
    assert seen[1]["reasoning"] == {"enabled": False}
    assert seen[1]["max_tokens"] == (2048 if stage == "questions" else 4096)


async def test_plan_uses_saved_owner_answers(session, api_client, monkeypatch):
    headers = await _authed(session, api_client)
    bid, provider = await _make_plannable(api_client, headers, monkeypatch)
    response = await api_client.post(_plan_url(bid), headers=headers)
    assert response.status_code == 200
    prompt = provider.calls[0].messages[1].content
    assert "Solo founders" in prompt and "Five thousand" in prompt
    assert "Budget approved" not in prompt


@pytest.mark.parametrize("stage", ["architect", "agent_proposal", "execution", "review"])
def test_structured_reasoning_only_for_supported_routes(stage):
    from app.llm.types import LlmMessage, LlmRequest, StructuredOutput

    req = LlmRequest(
        model=MODEL,
        messages=[LlmMessage(role="user", content="test")],
        metadata={"stage": stage},
        structured=StructuredOutput(),
        max_tokens=1024,
    )
    provider = adapter([], [])
    assert provider._body(req, stream=False)["reasoning"] == (
        {"max_tokens": 256} if stage in ("execution", "review") else {"enabled": False}
    )
    assert "reasoning" not in provider._body(
        req.model_copy(update={"model": "unknown"}), stream=False
    )
    assert "reasoning" not in OpenAICompatProvider(api_key="test")._body(req, stream=False)
    assert "reasoning" not in provider._body(
        req.model_copy(update={"structured": None}), stream=True
    )
