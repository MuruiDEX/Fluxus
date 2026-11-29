"""Seed a fresh, isolated loopback database for the autonomous browser suite."""

import asyncio
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.passwords import hash_password  # noqa: E402
from app.persistence.engine import create_engine_from_url, session_factory  # noqa: E402
from app.persistence.models.user import User  # noqa: E402
from app.persistence.repositories.concrete import BriefRepository, MembershipRepository  # noqa: E402
from tests.factories import make_agent, make_approval, make_business, make_project, make_task  # noqa: E402

BIZ = "biz_autonomous"
AGENT = "auto_agent"

# Task IDs sort in dependency order, except b2 deliberately precedes the gated task.
PROJECTS = {
    "a": [("a1", [], False), ("a2", ["a1"], False), ("a3", ["a2"], False)],
    "b": [("b1", [], False), ("b2", [], False), ("b3", ["b1"], True)],
    "reject": [("r1", [], True)],
    "c": [("c1", [], False), ("c2", ["c1"], False)],
    "d": [("d1", [], False), ("d2", ["d1"], True)],
    "e": [("e1", [], False)],
    "f": [("f0", [], False), ("f1", ["f0"], False), ("f2", ["f1"], False)],
    "parallel": [
        ("p1", [], False), ("p2", [], False), ("p4", [], False),
        ("p3", ["p1", "p2", "p4"], False),
    ],
}


async def seed(url: str) -> None:
    engine = create_engine_from_url(url)
    try:
        async with session_factory(engine)() as session, session.begin():
            await make_business(session, BIZ)
            session.add(
                User(
                    id="auto_owner",
                    email="autonomous@example.test",
                    display_name="Run Operator",
                    password_hash=hash_password("isolated-autonomous-test-1"),
                )
            )
            await session.flush()
            await MembershipRepository().grant(session, "auto_owner", BIZ, "owner")
            await make_agent(session, AGENT, BIZ)
            await make_agent(session, "auto_analyst", BIZ, name="Analyst")
            for key, tasks in PROJECTS.items():
                project = f"auto_{key}"
                await make_project(session, project, BIZ, title=f"Autonomous {key}", ai_budget="10")
                await BriefRepository().create(
                    session,
                    BIZ,
                    {
                        "id": f"auto_brief_{key}",
                        "project_id": project,
                        "goal": "Verify autonomous execution",
                        "status": "planned",
                    },
                )
                for task, deps, gated in tasks:
                    gate = None
                    if gated:
                        gate = f"auto_gate_{key}"
                        await make_approval(
                            session,
                            gate,
                            BIZ,
                            project_id=project,
                            requested_by_agent_id=AGENT,
                            title=f"Authorize {key}",
                        )
                    await make_task(
                        session,
                        task,
                        BIZ,
                        project,
                        "auto_analyst" if task == "p2" else AGENT,
                        title=f"Task [auto:{task}]",
                        status="not_started",
                        depends_on=deps,
                        approval_gate_id=gate,
                    )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    address = os.environ.get("FLUXUS_AUTONOMOUS_E2E_DB", "")
    parts = urlsplit(address)
    if (
        parts.scheme != "postgresql+asyncpg"
        or parts.hostname != "127.0.0.1"
        or not parts.port
        or parts.port in {5432, 5433, 55433}
        or parts.path != "/muse_autonomous_e2e"
        or parts.query
        or parts.fragment
    ):
        raise SystemExit(
            "An explicitly isolated numeric-loopback autonomous E2E database is required."
        )
    asyncio.run(seed(address))
