"""Team-Lead intake endpoints (Stages 8.1–8.5): goal → questions → brief → plan.

POST .../briefs runs one bounded Team-Lead generation (at most two LLM
calls) OUTSIDE any database transaction, then persists the validated Brief
and questions atomically. A failed generation stores nothing — there is no
draft row with partial questions. POST .../briefs/{id}/answers validates
the owner's answers against the stored questions, runs one bounded summary
generation outside any transaction, then finalizes answers + summary + the
brief_ready transition atomically. POST .../briefs/{id}/plan runs one
bounded plan generation outside any transaction, then materializes the
project graph (project + tasks + dependency edges + gate approvals) and the
brief_ready → planned transition in ONE transaction. POST
.../briefs/{id}/finalize runs one bounded report generation outside any
transaction, then persists the validated report + Brain learnings + the
planned → completed transition + audit event in ONE transaction. GET
re-reads saved rows so clients resume after reload. Created tasks are never
started here.
"""


from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError

from app.api.v1.conversation_context import scoped_inputs
from app.api.v1.executions import _factory, _settings, _task_responses
from app.api.v1.reads import _approval_response, _project_response
from app.api.v1.schemas import (
    BriefResponse,
    DialogueContext,
    FinalizeResponse,
    PlanResponse,
    ProjectWorkflowResponse,
)
from app.capabilities.registry import resolve_grants
from app.capabilities.runtime import report_artifacts
from app.core.auth import check_client_contract
from app.core.identity import Identity, require_business
from app.execution.prompts import owner_requirements
from app.integrations.repositories import IntegrationActionRepository
from app.llm.base import create_provider
from app.llm.connections import load_business_provider
from app.llm.types import (
    LlmConfigurationError,
    LlmError,
    ProviderAuthError,
    ProviderTimeoutError,
    RateLimitedError,
    TransientProviderError,
)
from app.persistence.base import ID_LEN
from app.persistence.enums import IntegrationActionStatus, UsageCallKind
from app.persistence.exceptions import AgentDisabledError, DanglingReferenceError, new_id
from app.persistence.models.project_run import RunState
from app.persistence.repositories.base import charge_text
from app.persistence.repositories.concrete import (
    ActivityRepository,
    AgentRepository,
    ApprovalRepository,
    BriefRepository,
    BusinessRepository,
    FinalizationRepository,
    FinalizeNotEligible,
    PlanningRepository,
    ProjectRepository,
    TaskRepository,
)
from app.persistence.repositories.project_runs import (
    finalization_blocked,
    get_project_run,
    has_working_task,
    lock_project_admission,
    unresolved_task_hold,
)
from app.teamlead.conversation import project_scope, recent_dialogue, thread_query
from app.teamlead.finalize import generate_finalization
from app.teamlead.planning import generate_plan
from app.teamlead.questions import BriefGenerationError, generate_questions
from app.teamlead.summary import generate_summary, validate_answers
from app.usage.metering import MeteringRefused, TeamLeadMeter

router = APIRouter()
_briefs = BriefRepository()

_FINALIZED_CONFLICT = {
    "code": "conflict",
    "message": "Brief already finalized with different answers.",
}
_businesses = BusinessRepository()
_agents = AgentRepository()
_projects = ProjectRepository()
_tasks = TaskRepository()
_approvals = ApprovalRepository()
_integration_actions = IntegrationActionRepository()
_planning = PlanningRepository()
_finalizing = FinalizationRepository()

_GUARD = [Depends(check_client_contract), Depends(require_business)]

_PROVIDER_SETUP_MESSAGES = {
    "connection_missing": "Add a connection or enable an existing one in Models & Providers "
    "for this business, then assign it as the business default.",
    "default_missing": "This business has no default AI provider. In Models & Providers, "
    "choose Business default and Team Lead, select an enabled connection, and save model routing.",
    "connection_unavailable": "The selected provider connection is unavailable for this business. "
    "Choose an enabled connection in Models & Providers.",
    "model_unpriced": "The selected model has no configured usage tariff. Choose a priced model "
    "in Models & Providers or ask your administrator to configure a tariff.",
    "credentials_unavailable": "Stored provider credentials are unavailable. Replace them "
    "and test the connection in Models & Providers.",
}


class BriefCreate(BaseModel):
    goal: str = Field(min_length=1, max_length=2000)
    project_id: str | None = Field(default=None, alias="projectId", max_length=ID_LEN)
    conversation_version: int | None = Field(default=None, alias="conversationVersion", ge=1)
    connection_id: str | None = Field(
        default=None, alias="connectionId", min_length=1, max_length=ID_LEN
    )
    model: str | None = Field(default=None, min_length=1, max_length=200)


