from hashlib import sha256

from sqlalchemy import delete

from app.persistence.models.membership import Membership
from app.persistence.models.runtime_device import RuntimeDevice
from tests.conftest import login_as, seed_operator
from tests.factories import BIZ, BIZ_OTHER, make_business


async def test_runtime_device_scope_proof_liveness_and_revocation(api_client, session):
    await make_business(session)
    await make_business(session, BIZ_OTHER)
    await seed_operator(session)
    await session.commit()

    csrf = await login_as(api_client)
    proof = "a" * 64
    device = "b" * 32
    url = f"/api/v1/businesses/{BIZ}/runtime/devices"
    headers = {"X-CSRF-Token": csrf, "X-Runtime-Proof": proof}
    unactioned = await api_client.post(url, json={"id": device}, headers={"X-Runtime-Proof": proof})
    assert unactioned.status_code == 403
    bad = await api_client.post(
        url,
        json={"id": device},
        headers={
            **headers,
            "X-Runtime-Proof": "bad-secret",
        },
    )
    assert bad.status_code == 422 and "bad-secret" not in bad.text

    first = await api_client.post(url, json={"id": device}, headers=headers)
    assert first.status_code == 200, first.text
    assert first.json()["id"] == device and proof not in first.text
    assert (await api_client.post(url, json={"id": device}, headers=headers)).json() == first.json()
    stored = await session.get(RuntimeDevice, device)
    assert stored is not None and stored.proof_digest == sha256(proof.encode()).hexdigest()

    heartbeat = f"{url}/{device}/heartbeat"
    assert (
        await api_client.post(
            heartbeat,
            headers={
                **headers,
                "X-Runtime-Proof": "f" * 64,
            },
        )
    ).status_code == 404
    assert (await api_client.get(url.replace(BIZ, BIZ_OTHER))).status_code == 404
    checked = await api_client.post(heartbeat, headers=headers)
    assert checked.status_code == 200 and checked.json()["lastSeenAt"] >= first.json()["lastSeenAt"]

    revoked = await api_client.delete(f"{url}/{device}", headers=headers)
    assert revoked.status_code == 200 and revoked.json()["revoked"] is True
    assert (await api_client.post(heartbeat, headers=headers)).status_code == 404
    assert (await api_client.post(url, json={"id": device}, headers=headers)).status_code == 404

    await session.execute(delete(Membership).where(Membership.business_id == BIZ))
    await session.commit()
    assert (await api_client.get(url)).status_code == 404
    session.expire_all()
    assert await session.get(RuntimeDevice, device) is None
