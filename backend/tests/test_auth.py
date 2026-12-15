"""Auth endpoints: login/logout/me, throttling, CSRF, session lifecycle."""

from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.identity import hash_session_id
from app.core.passwords import hash_password, needs_rehash, verify_password
from app.core.rate_limit import LoginThrottle
from app.main import create_app
from app.persistence.engine import session_factory
from app.persistence.models.business import Business
from tests.factories import BIZ, make_business


async def _user(session: AsyncSession, uid: str = "u_auth", email: str = "op@example.com") -> None:
    from app.persistence.models.user import User

    session.add(
        User(id=uid, email=email, password_hash=hash_password("correct-horse-1"), display_name="Op")
    )
    await session.flush()
    await session.commit()
    await session.commit()


async def _client_for(test_engine, **settings_over) -> httpx.AsyncClient:
    data: dict = {"environment": "test"}
    data.update(settings_over)
    app = create_app(Settings(**data))
    app.state.session_factory = session_factory(test_engine)
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://testserver")


async def _login(
    client: httpx.AsyncClient, email: str = "op@example.com", password: str = "correct-horse-1"
):
    return await client.post("/api/v1/auth/login", json={"email": email, "password": password})


async def test_passwords_hash_verify_rehash() -> None:
    hashed = hash_password("correct-horse-1")
    assert hashed != "correct-horse-1" and verify_password(hashed, "correct-horse-1")
    assert not verify_password(hashed, "wrong")
    assert not verify_password("not-a-hash", "wrong")
    assert needs_rehash("not-a-hash") is True


async def test_throttle_bounds() -> None:
    throttle = LoginThrottle(max_attempts=2, window_seconds=60)
    assert throttle.check("a") and throttle.check("a")
    throttle.record("a")
    throttle.record("a")
    assert not throttle.check("a")
    assert throttle.check("b")  # per-key isolation


async def test_login_ok_sets_cookie_and_returns_csrf(session: AsyncSession, test_engine) -> None:
    await _user(session)
    await make_business(session)
    await session.commit()
    from app.persistence.repositories.concrete import MembershipRepository

    async with session_factory(test_engine)() as s2:
        await MembershipRepository().grant(s2, "u_auth", BIZ, "owner")
        await s2.commit()
    async with await _client_for(test_engine) as client:
        res = await _login(client)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["user"]["email"] == "op@example.com"
        assert body["csrf_token"] and body["businesses"] == [BIZ]
        assert "bos_session=" in res.headers.get("set-cookie", "")
        assert "httponly" in res.headers["set-cookie"].lower()


async def test_login_unknown_email_matches_wrong_password(
    session: AsyncSession, test_engine
) -> None:
    await _user(session)
    async with await _client_for(test_engine) as client:
        bad_pass = await _login(client, password="nope")
        unknown = await _login(client, email="ghost@example.com", password="nope")
    assert bad_pass.status_code == 401 and unknown.status_code == 401
    for res in (bad_pass, unknown):
        err = res.json()["error"]
        assert err["code"] == "unauthorized"
        assert err["message"] == "Invalid email or password."
        assert err["trace_id"]  # present but unique per request — never compared


async def test_login_throttled_after_budget(session: AsyncSession, test_engine) -> None:
    await _user(session)
    settings = {"login_max_attempts": 2, "login_window_seconds": 600}
    async with await _client_for(test_engine, **settings) as first:
        assert (await _login(first, password="nope")).status_code == 401
        assert (await _login(first, password="nope")).status_code == 401
    async with await _client_for(test_engine, **settings) as second:
        res = await _login(second, password="nope")
        assert res.status_code == 429
        assert res.json()["error"]["code"] == "rate_limited"


async def test_logout_revokes_and_me_forgets(session: AsyncSession, test_engine) -> None:
    await _user(session)
    async with await _client_for(test_engine) as client:
        res = await _login(client)
        csrf = res.json()["csrf_token"]
        me = await client.get("/api/v1/auth/me")
        assert me.status_code == 200
        out = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
        assert out.status_code == 200
        # Cookie cleared by the client jar automatically? httpx keeps it вЂ”
        # server-side revocation is what matters:
        me2 = await client.get("/api/v1/auth/me")
        assert me2.status_code == 401