async def _continuation_target(session, business_id: str, project_id: str):
    project = await _projects.get(session, business_id, project_id)
    if project is None:
        raise HTTPException(404, "Project not found in scope.")
    if project.archived:
        raise HTTPException(409, "Restore the archived project before continuing.")
    brief = await _briefs.get_for_project(session, business_id, project_id)
    run = await get_project_run(session, business_id, project_id)
    if brief is None or brief.status != "completed" or (
        run is not None and (run.state != RunState.COMPLETED or run.active_attempts())
    ):
        raise HTTPException(409, detail={
            "code": "continuation_not_ready",
            "message": "Finish and finalize the current run before planning more work.",
        })
    tasks = await _tasks.list_for_project(session, business_id, project_id, limit=None)
    approvals = await _approvals.list_for_project(session, business_id, project_id, limit=None)
    actions = await _integration_actions.report_facts(session, business_id, project_id)
    if (
        not tasks or any(task.status != "completed" for task in tasks)
        or any(approval.status != "approved" for approval in approvals)
        or any(action["status"] != "succeeded" for action in actions)
        or await unresolved_task_hold(session, business_id, project_id) is not None
    ):
        raise HTTPException(
            409, "Continuation requires settled tasks and approvals from the previous work."
        )
    return project, brief, run, tasks


async def _require_draft_owner(session, brief, identity: Identity) -> None:
    if not brief.conversation_id or brief.status in ("planned", "running", "completed"):
        return
    thread = await session.scalar(
        thread_query(brief.business_id, identity.user_id, project_scope(brief.project_id))
    )
    if thread is None or thread.id != brief.conversation_id:
        raise HTTPException(404, "Brief not found in scope.")


class BriefAnswerItem(BaseModel):
    question_id: str
    text: str = Field(min_length=1, max_length=2000)


class BriefAnswers(BaseModel):
    answers: list[BriefAnswerItem] = Field(min_length=1)


def _brief_response(brief, contract: str) -> BriefResponse:
    return BriefResponse(
        id=brief.id,
        businessId=brief.business_id,
        goal=brief.goal,
        status=brief.status,
        questions=brief.questions,
        answers=brief.answers,
        summary=brief.summary,
        projectId=brief.project_id,
        finalReport=brief.final_report,
        contract=contract,
    )


def _brief_provider_route(brief, identity: Identity, business_id: str):
    route = (brief.conversation_context or {}).get("provider_route")
    if route and business_id not in identity.owner_business_ids:
        raise HTTPException(403, "Business owner required to override the default model.")
    return route


async def _team_lead_provider(factory, settings, business_id, route=None):
    if route and not settings.managed_providers_enabled:
        raise HTTPException(409, "Managed model selection is unavailable.")
    if not settings.managed_providers_enabled:
        return create_provider(settings)
    async with factory() as session:
        if route:
            return await load_business_provider(
                session, settings, business_id,
                connection_id=route["connection_id"], model_override=route.get("model"),
            )
        return await load_business_provider(session, settings, business_id)


def _provider_error_to_http(exc: LlmError) -> HTTPException:
    # Never leak provider internals or secrets: fixed safe messages only.
    if isinstance(exc, LlmConfigurationError):
        return HTTPException(status_code=503, detail={
            "code": "provider_not_configured",
            "message": _PROVIDER_SETUP_MESSAGES.get(
                exc.details.get("reason"),
                "AI provider configuration is invalid. Check Models & Providers.",
            ),
        })
    if isinstance(exc, ProviderAuthError):
        return HTTPException(
            status_code=500,
            detail={
                "code": "provider_auth_error",
                "message": "The AI provider rejected the API key. Replace the credentials "
                "and test the connection in Models & Providers.",
            },
        )
    if isinstance(exc, RateLimitedError):
        return HTTPException(status_code=429, detail="Provider rate limit reached. Try later.")
    if exc.details.get("status") == 404:
        return HTTPException(
            status_code=502, detail="Check the selected model ID and API endpoint."
        )
    if exc.details.get("status") == 402:
        return HTTPException(status_code=502, detail="Check the provider account balance.")
    if isinstance(exc, ProviderTimeoutError):
        return HTTPException(
            status_code=502, detail="The AI provider timed out. Check the connection."
        )
    if isinstance(exc, TransientProviderError):
        return HTTPException(
            status_code=502, detail="Could not reach the AI provider or its service failed. "
            "Check the connection in Models & Providers.",
        )
    return HTTPException(status_code=502, detail="The AI provider did not complete the request.")


def _metering_error_to_http(exc: MeteringRefused) -> HTTPException:
    # Budget guardrails (fail closed before the provider call) — 409 like the
    # executor's refusal envelope, with a machine-readable code.
    return HTTPException(status_code=409, detail={"code": exc.code, "message": exc.message})


