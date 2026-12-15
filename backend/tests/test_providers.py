from pydantic import SecretStr

from app.persistence.models.provider_connection import ProviderConnection
from tests.conftest import login_as, seed_operator
from tests.factories import BIZ, BIZ_OTHER, make_business


async def test_custom_provider_creation_and_pin_revocation(session, api_client, monkeypatch):
    from app.api.v1.providers import ProviderModelsResponse
    from app.llm.provider_egress import PinnedProviderTransport

    await make_business(session)
    await seed_operator(session)
    await session.commit()
    settings = api_client._transport.app.state.settings
    settings.provider_encryption_key = SecretStr("synthetic-test-encryption-123")
    url = f"/api/v1/businesses/{BIZ}/providers"
    headers = {"X-CSRF-Token": await login_as(api_client)}
    base = "https://gateway.example/v1"
    body = {
        "kind": "custom_openai",
        "name": "Gateway",
        "apiKey": "synthetic-key",
        "model": "org/test-model",
        "baseUrl": base,
    }
    assert (await api_client.post(url, headers=headers, json=body)).status_code == 422
    settings.custom_provider_endpoints = {base: "8.8.8.8"}
    saved = await api_client.post(url, headers=headers, json=body)
    assert saved.status_code == 201, saved.text
    assert saved.json()["endpoint"] == base and saved.json()["tariff"] is None
    assert saved.json()["tariffProvider"].startswith("custom-")

    async def catalog(origin, key, *, kind, transport):
        assert origin == base and key == "synthetic-key" and kind == "custom_openai"
        assert isinstance(transport, PinnedProviderTransport)
        await transport.aclose()
        return ProviderModelsResponse(models=["org/test-model"])

    monkeypatch.setattr("app.api.v1.providers._discover", catalog)
    discover = f"{url}/{saved.json()['id']}/models"
    assert (await api_client.post(discover, headers=headers)).json() == {
        "models": ["org/test-model"]
    }
    settings.custom_provider_endpoints = None
    assert (await api_client.post(discover, headers=headers)).status_code == 409


async def test_provider_configuration_is_scoped_and_encrypted(session, api_client, monkeypatch):
    await make_business(session)
    await make_business(session, BIZ_OTHER)
    await seed_operator(session)
    await session.commit()
    headers = {"X-CSRF-Token": await login_as(api_client)}
    settings = api_client._transport.app.state.settings
    settings.provider_encryption_key = SecretStr("synthetic-test-encryption-123")
    url = f"/api/v1/businesses/{BIZ}/providers"
    key = "synthetic-provider-key"
    data = {"kind": "openrouter", "name": "Router", "apiKey": key, "model": "vendor/model"}
    assert (await api_client.post(url, json=data)).status_code == 403
    bad = await api_client.post(url, headers=headers, json={**data, "baseUrl": "http://127.0.0.1"})
    assert bad.status_code == 422
    assert key not in bad.text
    created = await api_client.post(url, headers=headers, json=data)
    assert created.status_code == 201, created.text
    assert key not in created.text
    provider_id = created.json()["id"]
    row = await session.get(ProviderConnection, provider_id)
    assert row is not None
    assert row.encrypted_key and row.encrypted_key != key
    assert (await api_client.get(url.replace(BIZ, BIZ_OTHER))).status_code == 404

    provider_url = f"{url}/{provider_id}"
    replacement = "synthetic-replacement-key"
    assert (await api_client.patch(provider_url, json={"apiKey": replacement})).status_code == 403
    foreign = await api_client.patch(
        provider_url.replace(BIZ, BIZ_OTHER), headers=headers, json={"apiKey": replacement}
    )
    assert foreign.status_code == 404
    rotated = await api_client.patch(provider_url, headers=headers, json={"apiKey": replacement})
    assert rotated.status_code == 200 and replacement not in rotated.text
    await session.refresh(row)
    assert replacement not in row.encrypted_key

    async def catalog(origin, supplied_key, *, kind, transport):
        from app.api.v1.providers import ProviderModelsResponse

        assert origin == "https://openrouter.ai/api/v1"
        assert supplied_key == replacement
        assert kind == "openrouter" and transport is None
        return ProviderModelsResponse(models=["vendor/model"])

    monkeypatch.setattr("app.api.v1.providers._discover", catalog)
    models_url = f"{url}/{provider_id}/models"
    assert (await api_client.post(models_url, headers=headers)).json() == {
        "models": ["vendor/model"],
    }
    assert (
        await api_client.patch(f"{url}/{provider_id}", headers=headers, json={"enabled": False})
    ).json()["enabled"] is False
    assert (await api_client.post(models_url, headers=headers)).status_code == 409
    assert (await api_client.delete(f"{url}/{provider_id}", headers=headers)).status_code == 204
    assert (await api_client.get(url)).json() == []


