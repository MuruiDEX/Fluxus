"""Owner-managed hosted AI connections and safe discovery."""

import asyncio
import json
from decimal import Decimal
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import select

from app.api.v1.executions import _factory, _settings
from app.core.auth import check_client_contract
from app.core.identity import Identity, require_business_owner
from app.integrations.crypto import CredentialCipher
from app.integrations.types import IntegrationCredentialsUnavailable
from app.llm.connections import connection_origin, connection_transport, tariff_provider
from app.llm.types import LlmConfigurationError
from app.persistence.exceptions import new_id
from app.persistence.models.agent import Agent
from app.persistence.models.business import Business
from app.persistence.models.provider_connection import ProviderConnection
from app.usage.pricing import resolve_tariff

router = APIRouter(
    prefix="/businesses/{business_id}/providers",
    dependencies=[Depends(check_client_contract), Depends(require_business_owner)],
)
Owner = Annotated[Identity, Depends(require_business_owner)]


class ProviderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: Literal["openrouter", "openai_compat", "deepseek", "custom_openai"]
    name: str = Field(min_length=1, max_length=120)
    apiKey: SecretStr = Field(min_length=1, max_length=1024)
    model: str = Field(min_length=1, max_length=200)
    baseUrl: str | None = Field(default=None, max_length=300)


class ProviderPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    enabled: bool | None = None
    model: str | None = Field(default=None, min_length=1, max_length=200)
    apiKey: SecretStr | None = Field(default=None, min_length=1, max_length=1024)


class TariffView(BaseModel):
    currency: str
    inputPer1k: Decimal
    outputPer1k: Decimal
    cachedInputPer1k: Decimal | None
    version: str


class ProviderView(BaseModel):
    id: str
    kind: str
    name: str
    model: str
    enabled: bool
    endpoint: str
    tariffProvider: str
    tariff: TariffView | None


class ModelMetadata(BaseModel):
    id: str
    contextWindow: int | None = None
    maxOutputTokens: int | None = None
    inputModalities: list[Literal["text", "image"]] | None = None
    outputModalities: list[Literal["text"]] | None = None


class ProviderModelsResponse(BaseModel):
    models: list[str]
    metadata: list[ModelMetadata] | None = None


def _view(row: ProviderConnection) -> ProviderView:
    provider = tariff_provider(row.kind, row.base_url)
    rate = resolve_tariff(provider, row.model)
    return ProviderView(
        id=row.id,
        kind=row.kind,
        name=row.name,
        model=row.model,
        enabled=row.enabled,
        endpoint=row.base_url,
        tariffProvider=provider,
        tariff=TariffView(
            currency=rate.currency,
            inputPer1k=rate.input_per_1k,
            outputPer1k=rate.output_per_1k,
            cachedInputPer1k=rate.cached_input_per_1k,
            version=rate.version,
        )
        if rate
        else None,
    )


def _cipher(request: Request) -> CredentialCipher:
    return CredentialCipher(_settings(request).provider_encryption_key.get_secret_value())


def _encrypt_key(request: Request, value: SecretStr) -> str:
    key = value.get_secret_value().strip()
    if not key or any(not 33 <= ord(char) <= 126 for char in key):
        raise HTTPException(status_code=422, detail="Enter a valid API key.")
    try:
        return _cipher(request).encrypt(key)
    except IntegrationCredentialsUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


async def _connection(session, business_id: str, provider_id: str, *, write: bool = False):
    stmt = select(ProviderConnection).where(
        ProviderConnection.business_id == business_id,
        ProviderConnection.id == provider_id,
    )
    row = await session.scalar(stmt.with_for_update() if write else stmt)
    if row is None:
        raise HTTPException(status_code=404, detail="Provider connection not found.")
    return row


@router.get("")
async def list_providers(business_id: str, request: Request) -> list[ProviderView]:
    async with _factory(request)() as session:
        rows = await session.scalars(
            select(ProviderConnection)
            .where(
                ProviderConnection.business_id == business_id,
            )
            .order_by(ProviderConnection.created_at, ProviderConnection.id)
        )
        return [_view(row) for row in rows]