@router.post(
    "/businesses/{business_id}/briefs",
    response_model=BriefResponse,
    dependencies=_GUARD,
)
async def create_brief(
    business_id: str, body: BriefCreate, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    settings = _settings(request)
    factory = _factory(request)
    goal = body.goal.strip()
    if not goal:
        raise HTTPException(
            status_code=422,
            detail={"code": "validation_error", "message": "goal must be a non-empty string."},
        )
    route = None
    if body.model and not body.connection_id:
        raise HTTPException(422, "Choose a connection for the model override.")
    if body.connection_id:
        if business_id not in identity.owner_business_ids:
            raise HTTPException(403, "Business owner required to override the default model.")
        if body.conversation_version is None:
            raise HTTPException(422, "An explicit model route requires a saved conversation.")
        route = {"connection_id": body.connection_id, "model": body.model}
    async with factory() as session:
        business = await _businesses.get(session, business_id, business_id)
        conversation_id = None
        conversation_context = None
        questions_context = None
        if body.conversation_version is not None:
            thread = await session.scalar(
                thread_query(business_id, identity.user_id, project_scope(body.project_id))
            )
            if thread is None or thread.version != body.conversation_version:
                raise HTTPException(409, "Conversation changed. Refresh before drafting a brief.")
            conversation_id = thread.id
            conversation_context = {
                "history": recent_dialogue(thread.messages),
                "selection": thread.context,
            }
            if route:
                conversation_context["provider_route"] = route
            questions_context = {
                "history": conversation_context["history"],
                "references": await scoped_inputs(
                    session, business_id, body.project_id,
                    business_id in identity.owner_business_ids,
                    DialogueContext.model_validate(thread.context),
                    capabilities_enabled=settings.execution_capabilities_enabled,
                ),
            }
        previous_brief_id = None
        if body.project_id is not None:
            _, previous, _, _ = await _continuation_target(session, business_id, body.project_id)
            previous_brief_id = previous.id
    if business is None:
        # Membership implies existence; never assume it.
        raise HTTPException(status_code=404, detail="Business not found in scope.")
    try:
        provider = await _team_lead_provider(factory, settings, business_id, route)
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    brief_id = new_id()
    meter = TeamLeadMeter(
        factory,
        settings,
        business_id=business_id,
        brief_id=brief_id,
        project_id=body.project_id,
        call_kind=UsageCallKind.BRIEF_QUESTIONS.value,
    )
    try:
        questions = await generate_questions(
            provider, settings, business.name, business.industry, goal,
            business_context=business.planning_context, dialogue=questions_context, meter=meter,
        )
    except MeteringRefused as exc:
        raise _metering_error_to_http(exc) from exc
    except BriefGenerationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_error",
                "message": "Model output failed validation.",
                "details": exc.violations,
            },
        ) from exc
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    async with factory() as session:
        async with session.begin():
            brief = await _briefs.create(
                session,
                business_id,
                {
                    "id": brief_id,
                    "goal": goal,
                    "questions": questions,
                    "answers": [],
                    "summary": None,
                    "project_id": body.project_id,
                    "previous_brief_id": previous_brief_id,
                    "conversation_id": conversation_id,
                    "conversation_context": conversation_context,
                    "status": "questions_ready",
                },
            )
    return _brief_response(brief, settings.contract_version)


