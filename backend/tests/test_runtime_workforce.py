"""Worker + scoped API + actual Desktop filesystem runtime on a temporary workspace."""

import asyncio
import base64
import json
import os
import socket
import ssl
import tempfile
from collections import deque
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from ipaddress import IPv4Address
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import pytest_asyncio
import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from pydantic import SecretStr
from sqlalchemy import select, update
from starlette.requests import Request
from starlette.responses import Response

from app.execution.worker import serve
from app.llm.mock import MockProvider
from app.llm.types import LlmMessage, LlmRequest
from app.main import create_app
from app.persistence.engine import session_factory
from app.persistence.models.membership import Membership
from app.persistence.models.runtime_operation import RuntimeOperation
from app.persistence.models.usage import UsageRecord
from app.usage.pricing import register_tariff
from app.usage.tariffs import Tariff
from tests.conftest import login_as
from tests.factories import BIZ, BIZ_OTHER, make_agent, make_task
from tests.test_briefs import ANSWERS, SUMMARY_TEXT, VALID_TEXT, _authed
from tests.test_finalize import _final_text, _final_url
from tests.test_planning import _plan, _plan_url
from tests.test_scheduler import SETTINGS

DRIVER = Path(__file__).resolve().parents[2] / "desktop" / "runtime-integration-driver.cjs"


def local_https(folder):
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(minutes=10))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(IPv4Address("127.0.0.1"))]), False
        )
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = folder / "certificate.pem", folder / "key.pem"
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    spki = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    pin = base64.b64encode(sha256(spki).digest()).decode()
    frontend_port = os.environ.get("FLUXUS_ACCEPTANCE_WEB_UI_PORT")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 3288 if frontend_port else 0))
        port = listener.getsockname()[1]

    @asynccontextmanager
    async def serve_api(app):
        if frontend_port:
            async def web_page(path: str, request: Request):
                if path.startswith("api/"):
                    return Response(status_code=404)
                async with httpx.AsyncClient(
                    base_url=f"http://127.0.0.1:{int(frontend_port)}", trust_env=False,
                ) as web:
                    forwarded = {"accept", "rsc", "next-url", "next-router-state-tree",
                                 "next-router-prefetch", "next-router-segment-prefetch"}
                    page = await web.get(
                        "/" + path, params=request.query_params,
                        headers={key: value for key, value in request.headers.items()
                                 if key in forwarded},
                    )
                return Response(
                    page.content, status_code=page.status_code,
                    headers={"content-type": page.headers.get("content-type", "text/plain")},
                )

            fallback = app.routes[-1]
            assert fallback.name == "catch_all"
            app.add_api_route("/{path:path}", web_page, methods=["GET"], include_in_schema=False)
            app.routes.insert(app.routes.index(fallback), app.routes.pop())
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                lifespan="off",
                log_level="warning",
                timeout_graceful_shutdown=5,
                ssl_certfile=cert_path,
                ssl_keyfile=key_path,
            )
        )
        with socket.socket() as connection:
            connection.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            connection.bind(("127.0.0.1", port))
            serving = asyncio.create_task(server.serve(sockets=[connection]))
            try:
                async with asyncio.timeout(5):
                    while not server.started:
                        if serving.done():
                            await serving
                            raise RuntimeError("Acceptance HTTPS server did not start")
                        await asyncio.sleep(0.01)
                yield
            finally:
                server.should_exit = True
                await serving

    return f"https://127.0.0.1:{port}", pin, serve_api


@pytest_asyncio.fixture(loop_scope="session")
async def workforce_api(api_client, tmp_path):
    app = api_client._transport.app
    async with AsyncExitStack() as stack:
        if not os.environ.get("FLUXUS_ELECTRON_BINARY"):
            yield api_client, app, None
            return
        url, pin, serve_api = local_https(tmp_path)
        server = await stack.enter_async_context(AsyncExitStack())
        await server.enter_async_context(serve_api(app))
        ssl_context = ssl.create_default_context(cafile=str(tmp_path / "certificate.pem"))
        client = await stack.enter_async_context(httpx.AsyncClient(
            base_url=url, verify=ssl_context, trust_env=False,
        ))

        async def restart(restarted):
            await server.aclose()
            await server.enter_async_context(serve_api(restarted))

        yield client, app, (url, pin, restart)


