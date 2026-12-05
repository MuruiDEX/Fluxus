import httpx
import pytest

from app.llm.provider_egress import PinnedProviderTransport, custom_endpoint
from app.llm.types import LlmConfigurationError


async def test_error_handler_omits_sensitive_exception_values(caplog):
    import io
    import logging

    from starlette.requests import Request

    from app.core.errors import unhandled_exception_handler

    marker = "synthetic-sensitive-value"
    try:
        raise RuntimeError(marker)
    except RuntimeError as exc:
        response = await unhandled_exception_handler(Request({"type": "http"}), exc)
        output = io.StringIO()
        handler = logging.StreamHandler(output)
        server_log = logging.getLogger("uvicorn.error")
        server_log.addHandler(handler)
        try:
            server_log.error("Exception in ASGI application\n", exc_info=exc)
        finally:
            server_log.removeHandler(handler)
    assert response.status_code == 500 and marker.encode() not in response.body
    assert "RuntimeError" in caplog.text and marker not in caplog.text
    assert "Exception in ASGI application" in output.getvalue() and marker not in output.getvalue()


def test_production_rejects_mock_factory():
    from app.core.config import Settings
    from app.llm.base import create_provider

    with pytest.raises(LlmConfigurationError, match="real AI provider"):
        create_provider(Settings(environment="prod", llm_provider="mock"))


async def test_deepseek_catalog_checks_balance_and_keeps_known_metadata():
    from app.api.v1.providers import _discover

    paths = []

    def response(request):
        paths.append(request.url.path)
        assert request.headers["authorization"] == "Bearer synthetic-key"
        if request.url.path == "/user/balance":
            return httpx.Response(200, json={"is_available": True})
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "test-model",
                        "context_window": 128000,
                        "max_output_tokens": 1024,
                        "input_modalities": ["text", "image"],
                        "output_modalities": ["text"],
                    },
                ]
            },
        )

    catalog = await _discover(
        "https://api.deepseek.com",
        "synthetic-key",
        kind="deepseek",
        transport=httpx.MockTransport(response),
    )
    assert paths == ["/user/balance", "/models"]
    assert catalog.model_dump(exclude_none=True) == {
        "models": ["test-model"],
        "metadata": [
            {
                "id": "test-model",
                "contextWindow": 128000,
                "maxOutputTokens": 1024,
                "inputModalities": ["text", "image"],
                "outputModalities": ["text"],
            },
        ],
    }


@pytest.mark.parametrize("address", ["127.0.0.1", "10.1.2.3", "169.254.1.1", "224.0.0.1", "::1"])
def test_custom_endpoint_rejects_nonpublic_address(address):
    url = "https://gateway.example/v1"
    with pytest.raises(LlmConfigurationError):
        custom_endpoint(url, {url: address})


@pytest.mark.parametrize(
    "url",
    [
        "http://gateway.example/v1",
        "https://gateway.example:8443/v1",
        "https://gateway.example/v1?key=value",
        "https://name@gateway.example/v1",
        "https://127.0.0.1/v1",
        "https://gateway.example/../v1",
    ],
)
def test_custom_endpoint_rejects_unsafe_urls_even_if_listed(url):
    with pytest.raises(LlmConfigurationError):
        custom_endpoint(url, {url: "8.8.8.8"})


async def test_tls_identity_is_preserved_and_redirect_is_not_followed(monkeypatch):
    url = "https://gateway.example/v1"
    calls = []

    def capture(request):
        calls.append(request)
        return httpx.Response(302, headers={"Location": "https://elsewhere.example/models"})

    transport = PinnedProviderTransport(url, custom_endpoint(url, {url: "8.8.8.8"}))
    monkeypatch.setattr(transport, "_transport", httpx.MockTransport(capture))
    async with httpx.AsyncClient(transport=transport, follow_redirects=True) as client:
        with pytest.raises(httpx.RequestError):
            await client.get(f"{url}/models")
    assert len(calls) == 1
    assert calls[0].url.host == "8.8.8.8"
    assert calls[0].headers["host"] == "gateway.example"
    assert calls[0].extensions["sni_hostname"] == "gateway.example"