@router.get(
    "/businesses/{business_id}/briefs/{brief_id}",
    response_model=BriefResponse,
    dependencies=_GUARD,
)
async def read_brief(
    business_id: str, brief_id: str, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        brief = await _briefs.get(session, business_id, brief_id)
        if brief is None:
            # Uniform 404: never distinguish "missing" from "foreign scope".
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        await _require_draft_owner(session, brief, identity)
        return _brief_response(brief, settings.contract_version)


@router.post(
    "/businesses/{business_id}/briefs/{brief_id}/answers",
    response_model=BriefResponse,
    dependencies=_GUARD,
)
async def submit_answers(
    business_id: str, brief_id: str, body: BriefAnswers, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        brief = await _briefs.get(session, business_id, brief_id)
        if brief is None:
            # Uniform 404: never distinguish "missing" from "foreign scope".
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        await _require_draft_owner(session, brief, identity)
        stored_questions = list(brief.questions)
        stored_status = brief.status
        stored_answers = list(brief.answers)
        route = _brief_provider_route(brief, identity, business_id)
        goal = brief.goal
        project_id = brief.project_id
        if brief.previous_brief_id and stored_status == "questions_ready":
            _, previous, _, _ = await _continuation_target(session, business_id, project_id)
            if previous.id != brief.previous_brief_id:
                raise HTTPException(409, "A newer project cycle already exists.")
    normalized, violations = validate_answers(
        stored_questions, [a.model_dump() for a in body.answers]
    )
    if violations:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_error",
                "message": "Answers failed validation.",
                "details": violations,
            },
        )
    if stored_status == "brief_ready":
        # Idempotent repeat returns the saved result; a different payload is
        # a conflict, never a silent overwrite.
        if stored_answers == normalized:
            async with factory() as session:
                saved = await _briefs.get(session, business_id, brief_id)
                if saved is None:  # pragma: no cover - row existed moments ago
                    raise HTTPException(status_code=404, detail="Brief not found in scope.")
                return _brief_response(saved, settings.contract_version)
        raise HTTPException(
            status_code=409,
            detail=_FINALIZED_CONFLICT,
        )
    if stored_status != "questions_ready":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "conflict",
                "message": f"Brief is {stored_status}, not answerable.",
            },
        )
    try:
        provider = await _team_lead_provider(factory, settings, business_id, route)
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    meter = TeamLeadMeter(
        factory,
        settings,
        business_id=business_id,
        brief_id=brief_id,
        project_id=project_id,
        call_kind=UsageCallKind.BRIEF_SUMMARY.value,
    )
    try:
        summary = await generate_summary(
            provider, settings, goal, stored_questions, normalized, meter=meter
        )
    except MeteringRefused as exc:
        raise _metering_error_to_http(exc) from exc
    except BriefGenerationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_error",
                "message": "Model output failed validation.",
                "details": exc.violations,
            },
        ) from exc
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    async with factory() as session:
        async with session.begin():
            won = await _briefs.save_answers(
                session, business_id, brief_id, answers=normalized, summary=summary
            )
            if won:
                row = await _briefs.get(session, business_id, brief_id)
                if row is None:  # pragma: no cover - CAS win implies present
                    raise HTTPException(status_code=500, detail="Brief state unclear.")
                return _brief_response(row, settings.contract_version)
    # CAS lost: a concurrent finalize won — re-read under scope, never assume.
    async with factory() as session:
        current = await _briefs.get(session, business_id, brief_id)
        if current is None:
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        if current.status == "brief_ready" and list(current.answers) == normalized:
            return _brief_response(current, settings.contract_version)
        if current.status == "brief_ready":
            raise HTTPException(status_code=409, detail=_FINALIZED_CONFLICT)
        raise HTTPException(
            status_code=409,
            detail={
                "code": "conflict",
                "message": f"Brief is {current.status}, not answerable.",
            },
        )


async def _plan_response(
    session, business_id: str, brief_id: str, project, tasks, approvals, contract: str
) -> PlanResponse:
    return PlanResponse(
        briefId=brief_id,
        project=_project_response(project, contract),
        tasks=await _task_responses(session, business_id, tasks, contract),
        approvals=[_approval_response(a, contract) for a in approvals],
        contract=contract,
    )


async def _saved_plan(session, business_id: str, brief, contract: str) -> PlanResponse:
    """Re-read the materialized graph for a planned brief (no LLM)."""
    project = await _projects.get(session, business_id, brief.project_id or "")
    if project is None:  # planned implies a project — anything else is corruption
        raise HTTPException(status_code=500, detail="Brief state unclear.")
    tasks = await _tasks.list_for_project(session, business_id, project.id, limit=None)
    approvals = await _approvals.list_for_project(session, business_id, project.id, limit=None)
    if brief.cycle_task_ids is not None:
        task_ids = set(brief.cycle_task_ids)
        tasks = [task for task in tasks if task.id in task_ids]
        approvals = [approval for approval in approvals if approval.gates_task_id in task_ids]
    return await _plan_response(session, business_id, brief.id, project, tasks, approvals, contract)


class _PlanRaceLost(Exception):
    """Internal signal: CAS lost, roll back the graph and re-read the brief."""


