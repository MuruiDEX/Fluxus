"""Stage 5 API schemas — contract §1 shapes, nothing more.

Field names use the contract's camelCase wire format. Only fields the
contract defines are exposed; internal columns (created_at/updated_at,
notes) and secrets never appear. No schema change vs the frozen contract.
Stage 7.0 adds read shapes for the entities §1 already froze — same rules.
"""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from app.persistence.base import ID_LEN
from app.persistence.repositories.base import charge_text

Charge = Annotated[Decimal, PlainSerializer(charge_text, return_type=str, when_used="json")]


class Contracted(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    contract: str = "v1"


DialogueId = Annotated[str, Field(min_length=1, max_length=ID_LEN)]
DialogueReference = Annotated[str, Field(min_length=1, max_length=240)]


class DialogueContext(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    instructions: str = Field(default="", max_length=600)
    industry: str = Field(default="", max_length=120)
    businessType: str = Field(default="", max_length=80)
    importIntent: str = Field(default="", max_length=240)
    brainIds: list[DialogueId] = Field(default_factory=list, max_length=3)
    taskIds: list[DialogueId] = Field(default_factory=list, max_length=3)
    agentIds: list[DialogueId] = Field(default_factory=list, max_length=5)
    files: list[DialogueReference] = Field(default_factory=list, max_length=5)


class BusinessProposal(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    industry: str = Field(max_length=120)
    context: str = Field(max_length=2000)
    team: list[DialogueReference] = Field(max_length=5)
    workspace: str = Field(max_length=500)


class AgentProposal(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    role: str = Field(min_length=1, max_length=200)
    instructions: str = Field(min_length=1, max_length=900)
    responsibilities: list[DialogueReference] = Field(min_length=1, max_length=5)
    capabilities: list[Literal[
        "workspace.list", "workspace.read", "workspace.search", "workspace.create",
        "workspace.edit", "workspace.diff", "task.result", "knowledge.search"
    ]] = Field(max_length=8)
    budget: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class ConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str
    model: str | None = None
    agent: AgentProposal | None = None
    createdAgentId: str | None = None
    attachmentName: str | None = None


class ConversationResponse(Contracted):
    id: str | None = None
    version: int = 0
    messages: list[ConversationMessage] = Field(default_factory=list)
    context: DialogueContext = Field(default_factory=DialogueContext)
    proposal: BusinessProposal | None = None


ObservationKind = Literal[
    "task_assignment", "model_invocation", "model_outcome", "tool_invocation", "tool_outcome",
    "agent_handoff", "result_retrieved", "approval_requested", "approval_decided",
]


class ObservationEventResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    kind: ObservationKind
    status: str
    occurred_at: datetime = Field(alias="occurredAt")
    task_id: str | None = Field(alias="taskId")
    related_task_id: str | None = Field(alias="relatedTaskId")
    actor_agent_id: str | None = Field(alias="actorAgentId")
    recipient_agent_id: str | None = Field(alias="recipientAgentId")
    generation: int | None
    sequence: int | None
    call_index: int | None = Field(alias="callIndex")
    tool_name: str | None = Field(alias="toolName")
    provider: str | None
    model: str | None
    target_integration: str | None = Field(alias="targetIntegration")
    approval_id: str | None = Field(alias="approvalId")
    approval_status: str | None = Field(alias="approvalStatus")


class ObservationAttempt(BaseModel):
    failure_code: str | None = Field(default=None, alias="failureCode")
    terminal_outcome: Literal["completed", "failed"] | None = Field(
        default=None, alias="terminalOutcome"
    )
    completed_at: datetime | None = Field(default=None, alias="completedAt")
    end_reason: Literal["lease_expired", "reverted"] | None = Field(default=None, alias="endReason")
    generation: int
    admitted_at: datetime | None = Field(default=None, alias="admittedAt")
    reservation_status: str | None = Field(default=None, alias="reservationStatus")
    confirmed_cost: Charge | None = Field(default=None, alias="confirmedCost")
    currency: str | None = None


class ProjectObservabilityResponse(Contracted):
    attempts: list[ObservationAttempt] | None = None
    items: list[ObservationEventResponse]
    next_cursor: str | None = Field(alias="nextCursor")
    execution_coverage: Literal["partial", "no_recorded_events"] = Field(alias="executionCoverage")
    historical_backfill: Literal[False] = Field(default=False, alias="historicalBackfill")
    agent_messages_available: Literal[False] = Field(default=False, alias="agentMessagesAvailable")


class ObservabilityBlockedTask(BaseModel):
    task_id: str = Field(alias="taskId")
    status: Literal["waiting_approval", "waiting_assets"]
    approval_id: str | None = Field(alias="approvalId")


class ObservabilityQuestionState(BaseModel):
    position: int
    status: Literal["awaiting_response", "answered", "unanswered"]


class ProjectHumanInputResponse(Contracted):
    brief_id: str | None = Field(alias="briefId")
    question_count: int | None = Field(alias="questionCount")
    answered_count: int | None = Field(alias="answeredCount")
    awaiting_response_count: int | None = Field(alias="awaitingResponseCount")
    questions: list[ObservabilityQuestionState]
    blocked_tasks: list[ObservabilityBlockedTask] = Field(alias="blockedTasks")
    next_task_cursor: str | None = Field(alias="nextTaskCursor")


class RunCommand(BaseModel):
    expected_version: int = Field(alias="expectedVersion", ge=0, strict=True)


class ResumeRunCommand(RunCommand):
    assume_responsibility: bool = Field(default=False, alias="assumeResponsibility")


class RetryRunCommand(RunCommand):
    task_id: str = Field(alias="taskId", min_length=1, max_length=128)
    expected_task_generation: int = Field(alias="expectedTaskGeneration", ge=0, strict=True)


class ActiveAttemptResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    task_id: str = Field(alias="taskId")
    agent_id: str = Field(alias="agentId")
    generation: int
    status: Literal["working"]


class ProjectRunResponse(Contracted):
    run_id: str | None = Field(default=None, alias="runId")
    state: Literal[
        "idle", "running", "waiting_approval", "paused", "needs_attention", "completed", "cancelled"
    ]
    version: int
    scheduling_mode: Literal["manual", "managed"] = Field(alias="schedulingMode")
    reason_code: str | None = Field(default=None, alias="reasonCode")
    blocker_id: str | None = Field(default=None, alias="blockerId")
    active_task_id: str | None = Field(default=None, alias="activeTaskId")
    active_attempts: list[ActiveAttemptResponse] = Field(
        default_factory=list, alias="activeAttempts"
    )
    active_task_generation: int | None = Field(default=None, alias="activeTaskGeneration")
    recovered_task_generation: int | None = Field(default=None, alias="recoveredTaskGeneration")
    retry_task_id: str | None = Field(default=None, alias="retryTaskId")
    retry_target_task_id: str | None = Field(default=None, alias="retryTargetTaskId")
    retry_target_generation: int | None = Field(default=None, alias="retryTargetGeneration")
    allowed_actions: list[str] = Field(alias="allowedActions")
    updated_at: datetime | None = Field(default=None, alias="updatedAt")


class TaskResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    project_id: str = Field(alias="projectId")
    title: str
    owner_agent_id: str = Field(alias="ownerAgentId")
    status: str
    progress: int
    # Contract §1 always required dependsOn; the read API omitted it until
    # amendment v1.10. Additive optional field — wire stays v1.
    depends_on: list[str] = Field(default_factory=list, alias="dependsOn")
    acceptance: dict | None = None
    cost_accrued: Charge = Field(alias="costAccrued")
    eta_minutes: int = Field(alias="etaMinutes")
    summary: str
    attempts: int | None = None
    approval_gate_id: str | None = Field(default=None, alias="approvalGateId")
    gate_at: int | None = Field(default=None, alias="gateAt")
    cost_rate: Decimal | None = Field(default=None, alias="costRate")


class ExecutionCreate(BaseModel):
    timeout_s: float | None = Field(default=None, gt=0)


class BriefQuestionResponse(BaseModel):
    id: str
    text: str
    options: list[str] | None = None


class BriefResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    goal: str
    status: str
    questions: list[BriefQuestionResponse] = Field(default_factory=list)
    answers: list = Field(default_factory=list)
    summary: dict | None = None
    project_id: str | None = Field(default=None, alias="projectId")
    # Stage 8.5 finalization envelope (report + learnings + costs); NULL until
    # the brief completes. Additive optional field — wire stays v1.
    final_report: dict | None = Field(default=None, alias="finalReport")


class ExecutionError(BaseModel):
    code: str
    message: str


class ExecutionResponse(Contracted):
    outcome: str
    task_id: str = Field(alias="taskId")
    status: str | None = None
    attempts: int | None = None
    llm_attempts: int = Field(default=0, alias="llmAttempts")
    usage: dict = Field(default_factory=dict)
    error: ExecutionError | None = None


class RecoveryResponse(Contracted):
    outcome: str  # recovered | not_stale | not_found
    task_id: str = Field(alias="taskId")
    status: str | None = None


class BusinessResponse(Contracted):
    id: str
    name: str
    tagline: str = ""
    industry: str = ""
    context: str | None = None
    location: str = ""
    owner_name: str = Field(default="", alias="ownerName")
    health_score: int = Field(default=0, alias="healthScore")
    health_breakdown: list = Field(default_factory=list, alias="healthBreakdown")
    metrics: dict = Field(default_factory=dict)
    revenue_series: list = Field(default_factory=list, alias="revenueSeries")
    # Stage 18 S2: business-scoped Team Lead budget policy. Additive fields;
    # wire stays v1.
    ai_budget: Decimal = Field(default=Decimal("0"), alias="aiBudget")
    allow_unpriced_ai: bool = Field(default=False, alias="allowUnpricedAi")


class ProjectResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    title: str
    goal: str = ""
    status: str
    progress: int
    archived: bool = False
    budget: Decimal
    ai_budget: Decimal = Field(alias="aiBudget")
    ai_spent: Charge = Field(alias="aiSpent")
    deadline: str = ""
    team_ids: list = Field(default_factory=list, alias="teamIds")
    milestones: list = Field(default_factory=list)
    # Stage 16 (contract v1.17): opt-in to best-effort AI calls without a
    # priceable tariff. Default false: a budgeted project fails closed.
    allow_unpriced_ai: bool = Field(default=False, alias="allowUnpricedAi")


class AgentResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    name: str
    role: str
    responsibilities: list = Field(default_factory=list)
    tools: list = Field(default_factory=list)
    permissions: dict = Field(default_factory=dict)
    status: str
    current_task: str | None = Field(default=None, alias="currentTask")
    cost_per_month: float = Field(default=0.0, alias="costPerMonth")
    performance: dict = Field(default_factory=dict)
    hired: bool = True
    avatar_hue: int = Field(default=200, alias="avatarHue")


class AgentCapabilityResponse(BaseModel):
    id: str
    title: str
    description: str
    risk: str
    approval_required: bool = Field(alias="approvalRequired")


class AgentCapabilitiesResponse(Contracted):
    agent_id: str = Field(alias="agentId")
    enabled: bool
    max_llm_calls: int = Field(default=1, alias="maxLlmCalls")
    capabilities: list[AgentCapabilityResponse] = Field(default_factory=list)
    workspace_options: list[AgentCapabilityResponse] = Field(
        default_factory=list, alias="workspaceOptions"
    )
    can_edit: bool = Field(default=False, alias="canEdit")
    knowledge_access: bool = Field(default=False, alias="knowledgeAccess")
    prerequisite_access: bool = Field(default=False, alias="prerequisiteAccess")
    ai_budget: Decimal | None = Field(default=None, alias="aiBudget")
    confirmed_ai_cost: Decimal = Field(default=Decimal(0), alias="confirmedAiCost")
    estimated_ai_cost: Decimal = Field(default=Decimal(0), alias="estimatedAiCost")
    unsettled_ai_cost: Decimal = Field(default=Decimal(0), alias="unsettledAiCost")


class IntegrationCapabilityResponse(BaseModel):
    id: str
    title: str
    risk: str


class IntegrationProviderResponse(Contracted):
    id: str
    name: str
    description: str
    docs_url: str = Field(alias="docsUrl")
    read_scopes: list[str] = Field(default_factory=list, alias="readScopes")
    write_scopes: list[str] = Field(default_factory=list, alias="writeScopes")
    capabilities: list[IntegrationCapabilityResponse] = Field(default_factory=list)
    configured: bool
    missing_configuration: list[str] = Field(default_factory=list, alias="missingConfiguration")


class IntegrationProviderListResponse(Contracted):
    providers: list[IntegrationProviderResponse] = Field(default_factory=list)


class IntegrationConnectRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    include_writes: bool = Field(default=False, alias="includeWrites")


class IntegrationConnectResponse(Contracted):
    authorization_url: str = Field(alias="authorizationUrl")
    provider: str
    scopes: list[str] = Field(default_factory=list)
    expires_at: str = Field(alias="expiresAt")


class IntegrationConnectionCapabilityResponse(BaseModel):
    id: str
    title: str
    risk: str
    granted: bool


class IntegrationConnectionResponse(Contracted):
    id: str
    provider: str
    provider_name: str = Field(alias="providerName")
    external_account_id: str = Field(alias="externalAccountId")
    display_name: str = Field(alias="displayName")
    status: str
    health: str
    scopes: list[str] = Field(default_factory=list)
    capabilities: list[IntegrationConnectionCapabilityResponse] = Field(default_factory=list)
    expires_at: str | None = Field(default=None, alias="expiresAt")
    last_refreshed_at: str | None = Field(default=None, alias="lastRefreshedAt")
    last_error: str = Field(default="", alias="lastError")
    can_send: bool = Field(default=False, alias="canWrite")


class IntegrationConnectionListResponse(Contracted):
    connections: list[IntegrationConnectionResponse] = Field(default_factory=list)


class IntegrationDisconnectResponse(Contracted):
    outcome: str
    connection_id: str = Field(alias="connectionId")


class ApprovalResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    project_id: str = Field(alias="projectId")
    title: str
    requested_by: str = Field(default="", alias="requestedBy")
    requested_by_agent_id: str = Field(alias="requestedByAgentId")
    age_label: str = Field(default="", alias="ageLabel")
    status: str
    what: str = ""
    expected_result: str = Field(default="", alias="expectedResult")
    cost: str = ""
    affects: str = ""
    rationale: str = ""
    gates_task_id: str | None = Field(default=None, alias="gatesTaskId")


class ActivityResponse(Contracted):
    id: str
    # Wire carries the server timestamp as RFC 3339 (§4); the "2h ago"
    # display string is derived client-side and never stored.
    at: str = ""
    agent_name: str = Field(default="", alias="agentName")
    text: str = ""
    kind: str
    cost: Decimal | None = None


class BrainResponse(Contracted):
    id: str
    business_id: str = Field(alias="businessId")
    category: str
    title: str
    body: str = ""
    updated_label: str = Field(default="", alias="updatedLabel")
    source_type: str | None = Field(default=None, alias="sourceType")
    source_project_id: str | None = Field(default=None, alias="sourceProjectId")
    source_project_title: str | None = Field(default=None, alias="sourceProjectTitle")
    source_brief_id: str | None = Field(default=None, alias="sourceBriefId")
    created_at: str = Field(default="", alias="createdAt")
    updated_at: str = Field(default="", alias="updatedAt")


class BusinessListResponse(Contracted):
    items: list[BusinessResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class ProjectListResponse(Contracted):
    items: list[ProjectResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class TaskListResponse(Contracted):
    items: list[TaskResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class AgentListResponse(Contracted):
    items: list[AgentResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class ApprovalListResponse(Contracted):
    items: list[ApprovalResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class ActivityListResponse(Contracted):
    items: list[ActivityResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class BrainListResponse(Contracted):
    items: list[BrainResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class UsageItemResponse(BaseModel):
    """One canonical ledger row (contract v1.18). `costAmount` is NULL when the
    cost is unknown — unknown is never reported as zero. `callKind` names the
    operation that produced the call (Stage 16.1)."""

    id: str
    business_id: str = Field(alias="businessId")
    project_id: str | None = Field(default=None, alias="projectId")
    task_id: str | None = Field(default=None, alias="taskId")
    agent_id: str | None = Field(default=None, alias="agentId")
    attempt: int = 0
    provider: str
    model: str
    call_kind: str | None = Field(default=None, alias="callKind")
    provider_request_id: str | None = Field(default=None, alias="providerRequestId")
    prompt_tokens: int = Field(default=0, alias="promptTokens")
    completion_tokens: int = Field(default=0, alias="completionTokens")
    total_tokens: int = Field(default=0, alias="totalTokens")
    cached_tokens: int | None = Field(default=None, alias="cachedTokens")
    reasoning_tokens: int | None = Field(default=None, alias="reasoningTokens")
    generations: list[dict] | None = None
    cost_amount: Charge | None = Field(default=None, alias="costAmount")
    currency: str = "USD"
    cost_source: str = Field(alias="costSource")
    usage_status: str = Field(alias="usageStatus")
    tariff_version: str | None = Field(default=None, alias="tariffVersion")
    occurred_at: str = Field(alias="occurredAt")


class UsageReservationSummary(BaseModel):
    active: Decimal = Decimal("0")
    ambiguous: Decimal = Decimal("0")
    consumed: Decimal = Decimal("0")
    released: Decimal = Decimal("0")
    written_off: Decimal = Field(default=Decimal("0"), alias="writtenOff")
    # Stage 18 S2.2.4.6: manual provider-charge reconciliation (additive).
    reconciled: Decimal = Decimal("0")


class UsageCallKindSummary(BaseModel):
    """Per-call-kind money breakdown (Stage 16.1). Confirmed and estimated stay
    apart; `unknownCount` counts unpriceable rows (never reported as cost)."""

    confirmed_cost: Charge = Field(default=Decimal("0"), alias="confirmedCost")
    estimated_cost: Charge = Field(default=Decimal("0"), alias="estimatedCost")
    unknown_count: int = Field(default=0, alias="unknownCount")


class UsageSummary(BaseModel):
    confirmed_cost: Charge = Field(default=Decimal("0"), alias="confirmedCost")
    estimated_cost: Charge = Field(default=Decimal("0"), alias="estimatedCost")
    unknown_count: int = Field(default=0, alias="unknownCount")
    by_call_kind: dict[str, UsageCallKindSummary] = Field(default_factory=dict, alias="byCallKind")
    reservations: UsageReservationSummary = Field(default_factory=UsageReservationSummary)


class UsageListResponse(Contracted):
    items: list[UsageItemResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0
    summary: UsageSummary = Field(default_factory=UsageSummary)


class AmbiguousReservationResponse(BaseModel):
    """One ambiguous task-execution reservation (Stage 18 S2.2.4.6).

    Taskless Team Lead/project holds are deliberately absent from this surface.
    """

    model_config = ConfigDict(populate_by_name=True)

    id: str
    business_id: str = Field(alias="businessId")
    project_id: str = Field(alias="projectId")
    task_id: str = Field(alias="taskId")
    attempt: int
    attempt_key: str = Field(alias="attemptKey")
    execution_generation: int | None = Field(default=None, alias="executionGeneration")
    run_seq: int = Field(alias="runSeq")
    amount: Decimal
    currency: str
    status: str
    reason: str = ""
    mode: str
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(alias="updatedAt")


class AmbiguousReservationDetailResponse(AmbiguousReservationResponse):
    """Detail plus the ledger evidence already recorded for the exact attempt."""

    usage: list[UsageItemResponse] = Field(default_factory=list)
    contract: str = "v1"


class AmbiguousReservationListResponse(Contracted):
    items: list[AmbiguousReservationResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class ConfirmChargeRequest(BaseModel):
    """Owner-only manual confirmation of an ACTUAL provider charge.

    `executionGeneration` is required but may be explicitly `null` for a legacy
    NULL-generation hold. Token counts default to zero when unknown; they are
    never inferred. `attestation` must be `true`: it records the operator's
    explicit confirmation and is persisted in the audit row.
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    task_id: str = Field(alias="taskId", min_length=1, max_length=128)
    attempt_key: str = Field(alias="attemptKey", min_length=1, max_length=200)
    execution_generation: int | None = Field(alias="executionGeneration", ge=0)
    provider: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=200)
    amount: Decimal = Field(gt=0)
    currency: str | None = Field(default=None, min_length=1, max_length=8)
    provider_request_id: str | None = Field(default=None, alias="providerRequestId", max_length=200)
    prompt_tokens: int = Field(default=0, alias="promptTokens", ge=0)
    completion_tokens: int = Field(default=0, alias="completionTokens", ge=0)
    total_tokens: int = Field(default=0, alias="totalTokens", ge=0)
    cached_tokens: int | None = Field(default=None, alias="cachedTokens", ge=0)
    reasoning_tokens: int | None = Field(default=None, alias="reasoningTokens", ge=0)
    evidence: str | None = Field(default=None, max_length=2000)
    attestation: Literal[True]


class ConfirmChargeResponse(Contracted):
    outcome: str  # reconciled
    reservation_id: str = Field(alias="reservationId")
    status: str
    usage_record_id: str = Field(alias="usageRecordId")
    reconciliation_id: str = Field(alias="reconciliationId")
    task_id: str = Field(alias="taskId")
    project_id: str = Field(alias="projectId")
    attempt_key: str = Field(alias="attemptKey")
    execution_generation: int | None = Field(default=None, alias="executionGeneration")
    amount: Decimal
    currency: str
    cost_source: str = Field(alias="costSource")
    provider: str
    model: str
    provider_request_id: str | None = Field(default=None, alias="providerRequestId")
    actor_email: str = Field(alias="actorEmail")
    reconciled_at: str = Field(alias="reconciledAt")
    task_cost: Charge = Field(alias="taskCost")
    project_spend: Charge = Field(alias="projectSpend")


class ConfirmNoChargeRequest(BaseModel):
    """Owner-only attestation that one ambiguous attempt was not charged.

    `executionGeneration` is required but may be explicitly `null` for a legacy
    NULL-generation hold. `evidence` is required and must be non-empty after
    trimming (the service revalidates both); `attestation` must be `true`.
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    task_id: str = Field(alias="taskId", min_length=1, max_length=128)
    attempt_key: str = Field(alias="attemptKey", min_length=1, max_length=200)
    execution_generation: int | None = Field(alias="executionGeneration", ge=0)
    evidence: str = Field(min_length=1, max_length=2000)
    currency: str | None = Field(default=None, min_length=1, max_length=8)
    attestation: Literal[True]


class ConfirmNoChargeResponse(Contracted):
    outcome: str  # no_charge
    reservation_id: str = Field(alias="reservationId")
    status: str  # released
    usage_record_id: str | None = Field(default=None, alias="usageRecordId")
    reconciliation_id: str = Field(alias="reconciliationId")
    task_id: str = Field(alias="taskId")
    project_id: str = Field(alias="projectId")
    attempt_key: str = Field(alias="attemptKey")
    execution_generation: int | None = Field(default=None, alias="executionGeneration")
    amount: Decimal
    currency: str
    cost_source: str = Field(alias="costSource")
    evidence: str
    actor_email: str = Field(alias="actorEmail")
    resolved_at: str = Field(alias="resolvedAt")
    task_cost: Charge = Field(alias="taskCost")
    project_spend: Charge = Field(alias="projectSpend")


class DecisionResponse(Contracted):
    # approved|rejected: this call decided. already_*: idempotent repeat (200).
    # conflict: 409 body only — terminal for the other decision, with the
    # current status echoed; terminal states never reopen.
    outcome: str
    approval_id: str = Field(alias="approvalId")
    status: str | None = None


class BrainCreate(BaseModel):
    """Stage 7.1: manual knowledge entry. Id is always server-generated."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    category: str
    title: str = Field(min_length=1, max_length=300)
    body: str = ""


class BrainPatch(BaseModel):
    """Edit an authorized Brain entry's content; provenance fields are server-owned."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    category: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=300)
    body: str | None = None


class BrainDeleteResponse(Contracted):
    id: str
    deleted: bool = True


class AccountNameInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    displayName: str = Field(min_length=1, max_length=200)


class AccountProfileResponse(Contracted):
    id: str
    email: str
    displayName: str


class SessionRevocationResponse(Contracted):
    revoked: int


class BusinessCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    industry: str = Field(default="", max_length=120)
    context: str = Field(default="", max_length=2000)


class AgentProfileWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=200)
    role: str = Field(min_length=1, max_length=200)
    instructions: str = Field(default="", max_length=2000)


class BusinessPatch(BaseModel):
    """Stage 18 S2: business-scoped AI budget policy.

    Only the fields the business-scoped Team Lead meter consults are writable;
    all other business columns stay server-owned.
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    ai_budget: Decimal | None = Field(default=None, alias="aiBudget")
    allow_unpriced_ai: bool | None = Field(default=None, alias="allowUnpricedAi")
    name: str | None = Field(default=None, min_length=1, max_length=200)
    industry: str | None = Field(default=None, max_length=120)
    context: str | None = Field(default=None, max_length=2000)


class ProjectPatch(BaseModel):
    """Stage 7.1: project metadata patch. Executor/derived fields are NOT
    accepted here — extra keys (status transitions excluded) are 422, so
    ai_spent/progress can never be smuggled through this path."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=300)
    goal: str | None = Field(default=None, max_length=2000)
    status: str | None = None
    archived: bool | None = None
    budget: Decimal | None = None
    ai_budget: Decimal | None = Field(default=None, alias="aiBudget")
    deadline: str | None = Field(default=None, max_length=64)
    team_ids: list[str] | None = Field(default=None, alias="teamIds")
    milestones: list | None = None
    allow_unpriced_ai: bool | None = Field(default=None, alias="allowUnpricedAi")


class TaskPatch(BaseModel):
    """Stage 7.1: task metadata patch. Execution-owned fields (status,
    progress, cost_accrued, attempts, approval_gate_id, cost_rate,
    project_id) are NOT accepted — extra keys are 422, so the executor's
    claim semantics and the ai_spent recompute path cannot be bypassed."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=300)
    summary: str | None = None
    eta_minutes: int | None = Field(default=None, alias="etaMinutes", ge=0)
    owner_agent_id: str | None = Field(default=None, alias="ownerAgentId")
    gate_at: int | None = Field(default=None, alias="gateAt", ge=0, le=100)


class PlanResponse(Contracted):
    # Stage 8.3: the materialized work plan — saved project graph + gate
    # approvals for a planned brief. Additive shape; wire stays v1.
    brief_id: str = Field(alias="briefId")
    project: ProjectResponse
    tasks: list[TaskResponse] = Field(default_factory=list)
    approvals: list[ApprovalResponse] = Field(default_factory=list)


class FinalizeLearning(BaseModel):
    id: str
    category: str
    title: str
    body: str


class IntegrationActionReconciliationResponse(Contracted):
    approval_id: str = Field(alias="approvalId")
    action_id: str = Field(alias="actionId")
    status: str


class FinalizeResponse(Contracted):
    # Stage 8.5: the persisted finalization result — validated report from
    # saved rows, stored Brain learnings, and server-rendered ledger costs.
    # Additive shape; wire stays v1.
    brief_id: str = Field(alias="briefId")
    project_id: str = Field(alias="projectId")
    status: str
    report: dict = Field(default_factory=dict)
    learnings: list[FinalizeLearning] = Field(default_factory=list)
    costs: dict = Field(default_factory=dict)


class ProjectWorkflowResponse(Contracted):
    brief_id: str | None = Field(default=None, alias="briefId")
    phase: Literal[
        "ready", "running", "waiting_approval", "blocked", "awaiting_finalization", "finalized"
    ] = "ready"
    message: str | None = None
    finalization: FinalizeResponse | None = None
    previous_reports: list[FinalizeResponse] = Field(default_factory=list, alias="previousReports")
    can_archive: bool = Field(default=False, alias="canArchive")


class MarketplaceResponse(Contracted):
    # Stage 8.1: one catalog row. The wire id is `slug` (contract §1, §3 —
    # kebab-case, immutable); `hired` is computed per requesting business.
    id: str = Field(alias="slug")
    name: str
    role: str = ""
    blurb: str = ""
    price: str = ""
    price_note: str = Field(default="", alias="priceNote")
    rating: float = 0.0
    installs: str = ""
    badge: str | None = None
    capabilities: list = Field(default_factory=list)
    permissions: dict = Field(default_factory=dict)
    category: str
    hired: bool = False
    # Stage 15: computed per business for pack listings; employees stay false.
    installed: bool = False
    installed_version: str | None = Field(default=None, alias="installedVersion")


class MarketplaceListResponse(Contracted):
    items: list[MarketplaceResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class PackAgentResponse(BaseModel):
    slug: str
    name: str
    role: str
    capabilities: list = Field(default_factory=list)
    agent_id: str | None = Field(default=None, alias="agentId")
    action: str = "create"  # create | reuse | blocked


class PackWorkflowTaskResponse(BaseModel):
    key: str
    title: str
    owner_agent_slug: str = Field(alias="ownerAgentSlug")
    depends_on: list[str] = Field(default_factory=list, alias="dependsOn")


class PackWorkflowResponse(BaseModel):
    ref: str
    title: str
    goal: str
    project_id: str | None = Field(default=None, alias="projectId")
    tasks: list[PackWorkflowTaskResponse] = Field(default_factory=list)


class PackResponse(Contracted):
    slug: str
    version: str
    name: str
    description: str
    blurb: str = ""
    price: str = ""
    price_note: str = Field(default="", alias="priceNote")
    rating: float = 0.0
    installs: str = ""
    installed: bool = False
    installed_version: str | None = Field(default=None, alias="installedVersion")
    installed_at: str | None = Field(default=None, alias="installedAt")
    agents: list[PackAgentResponse] = Field(default_factory=list)
    workflow: PackWorkflowResponse | None = None


class PackListResponse(Contracted):
    items: list[PackResponse] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class PackBlockerResponse(BaseModel):
    code: str
    message: str


class PackPreviewResponse(Contracted):
    pack: PackResponse
    can_install: bool = Field(alias="canInstall")
    blockers: list[PackBlockerResponse] = Field(default_factory=list)


class PackInstallResponse(Contracted):
    outcome: str  # installed | already_installed
    pack: PackResponse
    installation_id: str = Field(alias="installationId")
    installed_at: str = Field(alias="installedAt")
    agents: list[PackAgentResponse] = Field(default_factory=list)
    project: ProjectResponse | None = None
    tasks: list[TaskResponse] = Field(default_factory=list)
