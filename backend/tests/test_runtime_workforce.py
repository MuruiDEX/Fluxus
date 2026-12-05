"""Worker + scoped API + actual Desktop filesystem runtime on a temporary workspace."""

import asyncio
import base64
import json
import os
import socket
import tempfile
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from pathlib import Path

import pytest
import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from sqlalchemy import select, update

from app.execution.worker import serve
from app.llm.mock import MockProvider
from app.main import create_app
from app.persistence.engine import session_factory
from app.persistence.models.membership import Membership
from app.persistence.models.runtime_operation import RuntimeOperation
from app.usage.pricing import register_tariff
from app.usage.tariffs import Tariff
from tests.factories import BIZ, BIZ_OTHER, make_agent, make_task
from tests.test_briefs import _authed, _mocked
from tests.test_finalize import _final_text, _final_url
from tests.test_planning import _make_plannable, _plan, _plan_url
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
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]

    @asynccontextmanager
    async def serve_api(app):
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                lifespan="off",
                log_level="warning",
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


async def test_worker_delivers_workspace_operations_and_reports_artifacts(
    session,
    api_client,
    test_engine,
    monkeypatch,
    tmp_path,
):
    from tests.conftest import OPERATOR_EMAIL

    headers = await _authed(session, api_client)
    origin = "https://fixture.example"
    who = (await api_client.get("/api/v1/auth/me")).json()
    assert who["user"]["email"] == OPERATOR_EMAIL
    owner = who["user"]["id"]
    await make_agent(session, "analyst")
    await make_agent(session, "reviewer", tools=["knowledge.search"])
    await session.commit()
    register_tariff(Tariff("mock", "mock", Decimal("0.01"), Decimal("0.01")))
    settings = SETTINGS.model_copy(
        update={
            "integration_encryption_key": "synthetic workspace test encryption",
        }
    )
    api_client._transport.app.state.settings.integration_encryption_key = (
        settings.integration_encryption_key
    )
    business = f"/api/v1/businesses/{BIZ}"
    grants = ["workspace.read", "workspace.create"]
    for agent_id in ("ag_1", "analyst", "reviewer"):
        result = await api_client.patch(
            f"{business}/agents/{agent_id}/capabilities",
            json={"workspace": grants},
            headers=headers,
        )
        assert result.status_code == 200, result.text
        assert {
            entry["id"]
            for entry in result.json()["capabilities"]
            if entry["id"].startswith("workspace.")
        } == set(grants)

    plan = _plan()
    plan["tasks"] = [
        {"key": "analysis", "title": "Analyze market data", "owner_agent_id": "ag_1"},
        {"key": "strategy", "title": "Prepare strategy", "owner_agent_id": "analyst"},
        {
            "key": "review",
            "title": "Review market artifacts",
            "owner_agent_id": "reviewer",
            "depends_on": ["analysis", "strategy"],
        },
    ]

    async def make_project():
        brief, _ = await _make_plannable(api_client, headers, monkeypatch, [json.dumps(plan)])
        result = await api_client.post(_plan_url(brief), headers=headers)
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
    profile = tmp_path / "profile"
    profile.mkdir()
    workspace = None
    identity = dict(origin=origin, user=owner, business=BIZ, project=project, device=device)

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

    electron = bool(os.environ.get("FLUXUS_ELECTRON_BINARY"))
    if not electron:
        workspace = Path((await local("bind"))["root"])
        assert (
            await api_client.put(delivery, headers=auth, json={"read": True, "write": True})
        ).status_code == 200
        (workspace / "inputs" / "market-data.csv").write_bytes(b"cohort,responses\nB,27\n")
    contents = {
        "analysis.md": "# Analysis\nCohort B: 27 responses.\n",
        "strategy.md": "# Strategy\nUse cohort B as the baseline.\n",
        "review.md": "# Review\nBoth artifacts agree on the cohort B baseline.\n",
    }
    learning = "Use cohort B as a comparison baseline for the next study."

    def call(name, path, **data):
        return {"capability": f"workspace.{name}", "arguments": {"path": path, **data}}

    def tools(*requests):
        return json.dumps({"summary": "Working with evidence", "tool_requests": requests})

    class Provider(MockProvider):
        async def complete(self, request):
            first = request.messages[1].content
            latest = request.messages[-1].content
            model_calls.append(first.splitlines())
            if "Analyze market data" in first:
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
                if latest == first:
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
            elif latest == first:
                output = tools({"capability": "knowledge.search", "arguments": {"query": "cohort"}})
            else:
                assert learning in latest
                output = json.dumps({"summary": learning})
            return await MockProvider(texts=[output]).complete(request)

    stop = asyncio.Event()
    worker = asyncio.create_task(
        serve(session_factory(test_engine), settings, stop, provider_factory=lambda _: Provider())
    )
    delivered = []
    model_calls = []

    async def start(path):
        response = await api_client.post(
            f"{path}/run/start", headers=headers, json={"expectedVersion": 0}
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
                                op.replace(BIZ, BIZ_OTHER),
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

    async def desktop(mode, url, pin):
        return await asyncio.create_subprocess_exec(
            "node",
            str(DRIVER.with_name("runtime-electron-acceptance.cjs")),
            mode,
            url,
            pin,
            str(profile),
            str(workspace),
            BIZ,
            project,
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
        output, _ = await asyncio.wait_for(process.communicate(), 50)
        assert process.returncode == 0, output.decode(errors="replace")

    async def execute_electron(url, pin):
        process = await desktop("execute", url, pin)
        try:
            first_line = await asyncio.wait_for(process.stdout.readline(), 35)
            if first_line.strip() != b"runtime ready":
                output, _ = await asyncio.wait_for(process.communicate(), 10)
                pytest.fail((first_line + output).decode(errors="replace"))
            await start(project_api)
            await check_desktop(process)
            await wait(project_api)
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()

    try:
        if electron:
            url, pin, serve_api = local_https(tmp_path)
            identity["origin"] = url
            workspace = Path((await local("root"))["root"])
            async with serve_api(api_client._transport.app):
                await execute_electron(url, pin)
        else:
            await start(project_api)
            try:
                await wait(project_api, deliver=True)
            except TimeoutError:
                state = (await api_client.get(f"{project_api}/run")).json()
                pytest.fail(f"run={state}; operations={delivered}; provider turns={model_calls}")
            assert len(delivered) == 6
        _mocked(
            monkeypatch,
            MockProvider(
                texts=[
                    _final_text(
                        planned["tasks"],
                        learnings=[
                            {"title": "Cohort baseline", "category": "results", "body": learning},
                        ],
                    )
                ]
            ),
        )
        report = await api_client.post(_final_url(brief), headers=headers)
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
        if electron:
            restarted = create_app(api_client._transport.app.state.settings)
            restarted.state.session_factory = session_factory(test_engine)
            async with serve_api(restarted):
                await check_desktop(await desktop("reopen", url, pin))
        plan["tasks"] = [
            {"key": "learn", "title": "Retrieve cohort guidance", "owner_agent_id": "reviewer"}
        ]
        _, later = await make_project()
        later_api = f"{business}/projects/{later['project']['id']}"
        await start(later_api)
        await wait(later_api)
        if not electron:
            plan["tasks"] = [
                {"key": "strategy", "title": "Prepare strategy", "owner_agent_id": "analyst"}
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
                            f"{business}/agents/analyst/capabilities",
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
            for artifact in artifacts:
                source = workspace / Path(*artifact["path"])
                (folder / source.name).write_bytes(source.read_bytes())
            (folder / "provenance.json").write_text(
                json.dumps(artifacts, ensure_ascii=False, indent=2),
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