@router.post(
    "/businesses/{business_id}/briefs/{brief_id}/plan",
    response_model=PlanResponse,
    dependencies=_GUARD,
)
async def create_plan(
    business_id: str, brief_id: str, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        brief = await _briefs.get(session, business_id, brief_id)
        if brief is None:
            # Uniform 404: never distinguish "missing" from "foreign scope".
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        if brief.status in ("planned", "completed"):
            # Idempotent repeat: the saved graph, no LLM call.
            return await _saved_plan(session, business_id, brief, settings.contract_version)
        if brief.status != "brief_ready":
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "conflict",
                    "message": f"Brief is {brief.status}, not plannable.",
                },
            )
        goal = brief.goal
        project_id = brief.project_id
        previous_brief_id = brief.previous_brief_id
        if previous_brief_id:
            _, previous, _, _ = await _continuation_target(session, business_id, project_id)
            if previous.id != previous_brief_id:
                raise HTTPException(409, "A newer project cycle already exists.")
        if not isinstance(brief.summary, dict):
            # brief_ready implies a summary — anything else is corruption.
            raise HTTPException(status_code=500, detail="Brief state unclear.")
        # A generated brief can disagree with the choices saved alongside it.
        decisions = owner_requirements(brief)
        del decisions["objective"]  # Supplied separately to generate_plan.
        summary = {"owner_decisions": decisions}
        conversation_id = brief.conversation_id
        selection = {}
        route = None
        if conversation_id:
            await _require_draft_owner(session, brief, identity)
            snapshot = brief.conversation_context or {}
            route = _brief_provider_route(brief, identity, business_id)
            selection = snapshot.get("selection", {})
            snapshot = {
                "references": await scoped_inputs(
                    session, business_id, project_id, business_id in identity.owner_business_ids,
                    DialogueContext.model_validate(selection),
                    capabilities_enabled=settings.execution_capabilities_enabled,
                ),
            }
            summary["reviewed_dialogue_data"] = snapshot
        business = await _businesses.get(session, business_id, business_id)
        if business and business.planning_context:
            context = summary.get("context")
            summary["context"] = [
                *(context if isinstance(context, list) else []),
                f"Owner-provided business background: {business.planning_context[:2000]}",
            ]
        roster = [
            {
                "id": a.id, "name": a.name, "role": a.role,
                "reads_task_results": settings.execution_capabilities_enabled and any(
                    spec.id == "task.result" for spec in resolve_grants(a.tools, a.permissions)
                ),
            }
            for a in await _agents.list_assignable(session, business_id)
        ]
        selected_ids = set(selection.get("agentIds", []))
        if selected_ids:
            roster = [agent for agent in roster if agent["id"] in selected_ids]
            if {agent["id"] for agent in roster} != selected_ids:
                raise HTTPException(409, "Some selected agents are no longer available.")
        if not roster:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "no_eligible_agents",
                    "message": "Hire or enable an agent in this business before building a plan.",
                },
            )
    try:
        provider = await _team_lead_provider(factory, settings, business_id, route)
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    meter = TeamLeadMeter(
        factory,
        settings,
        business_id=business_id,
        brief_id=brief_id,
        project_id=project_id,
        call_kind=UsageCallKind.PLAN_GENERATION.value,
    )
    try:
        plan = await generate_plan(provider, settings, goal, summary, roster, meter=meter)
        if selected_ids and any(
            task["owner_agent_id"] not in selected_ids
            or (task.get("gate") and task["gate"]["requested_by_agent_id"] not in selected_ids)
            for task in plan["tasks"]
        ):
            raise BriefGenerationError(["Plan must use only the selected agents."])
        # Keep the owner brief intact for execution even when the model paraphrases it.
        plan["project"]["goal"] = goal
    except MeteringRefused as exc:
        raise _metering_error_to_http(exc) from exc
    except BriefGenerationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_error",
                "message": "Model output failed validation.",
                "details": exc.violations,
            },
        ) from exc
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    try:
        async with factory() as session:
            async with session.begin():
                project = None
                run = None
                cycle = 1
                prior_results = None
                if previous_brief_id:
                    await lock_project_admission(session, business_id, project_id)
                    current = await _briefs.get(session, business_id, brief_id)
                    if current is None or current.status in ("planned", "completed"):
                        raise _PlanRaceLost()
                    project, previous, run, old_tasks = await _continuation_target(
                        session, business_id, project_id
                    )
                    if previous.id != previous_brief_id:
                        raise HTTPException(409, "A newer project cycle already exists.")
                    if await has_working_task(session, business_id, project_id):
                        raise HTTPException(409, "Wait for existing tasks to settle.")
                    if previous.cycle_task_ids is None:
                        previous.cycle_task_ids = [task.id for task in old_tasks]
                    previous_ids = set(previous.cycle_task_ids)
                    source_ids = [
                        task.id for task in sorted(
                            old_tasks, key=lambda task: (task.updated_at, task.id), reverse=True
                        )
                        if task.id in previous_ids
                    ][:2]
                    prior_results = {
                        agent.id: source_ids for agent in await _agents.list_assignable(
                            session, business_id
                        )
                        if settings.execution_capabilities_enabled and any(
                            spec.id == "task.result"
                            for spec in resolve_grants(agent.tools, agent.permissions)
                        )
                    }
                    cycle = (previous.cycle or 1) + 1
                project, made_tasks, made_approvals = await _planning.create_plan_graph(
                    session, business_id, plan, project=project, prior_results=prior_results
                )
                won = await _briefs.mark_planned(
                    session, business_id, brief_id, project_id=project.id, cycle=cycle,
                    cycle_task_ids=[task.id for task in made_tasks] if previous_brief_id else None,
                )
                if not won:
                    # Lost the race: roll everything back, re-read below.
                    raise _PlanRaceLost()
                if conversation_id and project_id is None:
                    thread = await session.scalar(
                        thread_query(business_id, identity.user_id, "intake").with_for_update()
                    )
                    if thread is None or thread.id != conversation_id:
                        raise HTTPException(409, "This conversation already belongs to a project.")
                    thread.scope = project_scope(project.id)
                    thread.version += 1
                if run is not None:
                    run.version += 1
                    run.reason_code = "continuation_ready"
                    run.blocker_id = None
                    run.next_check_at = None
                if previous_brief_id:
                    await ActivityRepository().append(session, business_id, {
                        "project_id": project.id, "agent_name": "Team Lead", "kind": "system",
                        "text": f"Plan for project cycle {cycle} saved. Waiting for Start.",
                    })
                response = await _plan_response(
                    session,
                    business_id,
                    brief_id,
                    project,
                    made_tasks,
                    made_approvals,
                    settings.contract_version,
                )
    except DanglingReferenceError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "dangling_reference", "message": str(exc)},
        ) from exc
    except AgentDisabledError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "agent_disabled", "message": str(exc)},
        ) from exc
    except ValueError as exc:
        # Defense in depth: pure plan validation rejects bad money/counts
        # before the transaction, so this is unreachable in practice.
        raise HTTPException(
            status_code=422,
            detail={"code": "validation_error", "message": str(exc)},
        ) from exc
    except _PlanRaceLost:
        pass
    except HTTPException:
        raise
    except IntegrityError as exc:
        # Unreachable after validation + scoped checks; fail closed.
        raise HTTPException(status_code=500, detail="Plan could not be saved.") from exc
    except Exception as exc:
        # Fail closed with a fixed safe message (never leak internals).
        # CancelledError is BaseException, not Exception: cancellation still
        # propagates untouched and stores nothing.
        raise HTTPException(status_code=500, detail="Plan could not be saved.") from exc
    else:
        return response
    # CAS lost: a concurrent planning won — re-read under scope, never assume.
    async with factory() as session:
        current = await _briefs.get(session, business_id, brief_id)
        if current is None:
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        if current.status in ("planned", "completed"):
            return await _saved_plan(session, business_id, current, settings.contract_version)
        raise HTTPException(
            status_code=409,
            detail={
                "code": "conflict",
                "message": f"Brief is {current.status}, not plannable.",
            },
        )