@pytest.mark.parametrize(
    "scenario_c", [False, True] if not os.getenv("FLUXUS_ELECTRON_BINARY") else [False]
)
async def test_worker_delivers_workspace_operations_and_reports_artifacts(
    scenario_c,
    session,
    workforce_api,
    test_engine,
    monkeypatch,
    tmp_path,
):
    api_client, api_app, desktop_api = workforce_api
    profile = tmp_path / "profile"
    profile.mkdir()
    web_ui = bool(desktop_api and os.environ.get("FLUXUS_ACCEPTANCE_WEB_UI_PORT"))
    origin = desktop_api[0] if desktop_api else "https://fixture.example"
    outbox = tmp_path / "outbox"
    outbox.mkdir()
    api_app.state.settings.account_email_transport = "outbox"
    api_app.state.settings.account_outbox_path = str(outbox)
    email, password = "workforce@example.test", "fixture-password-workforce"
    registered = await api_client.post("/api/v1/auth/register", json={"email": email})
    assert registered.status_code == 202, registered.text
    async with asyncio.timeout(5):
        while not (messages := list(outbox.glob("*.json"))):
            await asyncio.sleep(0.02)
    message_path, = messages
    message = json.loads(message_path.read_text(encoding="utf8"))
    token, = parse_qs(urlsplit(message["link"]).fragment)["verify"]
    verified = await api_client.post("/api/v1/auth/verify-email", json={
        "token": token, "password": password, "displayName": "Workforce Owner",
    })
    assert verified.status_code == 200, verified.text
    headers = {"X-CSRF-Token": await login_as(api_client, email, password)}
    who = (await api_client.get("/api/v1/auth/me")).json()
    assert who["user"]["email"] == email
    owner = who["user"]["id"]
    settings = SETTINGS.model_copy(
        update={
            "integration_encryption_key": "synthetic workspace test encryption",
            "provider_encryption_key": SecretStr("synthetic workforce provider encryption"),
            "managed_providers_enabled": True,
        }
    )
    api_app.state.settings.integration_encryption_key = (
        settings.integration_encryption_key
    )
    api_app.state.settings.provider_encryption_key = settings.provider_encryption_key
    api_app.state.settings.managed_providers_enabled = True
    added = await api_client.post("/api/v1/businesses", headers=headers, json={
        "name": "Cohort Research", "industry": "Research",
        "context": "Measure customer cohorts with synthetic signup and response data.",
    })
    assert added.status_code == 201, added.text
    biz = added.json()["id"]
    business = f"/api/v1/businesses/{biz}"
    assert (await api_client.get(business)).json()["context"] == added.json()["context"]
    models = ["fixture/team-lead", "fixture/analyst", "fixture/strategy", "fixture/reviewer"]
    default_model = models[0]
    for model in models:
        register_tariff(Tariff("openrouter", model, Decimal("0.04"), Decimal("0.04")))
    lead_responses = deque()
    lead_inputs = []
    model_routes = []
    dialogue_calls = []

    async def stub(request):
        assert request.url.host == "openrouter.ai"
        assert request.headers["Authorization"] == "Bearer fixture-workforce-key"
        if request.method == "GET":
            if request.url.path.endswith("/key"):
                return httpx.Response(200, json={})
            assert request.url.path.endswith("/models")
            return httpx.Response(200, json={"data": [{"id": model} for model in models]})
        assert request.url.path.endswith("/chat/completions")
        body = json.loads(request.content)
        model = body["model"]
        assert model in models
        model_routes.append(model)
        if model == default_model:
            lead_inputs.append(body["messages"][-1]["content"])
            system = body["messages"][0]["content"]
            dialogue_systems = ("You are Fluxus Business Architect", "You are Fluxus Team Lead.")
            if system.startswith(dialogue_systems):
                dialogue_calls.append(json.loads(body["messages"][-1]["content"]))
            content = lead_responses.popleft()
        elif scenario_c and model == models[1] and model_routes.count(model) == 1:
            return httpx.Response(200, json={
                "model": model, "id": "gen-draft-cut",
                "choices": [{"finish_reason": "length", "message": {"content": None}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 1024, "cost": "0.01",
                          "completion_tokens_details": {"reasoning_tokens": 1024}},
            })
        else:
            response = await Provider().complete(LlmRequest(
                model=model,
                messages=[
                    LlmMessage(role=m["role"], content=m["content"]) for m in body["messages"]
                ],
            ))
            content = response.text
        return httpx.Response(200, json={
            "model": model,
            "choices": [{"message": {"content": content}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "cost": "0.01"},
        })

    transport = httpx.MockTransport(stub)
    for module in ("app.llm.connections", "app.api.v1.providers"):
        monkeypatch.setattr(f"{module}.connection_transport", lambda *_: transport)
    async def connect_provider(scope):
        url = f"{scope}/providers"
        connected = await api_client.post(url, headers=headers, json={
            "name": "Workforce fixture", "kind": "openrouter",
            "apiKey": "fixture-workforce-key", "model": default_model,
        })
        assert connected.status_code == 201, connected.text
        connection_id = connected.json()["id"]
        selected = await api_client.put(
            url + "/selection", headers=headers, json={"connectionId": connection_id},
        )
        assert selected.status_code == 200, selected.text
        return url, connection_id

    await connect_provider(business)
    lead_responses.append(json.dumps({
        "reply": "Proposed a customer research studio and three roles.",
        "proposal": {
            "name": "Growth Research", "industry": "Research",
            "context": "Compare signup cohorts with the provided response dataset.",
            "team": ["Data Analyst", "Strategist", "Reviewer"],
            "workspace": "Use managed projects to store inputs and reports.",
        },
    }))
    async def desktop(mode, url, pin, project_id="", workspace_path=None):
        return await asyncio.create_subprocess_exec(
            "node",
            str(DRIVER.with_name("runtime-electron-acceptance.cjs")),
            mode,
            url,
            pin,
            str(profile),
            str(workspace_path),
            biz,
            project_id,
            env={
                **os.environ,
                "FLUXUS_ACCEPTANCE_COOKIES": json.dumps(
                    [dict(name=name, value=value) for name, value in api_client.cookies.items()]
                ),
            },
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )

    async def check_desktop(process):
        try:
            output, _ = await asyncio.wait_for(process.communicate(), 50)
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()
        assert process.returncode == 0, output.decode(errors="replace")

    if web_ui:
        url, pin, _ = desktop_api
        await check_desktop(await desktop("architect", url, pin))
        scopes = (await api_client.get("/api/v1/auth/me")).json()["businesses"]
        new_scope, = [scope for scope in scopes if scope != biz]
        confirmed = await api_client.get(f"/api/v1/businesses/{new_scope}")
        assert confirmed.status_code == 200, confirmed.text
        assert "synthetic data" in confirmed.json()["context"]
        assert dialogue_calls[-1]["context"]["businessType"] == "Research service"
    else:
        proposal_response = await api_client.post(
            f"{business}/conversation?architect=true", headers=headers,
            json={
                "expectedVersion": 0,
                "text": "We need a research studio to compare customer signup cohorts.",
                "context": {"businessType": "Research service", "industry": "Research"},
            },
        )
        assert proposal_response.status_code == 200, proposal_response.text
        assert dialogue_calls[-1]["context"]["businessType"] == "Research service"
        proposal = proposal_response.json()["proposal"]
        assert (await api_client.get("/api/v1/auth/me")).json()["businesses"] == [biz]
        confirmed = await api_client.post("/api/v1/businesses", headers=headers, json={
            "name": "Customer Cohort Studio", "industry": proposal["industry"],
            "context": proposal["context"] + " Use synthetic data only.",
        })
        assert confirmed.status_code == 201, confirmed.text
        assert "synthetic data" in confirmed.json()["context"]
    biz = confirmed.json()["id"]
    business = f"/api/v1/businesses/{biz}"
    providers, connection = await connect_provider(business)
    agent_ids = []
    profiles = [("Data Analyst", "Analyst"), ("Planner", "Strategist"), ("Review", "Reviewer")]
    for name, role in profiles:
        response = await api_client.post(f"{business}/agents", headers=headers, json={
            "name": name, "role": role, "instructions": "Use project evidence.",
        })
        assert response.status_code == 201, response.text
        agent_ids.append(response.json()["id"])
    analysis_id, strategy_id, reviewer_id = agent_ids
    catalog = await api_client.post(f"{providers}/{connection}/models", headers=headers)
    assert catalog.status_code == 200, catalog.text
    assert set(catalog.json()["models"]) == set(models)
    for agent, selected_model in zip(agent_ids, models[1:], strict=True):
        selection = {"connectionId": connection, "agentId": agent, "model": selected_model}
        chosen = await api_client.put(f"{providers}/selection", json=selection, headers=headers)
        assert chosen.status_code == 200, chosen.text
    grants = ["workspace.read", "workspace.create"]
    for agent_id in agent_ids:
        result = await api_client.patch(
            f"{business}/agents/{agent_id}/capabilities",
            json={
                "workspace": grants,
                "knowledgeAccess": agent_id == reviewer_id,
                "prerequisiteAccess": agent_id == reviewer_id,
                "aiBudget": "25",
            },
            headers=headers,
        )
        assert result.status_code == 200, result.text
        assert Decimal(result.json()["aiBudget"]) == 25
        assert {
            entry["id"]
            for entry in result.json()["capabilities"]
            if entry["id"].startswith("workspace.")
        } == set(grants)

    plan = _plan()
    plan["tasks"] = [
        {"key": "analysis", "title": "Analyze market data", "owner_agent_id": analysis_id},
        {
            "key": "strategy", "title": "Prepare strategy", "owner_agent_id": strategy_id,
            "acceptance": {
                "artifact": "outputs/strategy.md", "max_chars": 950,
                "required": ["Partnerships"], "total_usd": 480,
            },
        },
        {
            "key": "review",
            "title": "Review market artifacts",
            "owner_agent_id": reviewer_id,
            "depends_on": ["analysis", "strategy"],
        },
    ]

    strategy_goal = (
        "Northline IT. Allocate exactly 480 USD between Partnerships and one test channel. "
        "Review the draft and create outputs/strategy.md. Maximum 950 characters. No outreach."
    )
    selected = [
        {"question_id": "q1", "text": "Бухгалтерские сообщества"},
        {"question_id": "q2", "text": "Контекстная реклама"},
        {"question_id": "q3", "text": "Управляющий партнёр"},
    ]
    if scenario_c:
        plan["tasks"] = [
            {"key": "draft", "title": "Draft Northline", "owner_agent_id": analysis_id},
            {
                "key": "check", "title": "Check Northline", "owner_agent_id": reviewer_id,
                "depends_on": ["draft"],
                "gate": {"title": "Approve strategy review", "what": "Review and propose file",
                         "requested_by_agent_id": reviewer_id},
                "acceptance": {"artifact": "outputs/strategy.md", "review": True,
                               "required": ["Partnerships"], "max_chars": 950, "total_usd": 480},
            },
        ]

    async def brief_for(goal="Grow fast", project_id=None):
        chat = f"{business}/conversation"
        context = {"projectId": project_id} if project_id else {}
        previous = await api_client.get(chat, params=context)
        lead_responses.append("I will prepare a plan around that research goal.")
        discussed = await api_client.post(chat, params=context, headers=headers, json={
            "expectedVersion": previous.json()["version"], "text": goal, "mode": "plan",
        })
        assert discussed.status_code == 200, discussed.text
        summary = json.loads(SUMMARY_TEXT)
        if scenario_c:
            summary["success_criteria"] = ["Spend on four channels"]
        questions = {"questions": [
            {"id": "q1", "text": "Which partners?"},
            {"id": "q2", "text": "Which test channel?"},
            {"id": "q3", "text": "Who decides?"},
        ]}
        lead_responses.extend([json.dumps(questions) if scenario_c else VALID_TEXT,
                               json.dumps(summary)])
        created = await api_client.post(
            f"{business}/briefs", headers=headers, json={
                "goal": goal, "projectId": project_id,
                "conversationVersion": discussed.json()["version"],
            },
        )
        assert created.status_code == 200, created.text
        brief = created.json()["id"]
        answered = await api_client.post(
            f"{business}/briefs/{brief}/answers",
            json={"answers": selected if scenario_c else ANSWERS}, headers=headers,
        )
        assert answered.status_code == 200, answered.text
        return brief

    async def make_project():
        brief = await brief_for(strategy_goal if scenario_c else "Grow fast")
        lead_responses.append(json.dumps(plan))
        result = await api_client.post(_plan_url(brief, biz), headers=headers)
        assert result.status_code == 200, result.text
        return brief, result.json()

    brief, planned = await make_project()
    project = planned["project"]["id"]
    project_api = f"{business}/projects/{project}"
    device = "a" * 32
    auth = {**headers, "X-Runtime-Proof": "b" * 64}
    devices = f"{business}/runtime/devices"
    assert (await api_client.post(devices, json={"id": device}, headers=auth)).status_code == 200
    assert (await api_client.post(devices, json={"id": "c" * 32}, headers=auth)).status_code == 200
    delivery = f"{devices}/{device}/projects/{project}"
    workspace = None
    identity = dict(origin=origin, user=owner, business=biz, project=project, device=device)

    async def local(mode, job=None):
        process = await asyncio.create_subprocess_exec(
            "node",
            str(DRIVER),
            str(profile),
            mode,
            json.dumps(dict(identity=identity, job=job)),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        output, error = await asyncio.wait_for(process.communicate(), 10)
        assert process.returncode == 0, error.decode()
        return json.loads(output)

    electron = desktop_api is not None
    if not electron:
        workspace = Path((await local("bind"))["root"])
        assert (
            await api_client.put(delivery, headers=auth, json={"read": True, "write": True})
        ).status_code == 200
        (workspace / "inputs" / "market-data.csv").write_bytes(b"cohort,responses\nB,27\n")
    contents = {
        "analysis.md": "# Analysis\nCohort B: 27 responses.\n",
        "strategy.md": (
            "# Strategy\nUse cohort B as the baseline.\n"
            "Partnerships | 200 USD\nSearch | 280 USD\n"
        ),
        "review.md": "# Review\nBoth artifacts agree on the cohort B baseline.\n",
    }
    learning = "Use cohort B as a comparison baseline for the next study."
    follow_up_text = (
        "# Follow-up\nCompare the next cohort against the reviewed 27-response baseline.\n"
    )

    def call(name, path, **data):
        return {"capability": f"workspace.{name}", "arguments": {"path": path, **data}}

    def tools(*requests):
        return json.dumps({"summary": "Working with evidence", "tool_requests": requests})

    checked = (
        "Northline IT for managing partners. Accounting associations and Search ads.\n"
        "Partnerships | 200 USD\nSearch ads | 280 USD"
    )

    class Provider(MockProvider):
        async def complete(self, request):
            first = request.messages[1].content
            latest = request.messages[-1].content
            model_calls.append(first.splitlines())
            if scenario_c:
                assert "No outreach" in first and "Revised deadline" in first
                assert all(a["text"] in first for a in selected)
                if "Task: Draft Northline" in first:
                    assert "Output truncated" in latest
                    output = json.dumps({"summary": checked.replace("280 USD", "260 USD")})
                elif latest == first:
                    draft = next(t for t in planned["tasks"] if t["title"] == "Draft Northline")
                    output = tools({
                        "capability": "task.result", "arguments": {"task_id": draft["id"]}
                    })
                elif "task.result" in latest:
                    assert "260 USD" in latest
                    output = tools(call("create", ["outputs", "strategy.md"], text=checked))
                else:
                    assert "revision" in latest
                    output = json.dumps({"summary": "Verified strategy.md",
                                         "findings": ["Search +20 USD: 460 to 480."]})
            elif "Analyze market data" in first:
                assert "Use inputs/market-data.csv for cohort B." in first
                if latest == first:
                    output = tools(call("read", ["inputs", "market-data.csv"]))
                elif "workspace.read" in latest:
                    assert "B,27" in latest
                    output = tools(
                        call("create", ["outputs", "analysis.md"], text=contents["analysis.md"])
                    )
                else:
                    assert "revision" in latest
                    output = json.dumps({"summary": "analysis.md records 27 responses."})
            elif "Prepare strategy" in first:
                if latest == first and "Output checks:" in first:
                    output = tools(call(
                        "create", ["outputs", "strategy.md"],
                        text=contents["strategy.md"].replace("280 USD", "260 USD"),
                    ))
                elif latest == first or "validation_failed" in latest:
                    if latest != first:
                        assert "460" in latest and "480" in latest
                    output = tools(
                        call("create", ["outputs", "strategy.md"], text=contents["strategy.md"])
                    )
                else:
                    assert "revision" in latest
                    output = json.dumps({"summary": "strategy.md recommends cohort B."})
            elif "Review market artifacts" in first:
                if latest == first:
                    output = tools(
                        *(
                            call("read", ["outputs", name])
                            for name in ("analysis.md", "strategy.md")
                        )
                    )
                elif "workspace.read" in latest:
                    assert all(
                        text.strip() in latest.replace("\\n", "\n")
                        for text in list(contents.values())[:2]
                    )
                    output = tools(
                        call("create", ["reports", "review.md"], text=contents["review.md"])
                    )
                else:
                    assert "revision" in latest
                    output = json.dumps({"summary": "review.md confirms both artifacts."})
            elif "Extend the cohort review" in first:
                assert "Use the existing cohort review" in first
                if latest == first:
                    output = tools(call("read", ["reports", "review.md"]))
                elif "workspace.read" in latest:
                    assert "Both artifacts agree" in latest
                    output = tools({
                        "capability": "task.result",
                        "arguments": {"task_id": next(
                            task["id"] for task in planned["tasks"]
                            if task["title"] == "Review market artifacts"
                        )},
                    })
                elif "task.result" in latest:
                    assert "review.md confirms both artifacts." in latest
                    output = tools(
                        call("create", ["reports", "follow-up.md"], text=follow_up_text)
                    )
                else:
                    assert "revision" in latest
                    output = json.dumps({"summary": "The comparison reuses the reviewed baseline."})
            elif latest == first:
                output = tools({"capability": "knowledge.search", "arguments": {"query": "cohort"}})
            else:
                assert learning in latest
                output = json.dumps({"summary": learning})
            return await MockProvider(texts=[output]).complete(request)

    stop = asyncio.Event()
    worker = asyncio.create_task(
        serve(session_factory(test_engine), settings, stop)
    )
    delivered = []
    model_calls = []

    async def start(path, version=0):
        response = await api_client.post(
            f"{path}/run/start", headers=headers, json={"expectedVersion": version}
        )
        assert response.status_code == 200, response.text

    async def wait(path, deliver=False, expected="completed"):
        async with asyncio.timeout(45 if electron else 25):
            while True:
                if deliver:
                    response = await api_client.post(f"{delivery}/poll", headers=auth)
                    assert response.status_code == 200, response.text
                    item = response.json()["job"]
                    if item is not None:
                        op = f"{delivery}/operations/{item['id']}"
                        if not delivered:
                            repeat = await api_client.post(f"{delivery}/poll", headers=auth)
                            assert repeat.json()["job"]["id"] == item["id"]
                            for foreign in (
                                    op.replace(biz, BIZ_OTHER),
                                op.replace(device, "c" * 32),
                            ):
                                assert (
                                    await api_client.post(f"{foreign}/start", headers=auth)
                                ).status_code == 404
                            assert (
                                await api_client.post(
                                    f"{op}/result", json={"state": "succeeded"}, headers=auth
                                )
                            ).status_code == 409
                        assert (
                            await api_client.post(f"{op}/start", headers=auth)
                        ).status_code == 200
                        assert (
                            await api_client.post(f"{op}/start", headers=auth)
                        ).status_code == 409
                        data = await local("execute", item)
                        assert data.get("state", "completed") == "completed", data
                        finished = await api_client.post(
                            f"{op}/result", headers=auth, json={"state": "succeeded", "data": data}
                        )
                        assert finished.status_code == 200, finished.text
                        delivered.append(item)
                state = (await api_client.get(f"{path}/run")).json()
                if state["state"] == expected:
                    return
                assert state["state"] not in {"needs_attention", "completed"}, state
                await asyncio.sleep(0.08)

    async def execute_electron(url, pin, mode="execute", version=0):
        process = await desktop(mode, url, pin, project, workspace)
        try:
            first_line = await asyncio.wait_for(process.stdout.readline(), 35)
            if first_line.strip() != b"runtime ready":
                output, _ = await asyncio.wait_for(process.communicate(), 10)
                pytest.fail((first_line + output).decode(errors="replace"))
            await start(project_api, version)
            await check_desktop(process)
            await wait(project_api)
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()

    try:
        if scenario_c:
            assert "Spend on four channels" not in lead_inputs[-1]
            assert "I will prepare a plan around that research goal" not in lead_inputs[-1]
            assert lead_inputs[-1].count(strategy_goal) == 1
            assert all(a["text"] in lead_inputs[-1] for a in selected)
            edited = await api_client.patch(
                project_api, headers=headers, json={"goal": "Revised deadline: 30 days."}
            )
            assert edited.status_code == 200
            path = workspace / "outputs" / "strategy.md"
            assert not path.exists()
            gate, = planned["approvals"]
            approved = await api_client.post(
                f"{business}/approvals/{gate['id']}/approve", json={}, headers=headers
            )
            assert approved.status_code == 200 and approved.json()["outcome"] == "approved"
            assert not path.exists()
            await start(project_api)
            await wait(project_api, deliver=True)
            assert len(delivered) == 1 and path.read_text(encoding="utf8") == checked
            assert model_routes.count(models[1]) == 2
            lead_responses.append(_final_text(planned["tasks"], goal=strategy_goal))
            report = await api_client.post(_final_url(brief, biz), headers=headers)
            assert report.status_code == 200, report.text
            assert all(a["text"] in lead_inputs[-1] for a in selected)
            assert "Revised deadline" in lead_inputs[-1] and "No outreach" in lead_inputs[-1]
            assert "total_usd" in lead_inputs[-1]
            artifact, = report.json()["report"]["artifacts"]
            assert artifact["revision"] == sha256(path.read_bytes()).hexdigest()
            return
        continuation = await api_client.patch(
            project_api, headers=headers,
            json={"goal": "Use inputs/market-data.csv for cohort B.", "aiBudget": "100"},
        )
        assert continuation.status_code == 200, continuation.text
        reopened = await api_client.get(project_api)
        assert reopened.json()["goal"] == "Use inputs/market-data.csv for cohort B."
        if electron:
            url, pin, restart = desktop_api
            workspace = Path((await local("root"))["root"])
            await execute_electron(url, pin)
            if web_ui:
                print("Acceptance: first cycle executed through Desktop.", flush=True)
        else:
            await start(project_api)
            try:
                await wait(project_api, deliver=True)
            except TimeoutError:
                state = (await api_client.get(f"{project_api}/run")).json()
                pytest.fail(f"run={state}; operations={delivered}; provider turns={model_calls}")
            assert len(delivered) == 6
        lead_responses.append(_final_text(planned["tasks"], learnings=[
            {"title": "Cohort baseline", "category": "results", "body": learning},
        ]))
        report = await api_client.post(_final_url(brief, biz), headers=headers)
        assert report.status_code == 200, report.text
        artifacts = report.json()["report"]["artifacts"]
        assert {item["path"][-1] for item in artifacts} == set(contents)
        for artifact in artifacts:
            name = artifact["path"][-1]
            data = (workspace / Path(*artifact["path"])).read_bytes()
            assert data.decode() == contents[name]
            assert sha256(data).hexdigest() == artifact["revision"]
        async with session_factory(test_engine)() as db:
            rows = (
                await db.scalars(
                    select(RuntimeOperation).where(RuntimeOperation.project_id == project)
                )
            ).all()
        assert len(rows) == 6 and all(row.status == "succeeded" for row in rows)
        assert all(row.started_at and row.started_by == row.authorizer_id for row in rows)
        assert any((t.get("acceptance") or {}).get("total_usd") == 480 for t in planned["tasks"])
        assert all("Cohort B" not in row.payload for row in rows)
        attempts = {(row.id, row.task_id, row.generation) for row in rows}
        assert all(
            (item["operationId"], item["taskId"], item["generation"]) in attempts
            for item in artifacts
        )
        if not electron:
            history = await api_client.get(f"{delivery}/operations", headers=auth)
            assert history.status_code == 200
            assert {entry["id"] for entry in history.json()} == {item["id"] for item in delivered}
            stale = await api_client.post(
                f"{delivery}/operations/{delivered[0]['id']}/result",
                headers=auth,
                json={"state": "succeeded", "data": {}},
            )
            assert stale.status_code == 409
        brain = (await api_client.get(f"{business}/brain", params={"project_id": project})).json()
        assert any(item["body"] == learning for item in brain["items"])

        first_report = report.json()
        initial_run = (await api_client.get(f"{project_api}/run")).json()
        plan["tasks"] = [
            {"key": "extend", "title": "Extend the cohort review", "owner_agent_id": reviewer_id}
        ]
        next_goal = "Use the existing cohort review to recommend a follow-up comparison."
        if web_ui:
            lead_responses.extend([
                "I will prepare a plan around that research goal.", VALID_TEXT,
                SUMMARY_TEXT, json.dumps(plan),
            ])
            await check_desktop(await desktop("plan", url, pin, project, workspace))
            continuation = (await api_client.get(f"{project_api}/workflow")).json()["briefId"]
        else:
            continuation = await brief_for(next_goal, project)
            still_finalized = (await api_client.get(f"{project_api}/workflow")).json()
            assert still_finalized["finalization"] == first_report
            lead_responses.append(json.dumps(plan))
        second_response = await api_client.post(_plan_url(continuation, biz), headers=headers)
        assert second_response.status_code == 200, second_response.text
        second = second_response.json()
        assert second["project"]["id"] == project
        assert len(second["tasks"]) == 1
        sent = len(model_routes)
        duplicate = await api_client.post(_plan_url(continuation, biz), headers=headers)
        assert duplicate.status_code == 200, duplicate.text
        saved_task, = duplicate.json()["tasks"]
        planned_task, = second["tasks"]
        assert saved_task["id"] == planned_task["id"]
        assert saved_task["dependsOn"] == planned_task["dependsOn"]
        assert Decimal(saved_task["costAccrued"]) == Decimal(planned_task["costAccrued"])
        manual = await api_client.post(
            f"{project_api}/tasks/{second['tasks'][0]['id']}/executions", headers=headers, json={},
        )
        assert manual.status_code == 409 and len(model_routes) == sent
        staged = (await api_client.get(f"{project_api}/run")).json()
        assert staged["allowedActions"] == ["start"]
        assert staged["version"] > initial_run["version"]
        stale = await api_client.post(
            f"{project_api}/run/start", headers=headers,
            json={"expectedVersion": initial_run["version"]},
        )
        assert stale.status_code == 409, stale.text
        if electron:
            await execute_electron(url, pin, mode="continue", version=staged["version"])
            if web_ui:
                print("Acceptance: second cycle used the existing Desktop workspace.", flush=True)
        else:
            await start(project_api, staged["version"])
            await wait(project_api, deliver=True)
            assert len(delivered) == 8
        lead_responses.append(_final_text(second["tasks"], goal=next_goal))
        second_report = await api_client.post(_final_url(continuation, biz), headers=headers)
        assert second_report.status_code == 200, second_report.text
        second_json = second_report.json()
        first_cost = Decimal(first_report["costs"]["ai_spent"])
        assert Decimal(second_json["costs"]["ai_spent"]) > first_cost
        assert [item["id"] for item in second_json["report"]["completed_tasks"]] == [
            second["tasks"][0]["id"]
        ]
        artifact, = second_json["report"]["artifacts"]
        assert artifact["path"] == ["reports", "follow-up.md"]
        follow_up = (workspace / "reports" / "follow-up.md").read_bytes()
        assert follow_up.decode() == follow_up_text
        assert sha256(follow_up).hexdigest() == artifact["revision"]
        assert (workspace / "reports" / "review.md").read_text(
            encoding="utf8"
        ) == contents["review.md"]
        restored_workflow = (await api_client.get(f"{project_api}/workflow")).json()
        assert restored_workflow["finalization"] == second_json
        assert restored_workflow["previousReports"] == [first_report]
        reviewer = (await api_client.get(f"{business}/agents/{reviewer_id}/capabilities")).json()
        assert reviewer["knowledgeAccess"] is True and Decimal(reviewer["confirmedAiCost"]) > 0
        assert Decimal(reviewer["unsettledAiCost"]) == 0
        archived = await api_client.patch(project_api, json={"archived": True}, headers=headers)
        assert archived.status_code == 200 and archived.json()["archived"]
        blocked = await api_client.post(
            f"{business}/briefs", json={"goal": "Continue", "projectId": project}, headers=headers
        )
        assert blocked.status_code == 409
        restored = await api_client.patch(project_api, json={"archived": False}, headers=headers)
        assert restored.status_code == 200 and not restored.json()["archived"]
        if electron:
            restarted = create_app(api_app.state.settings)
            restarted.state.session_factory = session_factory(test_engine)
            await restart(restarted)
            await check_desktop(await desktop("reopen", url, pin, project, workspace))
            assert (await api_client.get(f"{project_api}/workflow")).json() == restored_workflow
            if web_ui:
                print("Acceptance: API and Desktop restarted. Opening Ask Fluxus.", flush=True)
                lead_responses.append(
                    "The saved follow-up compares the next cohort with the baseline."
                )
                await check_desktop(await desktop("browser", url, pin, project, workspace))
                assert (await api_client.get(f"{project_api}/workflow")).json() == restored_workflow
                assert dialogue_calls[-1]["request"] == "What did the second cycle produce?"
                assert dialogue_calls[-1]["context"]["workspace_reference_labels"] == [
                    "reports/review.md",
                ]
        reopened_chat = await api_client.get(
            f"{business}/conversation", params={"projectId": project}
        )
        expected_messages = ["Grow fast", next_goal]
        if web_ui:
            expected_messages.append("What did the second cycle produce?")
        assert [
            m["text"] for m in reopened_chat.json()["messages"] if m["role"] == "user"
        ] == expected_messages
        plan["tasks"] = [
            {"key": "learn", "title": "Retrieve cohort guidance", "owner_agent_id": reviewer_id}
        ]
        _, later = await make_project()
        later_api = f"{business}/projects/{later['project']['id']}"
        await start(later_api)
        await wait(later_api)
        assert not lead_responses and set(model_routes) == set(models)
        async with session_factory(test_engine)() as db:
            records = (await db.scalars(select(UsageRecord).where(
                UsageRecord.business_id == biz, UsageRecord.agent_id.in_(agent_ids),
            ))).all()
        assert {(row.agent_id, row.model) for row in records} == set(
            zip(agent_ids, models[1:], strict=True)
        )
        assert all(row.provider == "openrouter" and row.total_tokens > 0 for row in records)
        if not electron:
            plan["tasks"] = [
                {"key": "strategy", "title": "Prepare strategy", "owner_agent_id": strategy_id}
            ]
            _, unbound = await make_project()
            unbound_id = unbound["project"]["id"]
            unbound_api = f"{business}/projects/{unbound_id}"
            await start(unbound_api)
            await wait(unbound_api, expected="needs_attention")
            async with session_factory(test_engine)() as db:
                assert (
                    await db.scalar(
                        select(RuntimeOperation.id).where(RuntimeOperation.project_id == unbound_id)
                    )
                    is None
                )

            for interruption in ("offline", "lost_reply", "folder_revoked", "agent_revoked"):
                already_started = interruption == "lost_reply"
                _, interrupted = await make_project()
                interrupted_id = interrupted["project"]["id"]
                interrupted_api = f"{business}/projects/{interrupted_id}"
                route = f"{devices}/{device}/projects/{interrupted_id}"
                assert (
                    await api_client.put(route, headers=auth, json={"read": True, "write": True})
                ).status_code == 200
                await start(interrupted_api)
                async with asyncio.timeout(10):
                    while True:
                        poll = await api_client.post(f"{route}/poll", headers=auth)
                        assert poll.status_code == 200, poll.text
                        item = poll.json()["job"]
                        if item:
                            assert poll.json()["pendingCount"] == 1
                            break
                        await asyncio.sleep(0.1)
                operation = f"{route}/operations/{item['id']}"
                if already_started:
                    assert (
                        await api_client.post(f"{operation}/start", headers=auth)
                    ).status_code == 200
                if interruption == "folder_revoked":
                    for allowed in (False, True):
                        response = await api_client.put(
                            route, headers=auth, json={"read": True, "write": allowed}
                        )
                        assert response.status_code == 200
                    outcome = "cancelled"
                elif interruption == "agent_revoked":
                    for allowed in ([], ["workspace.create"]):
                        response = await api_client.patch(
                            f"{business}/agents/{strategy_id}/capabilities",
                            headers=headers,
                            json={"workspace": allowed},
                        )
                        assert response.status_code == 200
                    outcome = "cancelled"
                else:
                    # Advance only the operation's expiry to model an offline device.
                    async with session_factory(test_engine)() as db, db.begin():
                        await db.execute(
                            update(RuntimeOperation)
                            .where(RuntimeOperation.id == item["id"])
                            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
                        )
                    outcome = "unknown" if already_started else "expired"
                await wait(interrupted_api, expected="needs_attention")
                reconnect = await api_client.post(f"{route}/poll", headers=auth)
                assert reconnect.json() == {"job": None, "pendingCount": 0}
                history = await api_client.get(f"{route}/operations", headers=auth)
                assert [entry["state"] for entry in history.json()] == [outcome]
                assert (
                    await api_client.post(f"{operation}/start", headers=auth)
                ).status_code == 409
            assert (
                await api_client.delete(f"{devices}/{device}", headers=headers)
            ).status_code == 200
            assert (await api_client.post(f"{delivery}/poll", headers=auth)).status_code == 404
        evidence = os.environ.get("FLUXUS_RUNTIME_EVIDENCE_DIR")
        if evidence:
            folder = Path(tempfile.mkdtemp(prefix="engine-delivery-", dir=evidence))
            for item in [*artifacts, artifact]:
                source = workspace / Path(*item["path"])
                (folder / source.name).write_bytes(source.read_bytes())
            (folder / "provenance.json").write_text(
                json.dumps({
                    "projectId": project,
                    "reports": [first_report, second_json],
                    "routing": sorted({row.model for row in records}),
                }, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            print(f"Confirmed Engine-to-runtime evidence: {folder}")
    finally:
        stop.set()
        await worker


@pytest.mark.parametrize("revocation", ["project_permission", "membership"])
async def test_runtime_attempt_and_regrant_fences(session, api_client, revocation):
    headers = await _authed(session, api_client)
    owner = (await api_client.get("/api/v1/auth/me")).json()["user"]["id"]
    now = datetime.now(UTC)
    expiry = now + timedelta(minutes=1)
    task = await make_task(session)
    task.execution_generation = 2
    task.lease_owner = "worker"
    task.lease_expires_at = task.lease_deadline_at = expiry
    await session.commit()
    device = "d" * 32
    auth = {**headers, "X-Runtime-Proof": "e" * 64}
    base = f"/api/v1/businesses/{BIZ}"
    devices = f"{base}/runtime/devices"
    route = f"{devices}/{device}/projects/proj_1"
    assert (await api_client.post(devices, json={"id": device}, headers=auth)).status_code == 200
    permissions = {"read": False, "write": True}
    assert (await api_client.put(route, json=permissions, headers=auth)).status_code == 200
    status_url = f"{devices}/project-status/proj_1"
    status = await api_client.get(status_url)
    assert status.status_code == 200
    assert status.json()["read"] is False and status.json()["write"] is True
    assert (await api_client.get(status_url.replace(BIZ, BIZ_OTHER))).status_code == 404
    granted = await api_client.patch(
        f"{base}/agents/ag_1/capabilities",
        json={"workspace": ["workspace.create"]},
        headers=headers,
    )
    assert granted.status_code == 200
    for item, state, generation in (
        ("old-start", "awaiting_approval", 1),
        ("old-result", "running", 1),
        ("queued", "pending", 2),
        ("in-flight", "running", 2),
    ):
        session.add(
            RuntimeOperation(
                id=item,
                business_id=BIZ,
                project_id="proj_1",
                task_id="t_1",
                generation=generation,
                lease_owner="worker",
                authorizer_id=owner,
                device_id=device,
                capability="workspace.create",
                payload="unneeded",
                status=state,
                created_at=now,
                expires_at=expiry,
                updated_at=now,
            )
        )
    await session.commit()
    assert (
        await api_client.post(f"{route}/operations/old-start/start", headers=auth)
    ).status_code == 409
    stale = await api_client.post(
        f"{route}/operations/old-result/result", json={"state": "failed"}, headers=auth
    )
    assert stale.status_code == 409
    if revocation == "membership":
        membership = await session.get(Membership, (owner, BIZ))
        await session.delete(membership)
        await session.commit()
        assert (await api_client.post(f"{route}/poll", headers=auth)).status_code == 404
        session.add(Membership(user_id=owner, business_id=BIZ, role="owner"))
        await session.commit()
        enrolled = await api_client.post(devices, json={"id": device}, headers=auth)
        assert enrolled.status_code == 200
    else:
        removed = await api_client.put(route, json={"read": False, "write": False}, headers=auth)
        assert removed.status_code == 200
    assert (await api_client.put(route, json=permissions, headers=auth)).status_code == 200
    poll = await api_client.post(f"{route}/poll", headers=auth)
    assert poll.json() == {"job": None, "pendingCount": 0}
    history = await api_client.get(f"{route}/operations", headers=auth)
    assert (await api_client.get(status_url)).json()["recoveryRequired"] == 2
    assert {item["id"]: item["state"] for item in history.json()} == {
        "queued": "cancelled",
        "in-flight": "unknown",
        "old-start": "cancelled",
        "old-result": "unknown",
    }


async def test_only_owner_can_configure_workspace_grants(session, api_client):
    headers = await _authed(session, api_client)
    await make_agent(
        session,
        "workspace_agent",
        tools=["knowledge.search"],
        permissions={
            "read": ["workspace.list"],
            "denied": ["task.result"],
        },
    )
    await session.commit()
    url = f"/api/v1/businesses/{BIZ}/agents/workspace_agent/capabilities"
    payload = {"workspace": ["workspace.read"]}
    assert (await api_client.patch(url, json=payload)).status_code == 403
    assert (
        await api_client.patch(url.replace(BIZ, BIZ_OTHER), json=payload, headers=headers)
    ).status_code == 404
    assert (
        await api_client.patch(url, json={"workspace": ["task.result"]}, headers=headers)
    ).status_code == 422
    assert (await api_client.patch(url, json=payload, headers=headers)).status_code == 200
    get = await api_client.get(url)
    assert {entry["id"] for entry in get.json()["capabilities"]} == {
        "workspace.read",
        "knowledge.search",
    }
    assert len(get.json()["workspaceOptions"]) == 6
    await session.execute(
        update(Membership).where(Membership.business_id == BIZ).values(role="member")
    )
    await session.commit()
    assert (await api_client.patch(url, json={"workspace": []}, headers=headers)).status_code == 403
    assert (await api_client.get(url)).json()["workspaceOptions"] == []
