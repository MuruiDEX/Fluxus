"""Operator-pinned HTTPS transport for compatible providers."""

import re
from ipaddress import IPv4Address

import httpx

from app.llm.types import LlmConfigurationError

_ENDPOINT = re.compile(
    r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"[a-z][a-z0-9-]{0,62}(?:/[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*)*"
)


def custom_endpoint(url: str, endpoints: dict[str, str]) -> IPv4Address:
    if not _ENDPOINT.fullmatch(url) or url not in endpoints:
        raise LlmConfigurationError(
            "Use the exact custom HTTPS endpoint approved by your Fluxus operator."
        )
    try:
        address = IPv4Address(endpoints[url])
        if address.is_global and not (address.is_multicast or address.is_reserved):
            return address
    except ValueError:
        pass
    raise LlmConfigurationError("The custom HTTPS endpoint needs an approved public IPv4 pin.")


class PinnedProviderTransport(httpx.AsyncBaseTransport):
    def __init__(self, endpoint: str, address: IPv4Address) -> None:
        self._endpoint = endpoint
        self._address = str(address)
        self._host = httpx.URL(endpoint).host
        self._transport = httpx.AsyncHTTPTransport(trust_env=False)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if (request.method, str(request.url)) not in {
            ("GET", f"{self._endpoint}/models"),
            ("POST", f"{self._endpoint}/chat/completions"),
        }:
            raise httpx.UnsupportedProtocol("Request outside approved provider routes.")
        # The socket uses the pinned address without DNS. TLS still verifies the
        # configured domain, which is also sent as the HTTP Host header.
        pinned = httpx.Request(
            request.method,
            request.url.copy_with(host=self._address),
            headers={**request.headers, "host": self._host},
            stream=request.stream,
            extensions={**request.extensions, "sni_hostname": self._host},
        )
        response = await self._transport.handle_async_request(pinned)
        if response.is_redirect:
            await response.aclose()
            raise httpx.RemoteProtocolError("Custom provider redirects are disabled.")
        return response

    async def aclose(self) -> None:
        await self._transport.aclose()