def _finalize_response(envelope: dict, brief_id: str, contract: str) -> FinalizeResponse:
    return FinalizeResponse(
        briefId=brief_id,
        projectId=envelope["project_id"],
        status="completed",
        report=envelope["report"],
        learnings=envelope["learnings"],
        costs=envelope["costs"],
        contract=contract,
    )


def _stored_finalization(brief, contract: str) -> FinalizeResponse:
    """Serve the persisted finalization result (no LLM, idempotent repeat)."""
    envelope = brief.final_report
    if not isinstance(envelope, dict):
        # completed implies a report — anything else is corruption.
        raise HTTPException(status_code=500, detail="Brief state unclear.")
    return _finalize_response(envelope, brief.id, contract)


@router.get(
    "/businesses/{business_id}/projects/{project_id}/workflow",
    response_model=ProjectWorkflowResponse,
    dependencies=_GUARD,
)
async def read_project_workflow(
    business_id: str, project_id: str, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    contract = _settings(request).contract_version
    factory = _factory(request)
    async with factory() as session:
        if await _projects.get(session, business_id, project_id) is None:
            raise HTTPException(status_code=404, detail="Project not found in scope.")
        brief = await _briefs.get_for_project(session, business_id, project_id)
        if brief is None:
            return ProjectWorkflowResponse(contract=contract)
        previous_reports = [
            _stored_finalization(item, contract)
            for item in await _briefs.completed_for_project(session, business_id, project_id)
            if item.id != brief.id
        ][:20]
        if brief.status == "completed":
            run = await get_project_run(session, business_id, project_id)
            return ProjectWorkflowResponse(
                briefId=brief.id,
                phase="finalized",
                finalization=_stored_finalization(brief, contract),
                previousReports=previous_reports,
                canArchive=business_id in identity.owner_business_ids and (
                    run is None or (run.state == RunState.COMPLETED and not run.active_attempts())
                ),
                contract=contract,
            )
        if brief.status == "running":
            return ProjectWorkflowResponse(
                briefId=brief.id, phase="running", previousReports=previous_reports,
                contract=contract,
            )
        if brief.status != "planned":
            return ProjectWorkflowResponse(
                briefId=brief.id, contract=contract, phase="blocked",
                message=f"Brief is {brief.status} and cannot be finalized.",
                previousReports=previous_reports,
            )
        tasks = await _tasks.list_for_project(session, business_id, project_id, limit=None)
        approvals = await _approvals.list_for_project(session, business_id, project_id, limit=None)
        actions = await _integration_actions.report_facts(session, business_id, project_id)
        edges = await _tasks.dependency_map(session, [task.id for task in tasks])
    phase, message = _workflow_phase(tasks, approvals, actions, edges)
    return ProjectWorkflowResponse(
        briefId=brief.id, phase=phase, message=message, previousReports=previous_reports,
        contract=contract,
    )


def _workflow_phase(tasks, approvals, actions, edges):
    if any(task.status == "working" for task in tasks):
        return "running", "A task is running on the server."
    if _unfinished_task(tasks) is None:
        if any(approval.status == "pending" for approval in approvals):
            return "waiting_approval", "Waiting for approval."
        if _undecided_approval(approvals) is None:
            blocker = _external_action_blocker(actions)
            if blocker:
                return "blocked", blocker
            return "awaiting_finalization", "All tasks reached a terminal state. Ready to finalize."
    approvals_by_id = {approval.id: approval for approval in approvals}
    completed_ids = {task.id for task in tasks if task.status == "completed"}
    for task in tasks:
        if task.status not in ("not_started", "failed") or not task.approval_gate_id:
            continue
        approval = approvals_by_id.get(task.approval_gate_id)
        if approval is not None and approval.status == "pending":
            if completed_ids.issuperset(edges.get(task.id, ())):
                return "waiting_approval", f"Waiting for approval: {approval.title}."
    if any(approval.status == "rejected" for approval in approvals):
        return "blocked", "A rejected approval may block remaining tasks."
    return "ready", None


@router.post(
    "/businesses/{business_id}/briefs/{brief_id}/finalize",
    response_model=FinalizeResponse,
    dependencies=_GUARD,
)
async def finalize_brief(
    business_id: str, brief_id: str, request: Request,
    identity: Identity = Depends(require_business),  # noqa: B008
):
    settings = _settings(request)
    factory = _factory(request)
    async with factory() as session:
        brief = await _briefs.get(session, business_id, brief_id)
        if brief is None:
            # Uniform 404: never distinguish "missing" from "foreign scope".
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        if brief.project_id:
            await lock_project_admission(session, business_id, brief.project_id)
            await session.refresh(brief)
        if brief.status == "completed":
            # Idempotent repeat: the stored report, no LLM call.
            return _stored_finalization(brief, settings.contract_version)
        if brief.status != "planned":
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "conflict",
                    "message": f"Brief is {brief.status}, not finalizable.",
                },
            )
        if not brief.project_id:
            raise HTTPException(status_code=500, detail="Brief state unclear.")
        goal = brief.goal
        project_id = brief.project_id
        route = _brief_provider_route(brief, identity, business_id)
        run_version = await _finalization_run_version(session, business_id, project_id)
        project = await _projects.get(session, business_id, project_id)
        if project is None:
            raise HTTPException(status_code=500, detail="Brief state unclear.")
        tasks = await _tasks.list_for_project(session, business_id, project_id, limit=None)
        approvals = await _approvals.list_for_project(session, business_id, project_id, limit=None)
        task_snapshot = _finalizing.task_snapshot(tasks)
        report_tasks = tasks
        report_approvals = approvals
        external_actions = await _integration_actions.report_facts(session, business_id, project_id)
        report_actions = external_actions
        if brief.cycle_task_ids is not None:
            task_ids = set(brief.cycle_task_ids)
            report_tasks = [task for task in tasks if task.id in task_ids]
            report_approvals = [
                approval for approval in approvals if approval.gates_task_id in task_ids
            ]
            report_actions = [
                action for action in external_actions if action["task_id"] in task_ids
            ]
        artifacts = await report_artifacts(
            session, settings, business_id, project_id, report_tasks
        )
        facts = {
            "goal": goal,
            "owner_decisions": owner_requirements(brief, project.goal),
            "tasks": [
                {
                    "id": t.id, "title": t.title, "status": t.status, "summary": t.summary,
                    "acceptance": t.acceptance,
                    "confirmed_workspace_writes": sum(a["taskId"] == t.id for a in artifacts),
                }
                for t in report_tasks
            ],
            "approvals": [
                {"id": a.id, "title": a.title, "status": a.status} for a in report_approvals
            ],
            "ledger": {
                "budget": str(project.budget),
                "ai_budget": str(project.ai_budget),
                "ai_spent": charge_text(project.ai_spent),
            },
        }
    # Pre-LLM eligibility: refuse early without spending the generation
    # budget. Revalidated inside the transaction — races re-check there.
    _require_finalizable(tasks, approvals)
    if blocker := _external_action_blocker(external_actions):
        raise HTTPException(409, detail={"code": "conflict", "message": blocker})
    if report_actions:
        facts["external_actions"] = report_actions
        try:
            result = _external_action_report(facts)
        except FinalizeNotEligible as exc:
            raise HTTPException(
                status_code=409, detail={"code": "conflict", "message": str(exc)}
            ) from exc
    else:
        result = await _generate_report(
            factory, settings, business_id, brief_id, project_id, facts, route=route,
        )
    if artifacts:
        result["report"]["artifacts"] = artifacts
    try:
        async with factory() as session:
            async with session.begin():
                await lock_project_admission(session, business_id, project_id)
                if await _finalization_run_version(session, business_id, project_id) != run_version:
                    raise FinalizeNotEligible("The project run changed. Refresh and try again.")
                outcome = await _finalizing.finalize(
                    session,
                    business_id,
                    brief_id,
                    result=result,
                    external_actions=external_actions,
                    task_snapshot=task_snapshot,
                )
                if outcome is None:
                    raise _FinalizeRaceLost()
                envelope, _, _ = outcome
                response = _finalize_response(envelope, brief_id, settings.contract_version)
    except FinalizeNotEligible as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "conflict", "message": str(exc)},
        ) from exc
    except _FinalizeRaceLost:
        pass
    except HTTPException:
        raise
    except IntegrityError as exc:
        raise HTTPException(status_code=500, detail="Brief could not be finalized.") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Brief could not be finalized.") from exc
    else:
        return response
    async with factory() as session:
        current = await _briefs.get(session, business_id, brief_id)
        if current is None:
            raise HTTPException(status_code=404, detail="Brief not found in scope.")
        if current.status == "completed":
            return _stored_finalization(current, settings.contract_version)
        raise HTTPException(
            status_code=409,
            detail={
                "code": "conflict",
                "message": f"Brief is {current.status}, not finalizable.",
            },
        )


