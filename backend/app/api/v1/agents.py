"""Agent lifecycle endpoints (Stage 14).

POST .../agents/{agent_id}/activate (or /disable) flips the agent's active
flag (`hired`) inside the caller's business, plus the audit event in the
SAME transaction — either the flip lands with its audit trail, or nothing
is written at all. Unknown and foreign agents are a uniform 404.

Idempotency: repeating the same transition is success 200 with the current
row — toggles never conflict, and nothing else (tasks, reports, history)
is touched. Disabling refuses FUTURE staffing (task owner, project team,
plan save, execution claim) via `AgentDisabledError` → 422
`agent_disabled`; in-flight runs and stored history are never rewritten.
"""

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.v1.executions import _factory, _settings
from app.api.v1.reads import _agent_response
from app.api.v1.schemas import (
    AgentCapabilitiesResponse,
    AgentCapabilityResponse,
    AgentResponse,
)
from app.capabilities.registry import CAPABILITIES, normalize_grant, resolve_grants
from app.capabilities.runtime import OPERATIONS, retire_operations
from app.core.auth import check_client_contract
from app.core.identity import Identity, require_business, require_business_owner
from app.persistence.models.agent import Agent
from app.persistence.models.runtime_operation import RuntimeOperation
from app.persistence.models.task import Task
from app.persistence.repositories.concrete import (
    ActivityRepository,
    AgentRepository,
    UserRepository,
)

router = APIRouter()
_agents = AgentRepository()
_activity = ActivityRepository()
_users = UserRepository()

# require_business is declared once, as a parameter: FastAPI evaluates it a
# single time per request (dependency cache), so enforcement is identical to
# the sibling routers — but here the handler also needs the Identity value
# to attribute the audit event to the deciding user.
_GUARD = [Depends(check_client_contract)]
_CAPABILITIES_PATH = "/businesses/{business_id}/agents/{agent_id}/capabilities"


class WorkspaceGrantUpdate(BaseModel):
    workspace: list[str] = Field(max_length=len(OPERATIONS))


async def _retire_agent_operations(session, business, agent_id, capabilities):
    await retire_operations(
        session,
        business,
        RuntimeOperation.task_id.in_(
            select(Task.id).where(
                Task.business_id == business,
                Task.owner_agent_id == agent_id,
            )
        ),
        RuntimeOperation.capability.in_(capabilities),
    )


async def _set_active(
    business_id: str,
    agent_id: str,
    hired: bool,
    identity: Identity,
    request: Request,
) -> AgentResponse:
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        async with session.begin():
            agent = await _agents.set_hired(session, business_id, agent_id, hired)
            if agent is None:
                raise HTTPException(status_code=404, detail="Agent not found in scope.")
            if not hired:
                await _retire_agent_operations(session, business_id, agent_id, OPERATIONS)
            user = await _users.get(session, identity.user_id)
            actor = user.email if user is not None else identity.user_id
            verb = "activated" if hired else "disabled"
            await _activity.append(
                session,
                business_id,
                {
                    "agent_name": actor,
                    "kind": "system",
                    "text": f"Agent {agent_id} {verb} by {actor}.",
                },
            )
            return _agent_response(agent, settings.contract_version)


@router.post(
    "/businesses/{business_id}/agents/{agent_id}/activate",
    response_model=AgentResponse,
    dependencies=_GUARD,
)
async def activate_agent(
    business_id: str,
    agent_id: str,
    request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008 - FastAPI idiom
):
    return await _set_active(business_id, agent_id, True, identity, request)


@router.post(
    "/businesses/{business_id}/agents/{agent_id}/disable",
    response_model=AgentResponse,
    dependencies=_GUARD,
)
async def disable_agent(
    business_id: str,
    agent_id: str,
    request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008 - FastAPI idiom
):
    return await _set_active(business_id, agent_id, False, identity, request)


def _capability_view(agent, settings, owner):
    def view(spec):
        return AgentCapabilityResponse(
            id=spec.id,
            title=spec.title,
            description=spec.description,
            risk=spec.risk.value,
            approvalRequired=spec.approval.value == "required",
        )

    specs = (
        resolve_grants(agent.tools, agent.permissions)
        if settings.execution_capabilities_enabled
        else []
    )
    return AgentCapabilitiesResponse(
        agentId=agent.id,
        enabled=bool(specs),
        maxLlmCalls=settings.execution_max_llm_calls if specs else 1,
        capabilities=[view(spec) for spec in specs],
        workspaceOptions=[view(spec) for spec in CAPABILITIES if spec.id in OPERATIONS]
        if owner and settings.execution_capabilities_enabled
        else [],
        contract=settings.contract_version,
    )


@router.get(_CAPABILITIES_PATH, response_model=AgentCapabilitiesResponse, dependencies=_GUARD)
async def get_agent_capabilities(
    business_id: str,
    agent_id: str,
    request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008 - FastAPI idiom
):
    """Read-only introspection of the capabilities resolved for one agent.

    The profile columns stay the single source of truth: this endpoint only
    reports what execution would grant, never grants anything itself. An
    unknown agent is a uniform 404 (same rule as lifecycle); a disabled agent
    still reports its stored profile so an owner can inspect it before
    re-activating.
    """
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        agent = await _agents.get(session, business_id, agent_id)
        if agent is None:
            raise HTTPException(status_code=404, detail="Agent not found in scope.")
        return _capability_view(agent, settings, business_id in identity.owner_business_ids)


@router.patch(_CAPABILITIES_PATH, response_model=AgentCapabilitiesResponse, dependencies=_GUARD)
async def update_workspace_grants(
    business_id: str,
    agent_id: str,
    body: WorkspaceGrantUpdate,
    request: Request,
    identity: Identity = Depends(require_business_owner),  # noqa: B008 - FastAPI idiom
) -> AgentCapabilitiesResponse:
    settings = _settings(request)
    grants = set(body.workspace)
    if not grants <= OPERATIONS:
        raise HTTPException(422, "Only Local Runtime workspace capabilities can be changed here.")
    if not settings.execution_capabilities_enabled:
        raise HTTPException(409, "Execution capabilities are disabled.")
    normalized = {normalize_grant(value) for value in OPERATIONS}
    async with _factory(request)() as session, session.begin():
        agent = await session.scalar(
            select(Agent)
            .where(Agent.business_id == business_id, Agent.id == agent_id)
            .with_for_update(key_share=True)
        )
        if agent is None:
            raise HTTPException(404, "Agent not found in scope.")
        tools = [
            value
            for value in agent.tools
            if not isinstance(value, str) or normalize_grant(value) not in normalized
        ]
        permissions = dict(agent.permissions)
        denied = permissions.get("denied", [])
        denied = denied if isinstance(denied, list) else [denied]
        denied = [
            value
            for value in denied
            if not isinstance(value, str) or normalize_grant(value) not in normalized
        ]
        permissions["denied"] = [*denied, *sorted(OPERATIONS - grants)]
        tools.extend(sorted(grants))
        if tools != agent.tools or permissions != agent.permissions:
            previous = {spec.id for spec in resolve_grants(agent.tools, agent.permissions)}
            removed = (previous & OPERATIONS) - grants
            if removed:
                await _retire_agent_operations(session, business_id, agent_id, removed)
            agent.tools = tools
            agent.permissions = permissions
            await _activity.append(
                session,
                business_id,
                {
                    "agent_name": identity.user_id,
                    "kind": "system",
                    "text": f"Workspace grants updated for agent {agent_id}.",
                },
            )
        return _capability_view(agent, settings, True)