@router.post("", status_code=201)
async def create_provider_connection(
    business_id: str,
    request: Request,
    body: ProviderCreate,
    owner: Owner,
) -> ProviderView:
    try:
        origin = connection_origin(_settings(request), body.kind, body.baseUrl)
    except LlmConfigurationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    encrypted = _encrypt_key(request, body.apiKey)
    async with _factory(request)() as session, session.begin():
        row = ProviderConnection(
            id=new_id(),
            business_id=business_id,
            kind=body.kind,
            name=body.name,
            base_url=origin,
            encrypted_key=encrypted,
            model=body.model,
            enabled=True,
        )
        session.add(row)
        await session.flush()
        return _view(row)


class ProviderSelection(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    connectionId: str | None = Field(default=None, min_length=1, max_length=128)
    agentId: str | None = Field(default=None, min_length=1, max_length=128)
    model: str | None = Field(default=None, min_length=1, max_length=200)


class ProviderSelectionsResponse(BaseModel):
    routingEnabled: bool
    selections: list[ProviderSelection]


@router.get("/selection")
async def get_selections(business_id: str, request: Request) -> ProviderSelectionsResponse:
    async with _factory(request)() as session:
        default = await session.scalar(
            select(Business.llm_connection_id).where(
                Business.id == business_id,
            )
        )
        agents = await session.scalars(
            select(Agent).where(
                Agent.business_id == business_id,
                Agent.llm_connection_id.is_not(None),
            )
        )
        return ProviderSelectionsResponse(
            routingEnabled=_settings(request).managed_providers_enabled,
            selections=[
                ProviderSelection(connectionId=default),
                *[
                    ProviderSelection(
                        connectionId=agent.llm_connection_id,
                        agentId=agent.id,
                        model=agent.llm_model_override,
                    )
                    for agent in agents
                ],
            ],
        )


@router.put("/selection")
async def set_selection(
    business_id: str,
    request: Request,
    body: ProviderSelection,
    owner: Owner,
) -> ProviderSelection:
    if body.model and (body.agentId is None or body.connectionId is None):
        raise HTTPException(
            status_code=422,
            detail="Select a provider and agent for a model override.",
        )
    async with _factory(request)() as session, session.begin():
        if body.connectionId is not None:
            row = await _connection(session, business_id, body.connectionId, write=True)
            if not row.enabled:
                raise HTTPException(status_code=409, detail="Enable the connection first.")
        if body.agentId is None:
            business = await session.get(Business, business_id, with_for_update=True)
            if business is None:
                raise HTTPException(status_code=404, detail="Business not found.")
            business.llm_connection_id = body.connectionId
        else:
            agent = await session.scalar(
                select(Agent)
                .where(
                    Agent.id == body.agentId,
                    Agent.business_id == business_id,
                )
                .with_for_update()
            )
            if agent is None:
                raise HTTPException(status_code=404, detail="Agent not found in this business.")
            agent.llm_connection_id = body.connectionId
            agent.llm_model_override = body.model
    return body


@router.patch("/{provider_id}")
async def update_provider_connection(
    business_id: str,
    provider_id: str,
    request: Request,
    body: ProviderPatch,
    owner: Owner,
) -> ProviderView:
    async with _factory(request)() as session, session.begin():
        row = await _connection(session, business_id, provider_id, write=True)
        if body.enabled is not None:
            row.enabled = body.enabled
        if body.model is not None:
            row.model = body.model
        if body.apiKey is not None:
            row.encrypted_key = _encrypt_key(request, body.apiKey)
        return _view(row)


@router.delete("/{provider_id}", status_code=204)
async def disconnect_provider(business_id: str, provider_id: str, request: Request, owner: Owner):
    async with _factory(request)() as session, session.begin():
        await session.delete(await _connection(session, business_id, provider_id, write=True))
    return Response(status_code=204)


async def _read_catalog_response(
    client: httpx.AsyncClient,
    url: str,
    key: str,
    *,
    limit: int,
    manual: bool = False,
):
    async with client.stream("GET", url, headers={"Authorization": f"Bearer {key}"}) as response:
        if response.status_code in (401, 403):
            raise HTTPException(status_code=422, detail="The provider rejected this API key.")
        if response.status_code == 429:
            raise HTTPException(status_code=429, detail="Provider rate limit reached. Try later.")
        if response.status_code in (404, 405, 501) and manual:
            raise HTTPException(
                status_code=422,
                detail="Discovery could not verify this gateway. Enter the model ID manually.",
            )
        if response.is_redirect:
            raise HTTPException(status_code=502, detail="The provider redirected. Check its URL.")
        response.raise_for_status()
        if not limit:
            return None
        data = bytearray()
        async for chunk in response.aiter_bytes():
            data.extend(chunk)
            if len(data) > limit:
                raise ValueError("Provider response too large")
        return json.loads(data)


def _positive_int(value: object) -> int | None:
    return value if type(value) is int and 0 < value < 100_000_000 else None


def _modalities(value: object, allowed: tuple[str, ...]) -> list[str] | None:
    if not isinstance(value, list):
        return None
    return [item for item in allowed if item in value] or None


async def _discover(
    origin: str,
    key: str,
    *,
    kind: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ProviderModelsResponse:
    try:
        async with (
            asyncio.timeout(15),
            httpx.AsyncClient(
                timeout=8,
                follow_redirects=False,
                trust_env=False,
                transport=transport,
            ) as client,
        ):
            # OpenRouter's catalog is public. Prove auth against its current-key endpoint.
            if kind == "openrouter":
                await _read_catalog_response(client, f"{origin}/key", key, limit=0)
            if kind == "deepseek":
                balance = await _read_catalog_response(
                    client,
                    f"{origin}/user/balance",
                    key,
                    limit=16_384,
                )
                if balance["is_available"] is False:
                    raise HTTPException(status_code=422, detail="DeepSeek balance is insufficient.")
                if balance["is_available"] is not True:
                    raise ValueError("Invalid balance response")
            data = await _read_catalog_response(
                client,
                f"{origin}/models",
                key,
                limit=4_000_000,
                manual=kind == "custom_openai",
            )
        models = data["data"]
        if not isinstance(models, list):
            raise ValueError("Invalid model catalogue")
    except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(
            status_code=502,
            detail="The provider could not be reached or returned an invalid catalog.",
        ) from exc
    entries = {
        item["id"]: item
        for item in models
        if isinstance(item, dict) and isinstance(item.get("id"), str) and 0 < len(item["id"]) <= 200
    }
    ids = sorted(entries)[:500]
    return ProviderModelsResponse(
        models=ids,
        metadata=[
            ModelMetadata(
                id=model,
                contextWindow=_positive_int(entries[model].get("context_window")),
                maxOutputTokens=_positive_int(entries[model].get("max_output_tokens")),
                inputModalities=_modalities(
                    entries[model].get("input_modalities"), ("text", "image")
                ),
                outputModalities=_modalities(entries[model].get("output_modalities"), ("text",)),
            )
            for model in ids
        ]
        if kind == "deepseek"
        else None,
    )


@router.post("/{provider_id}/models", response_model_exclude_none=True)
async def discover_models(
    business_id: str,
    provider_id: str,
    request: Request,
    owner: Owner,
) -> ProviderModelsResponse:
    async with _factory(request)() as session:
        row = await _connection(session, business_id, provider_id)
        if not row.enabled:
            raise HTTPException(status_code=409, detail="Provider connection is unavailable.")
        try:
            kind = row.kind
            settings = _settings(request)
            origin = connection_origin(settings, kind, row.base_url)
            key = _cipher(request).decrypt(row.encrypted_key)
        except LlmConfigurationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except IntegrationCredentialsUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
    return await _discover(
        origin, key, kind=kind, transport=connection_transport(settings, kind, origin)
    )