async def _finalization_run_version(session, business_id: str, project_id: str) -> int | None:
    run = await get_project_run(session, business_id, project_id)
    if finalization_blocked(run):
        raise HTTPException(
            409,
            detail={
                "code": "run_plan_locked",
                "message": "Pause the run and wait for active tasks to settle before finalizing.",
            },
        )
    return run.version if run is not None else None


async def _generate_report(
    factory, settings, business_id, brief_id, project_id, facts, *, route
) -> dict:
    try:
        provider = await _team_lead_provider(factory, settings, business_id, route)
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc
    # Project-scoped: the brief already has a project, so this call is
    # budget-enforced (fail closed on unpriced budgets unless opted in).
    meter = TeamLeadMeter(
        factory,
        settings,
        business_id=business_id,
        brief_id=brief_id,
        call_kind=UsageCallKind.BRIEF_FINALIZE.value,
        project_id=project_id,
    )
    try:
        return await generate_finalization(provider, settings, facts, meter=meter)
    except MeteringRefused as exc:
        raise _metering_error_to_http(exc) from exc
    except BriefGenerationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_error",
                "message": "Model output failed validation.",
                "details": exc.violations,
            },
        ) from exc
    except LlmError as exc:
        raise _provider_error_to_http(exc) from exc


_EXTERNAL_ACTION_OUTCOMES = {
    IntegrationActionStatus.SUCCEEDED: "Provider confirmed the action.",
    IntegrationActionStatus.FAILED: "Action failed. Provider success was not confirmed.",
    IntegrationActionStatus.REJECTED: "Action was rejected before dispatch.",
    IntegrationActionStatus.UNKNOWN: "Provider outcome is uncertain. Delivery is unconfirmed.",
}


