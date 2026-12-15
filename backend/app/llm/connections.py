"""Resolve a stored connection within the business that owns the request."""

from hashlib import sha256

from sqlalchemy import exists, select

from app.core.config import Settings
from app.integrations.crypto import CredentialCipher
from app.integrations.types import IntegrationCredentialsUnavailable
from app.llm.adapters.openai_compat import OpenAICompatProvider
from app.llm.provider_egress import PinnedProviderTransport, custom_endpoint
from app.llm.types import LlmConfigurationError
from app.persistence.models.business import Business
from app.persistence.models.provider_connection import ProviderConnection
from app.usage.pricing import registry

ORIGINS = {
    "openrouter": "https://openrouter.ai/api/v1",
    "openai_compat": "https://api.openai.com/v1",
    "deepseek": "https://api.deepseek.com",
}


def connection_origin(settings: Settings, kind: str, base_url: str | None) -> str:
    if kind == "custom_openai":
        url = (base_url or "").rstrip("/")
        custom_endpoint(url, settings.custom_provider_endpoints or {})
        return url
    origin = ORIGINS.get(kind)
    if not origin or (base_url is not None and base_url != origin):
        raise LlmConfigurationError("This provider uses its predefined HTTPS endpoint.")
    return origin


def tariff_provider(kind: str, origin: str) -> str:
    if kind == "custom_openai":
        # Distinct gateways can sell the same model ID at different rates.
        return f"custom-{sha256(origin.encode()).hexdigest()[:24]}"
    return kind


def connection_transport(settings: Settings, kind: str, origin: str):
    if kind == "custom_openai":
        return PinnedProviderTransport(
            origin, custom_endpoint(origin, settings.custom_provider_endpoints or {})
        )
    return None


async def load_business_provider(
    session,
    settings: Settings,
    business_id: str,
    *,
    connection_id: str | None = None,
    model_override: str | None = None,
):
    if connection_id is None:
        connection_id = await session.scalar(
            select(Business.llm_connection_id).where(
                Business.id == business_id,
            )
        )
        if connection_id is None:
            enabled_connection = await session.scalar(
                select(exists().where(
                    ProviderConnection.business_id == business_id,
                    ProviderConnection.enabled.is_(True),
                ))
            )
            raise LlmConfigurationError(
                "No default provider is assigned for this business.",
                details={
                    "reason": "default_missing" if enabled_connection else "connection_missing",
                },
            )
    row = await session.scalar(
        select(ProviderConnection).where(
            ProviderConnection.business_id == business_id,
            ProviderConnection.id == connection_id,
            ProviderConnection.enabled.is_(True),
        )
    )
    if row is None:
        raise LlmConfigurationError(
            "Select an enabled connection in Models & Providers.",
            details={"reason": "connection_unavailable"},
        )
    origin = connection_origin(settings, row.kind, row.base_url)
    provider_id = tariff_provider(row.kind, origin)
    model = model_override or row.model
    tariff = registry.resolve(provider_id, model)
    if tariff is None:
        raise LlmConfigurationError(
            "The selected provider and model need a configured usage tariff.",
            details={"reason": "model_unpriced"},
        )
    try:
        key = CredentialCipher(settings.provider_encryption_key.get_secret_value()).decrypt(
            row.encrypted_key
        )
    except IntegrationCredentialsUnavailable as exc:
        raise LlmConfigurationError(
            "Provider credentials are unavailable. Reconnect the provider.",
            details={"reason": "credentials_unavailable"},
        ) from exc
    transport = connection_transport(settings, row.kind, origin)
    # OpenRouter expects ceilings per million tokens, while the ledger uses per thousand.
    options = {}
    if row.kind == "openrouter":
        options["openrouter_max_price"] = {
            "prompt": float(tariff.input_per_1k * 1000),
            "completion": float(tariff.output_per_1k * 1000),
            "request": 0,
        }
    provider = OpenAICompatProvider(
        api_key=key,
        base_url=origin,
        default_model=model,
        timeout_s=settings.llm_timeout_s,
        max_retries=settings.llm_max_retries,
        max_tokens_param="max_tokens" if row.kind == "deepseek" else settings.llm_max_tokens_param,
        trust_env=False,
        **({"transport": transport} if transport is not None else {}),
        **options,
    )
    provider.name = provider_id
    return provider