async def test_me_reissues_csrf_token_after_client_memory_loss(
    session: AsyncSession, test_engine
) -> None:
    """Full page load wipes the browser's in-memory token while the HttpOnly
    cookie survives: /auth/me must hand the same token back so later
    mutations (e.g. logout) keep working without re-login."""
    await _user(session)
    async with await _client_for(test_engine) as client:
        res = await _login(client)
        assert res.status_code == 200, res.text
        csrf = res.json()["csrf_token"]
        raw_cookie = client.cookies.get("bos_session")
        assert raw_cookie

    # Fresh client = fresh JS context: cookie only, no memory of the token.
    async with await _client_for(test_engine) as reloaded:
        reloaded.cookies.set("bos_session", raw_cookie)
        me = await reloaded.get("/api/v1/auth/me")
        assert me.status_code == 200, me.text
        assert me.json()["csrf_token"] == csrf
        out = await reloaded.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
        assert out.status_code == 200, out.text


async def test_expired_session_rejected(session: AsyncSession, test_engine) -> None:
    await _user(session)
    from app.persistence.repositories.concrete import AuthSessionRepository

    async with session_factory(test_engine)() as s2:
        await AuthSessionRepository().create(
            s2,
            id_hash=hash_session_id("stale-raw-id"),
            user_id="u_auth",
            csrf_token="csrf-x",
            created_at=datetime.now(UTC) - timedelta(hours=2),
            expires_at=datetime.now(UTC) - timedelta(seconds=1),
        )
        await s2.commit()
    async with await _client_for(test_engine) as client:
        client.cookies.set("bos_session", "stale-raw-id")
        res = await client.get("/api/v1/auth/me")
        assert res.status_code == 401


async def test_csrf_required_on_mutation_but_not_on_read(
    session: AsyncSession, test_engine
) -> None:
    await _user(session)
    async with await _client_for(test_engine) as client:
        res = await _login(client)
        csrf = res.json()["csrf_token"]
        # Safe method works without any CSRF header.
        assert (await client.get("/api/v1/auth/me")).status_code == 200
        # Mutation without token → 403 with the contract `forbidden` code.
        missing = await client.post("/api/v1/auth/logout")
        assert missing.status_code == 403
        assert missing.json()["error"]["code"] == "forbidden"
        bad = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": "nope"})
        assert bad.status_code == 403
        assert bad.json()["error"]["code"] == "forbidden"
        ok = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
        assert ok.status_code == 200


async def test_unknown_email_costs_a_password_verify(
    session: AsyncSession, test_engine, monkeypatch
) -> None:
    """No timing oracle: unknown email runs one dummy Argon2 verify."""
    import app.api.v1.auth as auth_module

    await _user(session)
    calls: list[str] = []
    real_verify = auth_module.verify_password

    def counting(password_hash: str, password: str) -> bool:
        calls.append(password_hash)
        return real_verify(password_hash, password)

    monkeypatch.setattr(auth_module, "verify_password", counting)
    async with await _client_for(test_engine) as client:
        unknown = await _login(client, email="ghost@example.com", password="nope")
        assert unknown.status_code == 401
        assert unknown.json()["error"]["code"] == "unauthorized"
    assert len(calls) == 1  # dummy-hash verify ran even with no such user