async def test_managed_routing_uses_provider_models_and_existing_ledger(
    session,
    api_client,
    monkeypatch,
):
    import json
    from decimal import Decimal
    from functools import partial

    import httpx
    from sqlalchemy import select

    from app.llm.adapters.openai_compat import OpenAICompatProvider
    from app.persistence.models.usage import UsageRecord
    from app.usage.pricing import register_tariff
    from app.usage.tariffs import Tariff
    from tests.factories import make_agent, make_project, make_task
    from tests.test_briefs import VALID_TEXT

    await make_business(session)
    await make_agent(session)
    await make_project(session, ai_budget=Decimal("10"))
    await make_project(session, "unaffordable", ai_budget=Decimal("0.01"))
    await make_task(session, status="not_started")
    await make_task(session, "short_budget", project_id="unaffordable", status="not_started")
    await seed_operator(session)
    await session.commit()
    csrf = await login_as(api_client)
    headers = {"X-CSRF-Token": csrf}
    settings = api_client._transport.app.state.settings
    settings.provider_encryption_key = SecretStr("synthetic-router-encryption-123")
    settings.managed_providers_enabled = True
    base = f"/api/v1/businesses/{BIZ}"
    url = base + "/providers"
    no_provider = await api_client.post(base + "/briefs", headers=headers, json={"goal": "Plan"})
    assert no_provider.status_code == 503
    assert "Add a connection" in no_provider.json()["error"]["message"]
    models = ["vendor/lead", "vendor/agent"]
    for model in models:
        register_tariff(Tariff("openrouter", model, Decimal("0.04"), Decimal("0.05")))
    row = await api_client.post(
        url,
        headers=headers,
        json={
            "name": "Test router",
            "kind": "openrouter",
            "apiKey": "test-routing-key",
            "model": models[0],
        },
    )
    assert row.status_code == 201
    provider = row.json()["id"]
    for mode in ("ask", "plan"):
        no_default = await api_client.post(
            base + "/conversation",
            headers=headers,
            json={"expectedVersion": 0, "mode": mode, "text": "Compare cohorts"},
        )
        assert no_default.status_code == 503
        assert no_default.json()["error"]["code"] == "provider_not_configured"
        assert "Business default and Team Lead" in no_default.json()["error"]["message"]
    selection = f"{url}/selection"
    assert (
        await api_client.put(
            selection,
            headers=headers,
            json={"connectionId": provider},
        )
    ).status_code == 200
    assert (
        await api_client.put(
            selection,
            headers=headers,
            json={
                "connectionId": provider,
                "agentId": "ag_1",
                "model": models[1],
            },
        )
    ).status_code == 200

    calls = []

    def stub(request):
        assert str(request.url) == "https://openrouter.ai/api/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer test-routing-key"
        payload = json.loads(request.content)
        model = payload["model"]
        assert payload["usage"] == {"include": True}
        assert payload["provider"] == {
            "require_parameters": True,
            "max_price": {"prompt": 40, "completion": 50, "request": 0},
        }
        calls.append(model)
        content = VALID_TEXT if model == models[0] else json.dumps({"summary": "Stored report"})
        return httpx.Response(
            200,
            json={
                "model": model,
                "choices": [{"message": {"content": content}}],
                "usage": {"prompt_tokens": 15, "completion_tokens": 10, "cost": "0.000016"},
            },
        )

    monkeypatch.setattr(
        "app.llm.connections.OpenAICompatProvider",
        partial(
            OpenAICompatProvider,
            transport=httpx.MockTransport(stub),
        ),
    )
    brief = await api_client.post(
        base + "/briefs",
        headers=headers,
        json={"goal": "Plan a project"},
    )
    assert brief.status_code == 200, brief.text
    path = base + "/projects/proj_1/tasks/t_1/executions"
    done = await api_client.post(path, headers=headers, json={})
    assert done.status_code == 200
    assert done.json()["outcome"] == "completed", done.text
    blocked = await api_client.post(
        base + "/projects/unaffordable/tasks/short_budget/executions",
        headers=headers,
        json={},
    )
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "budget_exceeded"
    assert calls == models
    usage = (
        await session.scalars(
            select(UsageRecord).where(
                UsageRecord.business_id == BIZ,
            )
        )
    ).all()
    assert {(record.provider, record.model) for record in usage} == {
        ("openrouter", model) for model in models
    }
    assert all(record.cost_source == "provider" for record in usage)