def _external_action_blocker(actions) -> str | None:
    for action in actions:
        if action["status"] not in _EXTERNAL_ACTION_OUTCOMES:
            return (
                f"External action {action['id']} is {action['status']}. "
                "Resolve dispatch before finalizing."
            )
    return None


def _external_action_report(facts: dict) -> dict:
    actions = facts["external_actions"]
    blocker = _external_action_blocker(actions)
    if blocker:
        raise FinalizeNotEligible(blocker)
    limitations = [
        f"{action['capability']} ({action['id']}): {_EXTERNAL_ACTION_OUTCOMES[action['status']]}"
        for action in actions
    ]
    # Task/model prose can conflate an approval with provider success. Render
    # the report from persisted states alone when a project has external writes.
    return {
        "report": {
            "goal": facts["goal"],
            "completed_tasks": [
                {"id": task["id"], "title": task["title"], "summary": "Task completed."}
                for task in facts["tasks"]
                if task["status"] == "completed"
            ],
            "failed_tasks": [
                {"id": task["id"], "title": task["title"], "reason": "Task failed."}
                for task in facts["tasks"]
                if task["status"] == "failed"
            ],
            "limitations": limitations,
            "recommendations": [],
            "external_actions": facts["external_actions"],
        },
        "learnings": [],
    }


class _FinalizeRaceLost(Exception):
    """Internal signal: CAS lost, roll back and re-read the brief."""


def _unfinished_task(tasks):
    return next((task for task in tasks if task.status not in ("completed", "failed")), None)


def _undecided_approval(approvals):
    return next(
        (approval for approval in approvals if approval.status not in ("approved", "rejected")),
        None,
    )


def _require_finalizable(tasks, approvals) -> None:
    """Pre-LLM terminal-state check; revalidated in-transaction at commit."""
    task = _unfinished_task(tasks)
    approval = _undecided_approval(approvals)
    if task is not None:
        message = f"Task {task.id} is {task.status}, not terminal."
    elif approval is not None:
        message = f"Approval {approval.id} is {approval.status}, not terminal."
    else:
        return
    raise HTTPException(status_code=409, detail={"code": "conflict", "message": message})