async def test_account_self_service_survives_app_restart(session, test_engine):
    await _user(session)
    await _user(session, "u_foreign", "foreign@example.test")
    async with (
        await _client_for(test_engine) as current,
        await _client_for(test_engine) as other_device,
        await _client_for(test_engine) as foreign,
    ):
        assert (await _login(other_device)).status_code == 200
        assert (await _login(foreign, email="foreign@example.test")).status_code == 200
        logged_in = await _login(current)
        assert logged_in.json()["businesses"] == []
        headers = {"X-CSRF-Token": logged_in.json()["csrf_token"]}
        profile = "/api/v1/auth/profile"
        create = "/api/v1/businesses"
        revoke = "/api/v1/auth/sessions/revoke-others"
        for path, method, body in [
            (profile, "PATCH", {"displayName": "Avery"}),
            (create, "POST", {"name": "Northstar"}),
            (revoke, "POST", None),
        ]:
            without_token = await current.request(method, path, json=body)
            assert without_token.status_code == 403
        assert (await current.patch(profile, headers=headers, json={
            "displayName": "Avery", "email": "foreign@example.test",
        })).status_code == 422
        profile_save = await current.patch(
            profile, headers=headers, json={"displayName": " Avery "},
        )
        assert profile_save.status_code == 200
        assert profile_save.json()["displayName"] == "Avery"
        business_ids = []
        for name in ("Northstar Studio", "Northstar Labs"):
            business = await current.post(create, headers=headers, json={
                "name": name, "industry": "Research", "context": f"Focus on {name}.",
            })
            assert business.status_code == 201, business.text
            business_ids.append(business.json()["id"])
            assert business.json()["industry"] == "Research"
            assert business.json()["context"] is None
            assert (await foreign.get(f"{create}/{business_ids[-1]}")).status_code == 404
        assert len(set(business_ids)) == 2
        updated = await current.patch(f"{create}/{business_ids[1]}", headers=headers, json={
            "name": "Northstar Research", "context": "Compare regional demand.",
        })
        assert updated.status_code == 200
        read_profile = await current.get(f"{create}/{business_ids[1]}")
        assert read_profile.json()["context"] == "Compare regional demand."
        assert (await current.patch(f"{create}/{business_ids[0]}", headers=headers,
                                    json={"aiBudget": "10.00"})).status_code == 200
        assert (await current.post(revoke, headers=headers)).json()["revoked"] == 1
        assert (await current.post(revoke, headers=headers)).json()["revoked"] == 0
        assert (await other_device.get("/api/v1/auth/me")).status_code == 401
        assert (await foreign.get("/api/v1/auth/me")).status_code == 200
        async with await _client_for(test_engine) as restarted:
            restarted.cookies.update(current.cookies)
            identity = (await restarted.get("/api/v1/auth/me")).json()
            assert identity["user"]["displayName"] == "Avery"
            assert set(identity["businesses"]) == set(business_ids)
        async with session_factory(test_engine)() as restarted_db:
            stored = await restarted_db.get(Business, business_ids[1])
            assert stored.planning_context == "Compare regional demand."


async def test_verified_registration_and_recovery(session, test_engine, tmp_path):
    import json
    from hashlib import sha256
    from urllib.parse import parse_qs, urlsplit

    from sqlalchemy import update

    from app.persistence.models.account_challenge import AccountChallenge

    settings = {"account_email_transport": "outbox", "account_outbox_path": str(tmp_path)}
    auth = "/api/v1/auth"
    email = "verified@example.test"
    original = "fixture-password-old"
    replacement = "fixture-password-new"

    def token(kind, recipient):
        messages = [json.loads(p.read_text(encoding="utf-8")) for p in tmp_path.glob("*.json")]
        (message,) = [m for m in messages if m["purpose"] == kind and m["to"] == recipient]
        return parse_qs(urlsplit(message["link"]).fragment)[kind][0]

    async with await _client_for(test_engine, **settings) as first:
        response = await first.post(auth + "/register", json={"email": email})
        assert response.status_code == 202
        assert (await _login(first, email, original)).status_code == 401
        registration = {"token": token("verify", email), "password": original,
                        "displayName": "Verified Owner"}
        assert (await first.post(auth + "/verify-email", json=registration)).status_code == 200
        assert (await first.post(auth + "/verify-email", json=registration)).status_code == 400
        assert (await _login(first, email, original)).status_code == 200
        requested = await first.post(auth + "/forgot-password", json={"email": email})
        unknown = await first.post(
            auth + "/forgot-password", json={"email": "unknown@example.test"},
        )
        assert requested.status_code == unknown.status_code == 202
        assert requested.json() == unknown.json()
        assert len(list(tmp_path.glob("*.json"))) == 2
        async with await _client_for(test_engine, **settings) as second:
            reset = {"token": token("reset", email), "password": replacement}
            invalid = await second.post(auth + "/reset-password", json={
                "token": reset["token"], "password": "too-short",
            })
            assert invalid.status_code == 422
            assert reset["token"] not in invalid.text and "too-short" not in invalid.text
            assert (await second.post(auth + "/reset-password", json=reset)).status_code == 200
            assert (await second.post(auth + "/reset-password", json=reset)).status_code == 400
            assert (await first.get(auth + "/me")).status_code == 401
            assert (await _login(second, email, original)).status_code == 401
            assert (await _login(second, email, replacement)).status_code == 200
            assert (await second.post(auth + "/register", json={
                "email": "expiry@example.test",
            })).status_code == 202
            expired = token("verify", "expiry@example.test")
            async with session.begin():
                await session.execute(update(AccountChallenge).where(
                    AccountChallenge.digest == sha256(expired.encode()).hexdigest(),
                ).values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
            assert (await second.post(auth + "/verify-email", json={
                "token": expired, "password": original, "displayName": "Expired",
            })).status_code == 400
