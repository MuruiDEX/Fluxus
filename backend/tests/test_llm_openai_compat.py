"""OpenAI-compat adapter: fully offline via httpx MockTransport.

Covers: success + usage, json_schema request shape + validation, fallback,
status classification (401/403/408/429/400/500), bounded retries with attempts count,
timeouts, malformed bodies, SSE fragmentation/multi-event/[DONE]/disconnect,
and cancellation mid-flight. No real network, no keys.
"""

import asyncio
import json
import time

import httpx
import pytest

from app.core.config import Settings
from app.llm.adapters.openai_compat import OpenAICompatProvider, SseParser
from app.llm.base import create_provider
from app.llm.types import (
    BadResponseError,
    LlmConfigurationError,
    LlmMessage,
    LlmRequest,
    LlmResponse,
    ProviderAuthError,
    ProviderError,
    ProviderTimeoutError,
    StructuredOutput,
)

SECRET = "sk-TEST-KEY-NEVER-REAL"  # also asserted absent everywhere (see test_llm_secrets)


def _req(**over) -> LlmRequest:
    base: dict = {"messages": [LlmMessage(role="user", content="hi")], "model": "m"}
    base.update(over)
    return LlmRequest(**base)


def _ok_payload(text: str = "hello", **over) -> dict:
    body: dict = {
        "id": "chatcmpl-1",
        "model": "m",
        "choices": [{"message": {"role": "assistant", "content": text}}],
        "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
    }
    body.update(over)
    return body


def _provider(handler, **over) -> OpenAICompatProvider:
    return OpenAICompatProvider(api_key=SECRET, transport=httpx.MockTransport(handler), **over)


# ---------------------------------------------------------------- success ---


async def test_truncated_response_keeps_usage_without_text() -> None:
    payload = _ok_payload('{"summary":"unfinished"}')
    payload["choices"][0]["finish_reason"] = "length"
    provider = _provider(lambda request: httpx.Response(200, json=payload))
    with pytest.raises(BadResponseError, match="truncated") as err:
        await provider.complete(_req(structured=StructuredOutput()))
    assert err.value.receipt.provider_request_id == "chatcmpl-1"
    assert err.value.receipt.usage.total_tokens == 5
    assert err.value.receipt.text == ""


async def test_complete_success_and_usage() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode()))
        assert request.headers["authorization"] == f"Bearer {SECRET}"
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler)
    res: LlmResponse = await provider.complete(_req())
    assert res.text == "hello"
    assert (res.usage.prompt_tokens, res.usage.total_tokens) == (3, 5)
    assert res.attempts == 1 and res.data is None
    assert seen[0]["stream"] is False


async def test_json_schema_mode_and_validation() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode()))
        return httpx.Response(200, json=_ok_payload('{"name": "a", "age": 3}'))

    schema = {
        "type": "object",
        "required": ["name", "age"],
        "properties": {"name": {"type": "string"}, "age": {"type": "integer"}},
    }
    provider = _provider(handler)
    res = await provider.complete(
        _req(structured=StructuredOutput(mode="json_schema", schema=schema, strict=True))
    )
    assert seen[0]["response_format"]["type"] == "json_schema"
    assert seen[0]["response_format"]["json_schema"]["schema"] == schema
    assert res.data == {"name": "a", "age": 3}


# ------------------------------------------------- output cap (Stage 18 S1) ---


@pytest.mark.parametrize("param", ["max_tokens", "max_completion_tokens"])
async def test_output_cap_uses_the_configured_wire_field(param: str) -> None:
    """Classic and reasoning-model parameter names are both supported.

    Only the configured spelling is sent: strict servers can reject the
    unknown alternative, and two limits would make the wire cap ambiguous.
    """
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode()))
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler, max_tokens_param=param)
    await provider.complete(_req(max_tokens=2048))

    assert seen[0][param] == 2048
    other = "max_completion_tokens" if param == "max_tokens" else "max_tokens"
    assert other not in seen[0]


@pytest.mark.parametrize("param", ["max_tokens", "max_completion_tokens"])
async def test_output_cap_is_omitted_when_absent(param: str) -> None:
    """An explicitly uncapped request must NOT invent a limit."""
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode()))
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler, max_tokens_param=param)
    await provider.complete(_req(max_tokens=None))

    assert "max_tokens" not in seen[0]
    assert "max_completion_tokens" not in seen[0]


def test_unknown_output_cap_field_is_rejected() -> None:
    with pytest.raises(LlmConfigurationError, match="Unsupported max_tokens_param"):
        OpenAICompatProvider(api_key=SECRET, max_tokens_param="max_output_tokens")  # type: ignore[arg-type]


def test_factory_forwards_the_configured_output_cap_field() -> None:
    provider = create_provider(
        Settings(
            environment="test",
            llm_provider="openai_compat",
            llm_api_key=SECRET,
            llm_max_tokens_param="max_completion_tokens",
        )
    )
    assert isinstance(provider, OpenAICompatProvider)
    body = provider._body(_req(max_tokens=77), stream=False)
    assert body["max_completion_tokens"] == 77
    assert "max_tokens" not in body


async def test_usage_details_and_provider_request_id_extracted() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=_ok_payload(
                usage={
                    "prompt_tokens": 100,
                    "completion_tokens": 20,
                    "total_tokens": 120,
                    "prompt_tokens_details": {"cached_tokens": 64},
                    "completion_tokens_details": {"reasoning_tokens": 8},
                }
            ),
        )

    res = await _provider(handler).complete(_req())
    assert res.provider_request_id == "chatcmpl-1"
    assert res.usage.reported is True
    assert res.usage.cached_tokens == 64
    assert res.usage.reasoning_tokens == 8


@pytest.mark.parametrize(
    "usage",
    [
        {},
        {"total_tokens": 100},
        {"prompt_tokens": 10},
        {"completion_tokens": 5},
        {"prompt_tokens": -1, "completion_tokens": 2, "total_tokens": 1},
        {"prompt_tokens": "not-a-number", "completion_tokens": 2, "total_tokens": 2},
        {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 99},
    ],
    ids=[
        "empty",
        "total-only",
        "prompt-only",
        "completion-only",
        "negative",
        "malformed-number",
        "inconsistent-total",
    ],
)
async def test_unusable_usage_is_not_reported(usage: dict) -> None:
    """Insufficient usage evidence must not become a confirmed zero-token call."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_ok_payload(usage=usage))

    res = await _provider(handler).complete(_req())
    assert res.usage.reported is False
    assert (res.usage.prompt_tokens, res.usage.completion_tokens, res.usage.total_tokens) == (
        0,
        0,
        0,
    )


async def test_usage_missing_total_is_computed_and_reported() -> None:
    """Omission of the optional total remains supported via the sum fallback."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=_ok_payload(usage={"prompt_tokens": 3, "completion_tokens": 2}),
        )

    res = await _provider(handler).complete(_req())
    assert res.usage.reported is True
    assert (res.usage.prompt_tokens, res.usage.completion_tokens, res.usage.total_tokens) == (
        3,
        2,
        5,
    )


async def test_numeric_string_usage_is_reported() -> None:
    """Preserve the numeric-string format accepted by the prior adapter."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=_ok_payload(
                usage={"prompt_tokens": "3", "completion_tokens": "2", "total_tokens": "5"}
            ),
        )

    res = await _provider(handler).complete(_req())
    assert res.usage.reported is True
    assert (res.usage.prompt_tokens, res.usage.completion_tokens, res.usage.total_tokens) == (
        3,
        2,
        5,
    )


async def test_all_zero_usage_is_reported() -> None:
    """A genuinely reported all-zero result is valid and remains distinguishable."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=_ok_payload(usage={"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}),
        )

    res = await _provider(handler).complete(_req())
    assert res.usage.reported is True
    assert (res.usage.prompt_tokens, res.usage.completion_tokens, res.usage.total_tokens) == (
        0,
        0,
        0,
    )


async def test_missing_usage_is_reported_false() -> None:
    body = _ok_payload()
    body.pop("usage")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    res = await _provider(handler).complete(_req())
    assert res.usage.reported is False
    assert res.usage.total_tokens == 0


async def test_transport_error_ambiguity_classification() -> None:
    provider = _provider(lambda request: httpx.Response(200, json=_ok_payload()))
    # Pre-send failures prove no paid operation: retryable, not ambiguous.
    pre = provider._classify_transport_error(httpx.ConnectError("refused"))
    assert pre.ambiguous is False and pre.retryable is True
    pre_to = provider._classify_transport_error(httpx.ConnectTimeout("x"))
    assert pre_to.ambiguous is False and pre_to.retryable is True
    pre_pool = provider._classify_transport_error(httpx.PoolTimeout("x"))
    assert pre_pool.ambiguous is False and pre_pool.retryable is True
    # Post-send failures are possibly billed: ambiguous, never retried.
    post = provider._classify_transport_error(httpx.ReadTimeout("stall"))
    assert post.ambiguous is True and post.retryable is False
    post_write = provider._classify_transport_error(httpx.WriteTimeout("stall"))
    assert post_write.ambiguous is True and post_write.retryable is False
    post_read = provider._classify_transport_error(httpx.ReadError("dropped"))
    assert post_read.ambiguous is True and post_read.retryable is False


async def test_idempotency_header_only_for_official_openai() -> None:
    seen: list[httpx.Headers] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers)
        return httpx.Response(200, json=_ok_payload())

    official = _provider(handler)
    await official.complete(_req(idempotency_key="abc"))
    assert seen[-1].get("idempotency-key") == "abc"

    gateway = OpenAICompatProvider(
        api_key=SECRET,
        base_url="https://gateway.example/v1",
        transport=httpx.MockTransport(handler),
    )
    await gateway.complete(_req(idempotency_key="abc"))
    assert seen[-1].get("idempotency-key") is None


async def test_schema_violation_rejected() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_ok_payload('{"name": "a"}'))

    schema = {"type": "object", "required": ["name", "age"]}
    provider = _provider(handler)
    with pytest.raises(BadResponseError, match="violates schema"):
        await provider.complete(
            _req(structured=StructuredOutput(mode="json_schema", schema=schema))
        )


async def test_json_object_fallback_when_no_schema() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content.decode()))
        return httpx.Response(200, json=_ok_payload('{"k": 1}'))

    provider = _provider(handler)
    res = await provider.complete(_req(structured=StructuredOutput(mode="json_object")))
    assert seen[0]["response_format"] == {"type": "json_object"}
    assert res.data == {"k": 1}


async def test_invalid_json_rejected() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=_ok_payload("not-json{{"))

    provider = _provider(handler)
    with pytest.raises(BadResponseError, match="not valid JSON"):
        await provider.complete(_req(structured=StructuredOutput(mode="json_object")))


async def test_missing_choices_rejected() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"model": "m"})

    provider = _provider(handler)
    with pytest.raises(BadResponseError, match="choices"):
        await provider.complete(_req())


async def test_non_json_body_rejected() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html>nope</html>")

    provider = _provider(handler)
    with pytest.raises(BadResponseError, match="non-JSON"):
        await provider.complete(_req())


# ---------------------------------------------------------------- statuses ---


@pytest.mark.parametrize("status", [401, 403])
async def test_auth_error_not_retried_and_distinct_code(status: int) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(status, json={"error": {"message": "bad key"}})

    provider = _provider(handler)
    with pytest.raises(ProviderAuthError) as exc_info:
        await provider.complete(_req())
    assert calls == 1  # never retried
    assert exc_info.value.code == "provider_auth_error"
    assert exc_info.value.code != "unauthorized"


async def test_plain_4xx_not_retried() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(400, json={"error": {"message": "bad request"}})

    provider = _provider(handler)
    with pytest.raises(ProviderError):
        await provider.complete(_req())
    assert calls == 1


async def test_408_is_ambiguous_and_not_retried() -> None:
    """An HTTP 408 response may already have been processed and billed.

    It is a provider response, not a client-side pre-send connect timeout, so
    it is never released as free and never automatically resent.
    """
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(408, json={"error": {"message": "request timeout"}})

    provider = _provider(handler, max_retries=2)
    with pytest.raises(ProviderError) as caught:
        await provider.complete(_req())

    assert calls == 1  # never retried
    assert type(caught.value) is ProviderError
    assert caught.value.code == "provider_error"
    assert caught.value.ambiguous is True
    assert caught.value.retryable is False


async def test_429_retries_then_succeeds() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(429, json={"error": {"message": "slow down"}})
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler, max_retries=2)
    res = await provider.complete(_req())
    assert res.text == "hello" and res.attempts == 2 and calls == 2


async def test_500_response_is_ambiguous_and_not_retried() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(500, json={"error": {"message": "boom"}})

    provider = _provider(handler, max_retries=2)
    with pytest.raises(ProviderError) as caught:
        await provider.complete(_req())
    assert calls == 1
    assert caught.value.ambiguous is True
    assert caught.value.retryable is False


async def test_pre_send_connect_failure_is_safely_retried() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise httpx.ConnectError("connection refused", request=request)
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler, max_retries=1)
    response = await provider.complete(_req())

    assert calls == 2
    assert response.attempts == 2


async def test_timeout_classified() -> None:
    # MockTransport performs no real I/O, so client timeouts never fire
    # there. What is ours to verify: a transport-level timeout maps to
    # ProviderTimeoutError (the timer itself belongs to httpx).
    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("simulated stall")

    provider = _provider(handler)
    with pytest.raises(ProviderTimeoutError):
        await provider.complete(_req(timeout_s=30))

    provider2 = _provider(handler, max_retries=1)
    with pytest.raises(ProviderTimeoutError):
        await provider2.complete(_req())
    assert calls == 2  # one submission per provider instance; no post-send retry
    # Transport mapping unit checks (all timeout flavors, no network).
    assert isinstance(
        provider2._classify_transport_error(httpx.ConnectTimeout("x")), ProviderTimeoutError
    )


async def test_backoff_is_bounded_and_jittered() -> None:
    d0 = OpenAICompatProvider._backoff_delay(0)
    d5 = OpenAICompatProvider._backoff_delay(5)
    assert 0.5 <= d0 <= 0.75
    assert d5 <= 8.25
    assert len({OpenAICompatProvider._backoff_delay(0) for _ in range(20)}) > 1


# ------------------------------------------------------ total deadline ---


def test_total_deadline_is_derived_from_timeout_and_retries() -> None:
    """The total budget is explicit and uses the same inputs as the adapter.

    Default: 3 attempts × 30s + worst-case backoff (0.75s + 1.25s) = 92s.
    The per-request timeout (executor/API cap) takes precedence over the
    client default, and zero retries leaves exactly one attempt's budget.
    """
    provider = _provider(lambda request: httpx.Response(200), timeout_s=30.0, max_retries=2)
    assert provider._total_deadline_s(_req()) == pytest.approx(3 * 30.0 + 2.0)
    assert provider._total_deadline_s(_req(timeout_s=0.5)) == pytest.approx(3 * 0.5 + 2.0)

    single = _provider(lambda request: httpx.Response(200), timeout_s=30.0, max_retries=0)
    assert single._total_deadline_s(_req(timeout_s=0.2)) == pytest.approx(0.2)


async def test_total_deadline_stops_never_completing_call() -> None:
    started = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        started.set()
        await asyncio.Event().wait()  # never completes, never yields bytes

    provider = _provider(handler, max_retries=0)
    begun = time.monotonic()
    with pytest.raises(ProviderTimeoutError) as caught:
        await provider.complete(_req(timeout_s=0.15))
    elapsed = time.monotonic() - begun

    assert started.is_set()
    assert caught.value.ambiguous is True
    assert caught.value.retryable is False
    assert elapsed < 1.0


async def test_total_deadline_stops_slow_trickle_body() -> None:
    """Chunks arriving faster than the inactivity timeout cannot evade the cap.

    The body is emitted every 20ms, so httpx's read timeout (120ms of
    silence) never fires; only the adapter's wall-clock budget can stop it.
    """
    body = json.dumps(_ok_payload()).encode()
    chunks = [body[i : i + 4] for i in range(0, len(body), 4)]
    served = 0

    class SlowTrickle(httpx.AsyncByteStream):
        async def __aiter__(self):  # type: ignore[no-untyped-def]
            nonlocal served
            for chunk in chunks:
                await asyncio.sleep(0.02)
                served += 1
                yield chunk

        async def aclose(self) -> None:
            return None

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=SlowTrickle())

    provider = _provider(handler, max_retries=0)
    with pytest.raises(ProviderTimeoutError) as caught:
        await provider.complete(_req(timeout_s=0.12))

    assert served > 1  # the body was actively arriving, not silent
    assert caught.value.ambiguous is True
    assert caught.value.retryable is False


async def test_total_deadline_spans_retries_and_backoff(monkeypatch) -> None:
    """Retries share one budget; a retry never resets the deadline."""
    import app.llm.adapters.openai_compat as module

    monkeypatch.setattr(module, "_BACKOFF_BASE_S", 0.01)
    monkeypatch.setattr(module, "_BACKOFF_CAP_S", 0.01)
    monkeypatch.setattr(module.random, "uniform", lambda _low, _high: 0.0)

    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.3)
        return httpx.Response(429, json={"error": {"message": "slow down"}})

    provider = _provider(handler, max_retries=2)
    begun = time.monotonic()
    with pytest.raises(ProviderTimeoutError) as caught:
        await provider.complete(_req(timeout_s=0.1))
    elapsed = time.monotonic() - begun

    # Total = 3 × 0.1s + 2 × (0.01s backoff + 0.25s jitter allowance) = 0.82s.
    # A third attempt may start, but cannot finish and no retry escapes it.
    assert caught.value.ambiguous is True
    assert 1 <= calls <= 3
    assert elapsed < 1.5
    calls_at_timeout = calls
    await asyncio.sleep(0.2)
    assert calls == calls_at_timeout


async def test_pre_send_timeout_keeps_its_non_ambiguous_mapping() -> None:
    """The wall-clock wrapper must not reclassify provable pre-send failures."""

    async def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("connect stalled", request=request)

    provider = _provider(handler, max_retries=0)
    with pytest.raises(ProviderTimeoutError) as caught:
        await provider.complete(_req(timeout_s=0.5))

    assert caught.value.ambiguous is False


async def test_stream_total_deadline_bounds_slow_stream() -> None:
    """Stream body consumption shares the deadline and closes on expiry."""

    class SlowSse(httpx.AsyncByteStream):
        def __init__(self, chunks: list[bytes]) -> None:
            self._chunks = chunks
            self.served = 0
            self.closed = False

        async def __aiter__(self):  # type: ignore[no-untyped-def]
            for chunk in self._chunks:
                await asyncio.sleep(0.02)
                self.served += 1
                yield chunk

        async def aclose(self) -> None:
            self.closed = True

    stream = SlowSse([_event("a") for _ in range(40)])

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)

    provider = _provider(handler, max_retries=0)
    begun = time.monotonic()
    with pytest.raises(ProviderTimeoutError) as caught:
        async for _chunk in provider.stream(_req(timeout_s=0.12)):
            pass
    elapsed = time.monotonic() - begun

    assert stream.served > 1  # chunks kept arriving; only the budget stopped it
    assert stream.closed is True  # socket/stream released on expiry
    assert caught.value.ambiguous is True
    assert elapsed < 1.0


# --------------------------------------------------------------------- SSE ---


class ScriptStream(httpx.AsyncByteStream):
    """Yield scripted raw byte chunks to split SSE lines across packets."""

    def __init__(self, chunks: list[bytes]) -> None:
        self._chunks = chunks

    async def __aiter__(self):  # type: ignore[no-untyped-def]
        for chunk in self._chunks:
            yield chunk

    async def aclose(self) -> None:
        return None


def _sse_response(chunks: list[bytes], status: int = 200) -> httpx.Response:
    return httpx.Response(
        status, headers={"content-type": "text/event-stream"}, stream=ScriptStream(chunks)
    )


def _event(text: str | None) -> bytes:
    if text is None:
        return b"data: [DONE]\n\n"
    payload = json.dumps({"choices": [{"delta": {"content": text}}]})
    return f"data: {payload}\n\n".encode()


async def _collect(provider: OpenAICompatProvider, request: LlmRequest) -> tuple[str, bool]:
    text = ""
    done = False
    async for chunk in provider.stream(request):
        text += chunk.delta
        done = done or chunk.done
    return text, done


async def test_sse_split_lines_and_multi_event_chunks() -> None:
    raw = _event("Hel") + _event("lo")
    # Split mid-line and pack two events in one packet.
    chunks = [raw[:17], raw[17:40], raw[40:], b": keep-alive\n\n", _event(None)]

    def handler(request: httpx.Request) -> httpx.Response:
        return _sse_response(chunks)

    text, done = await _collect(_provider(handler), _req())
    assert text == "Hello" and done is True


async def test_sse_done_terminates() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _sse_response([_event("a"), _event(None), _event("b")])

    text, done = await _collect(_provider(handler), _req())
    assert text == "a" and done is True


async def test_sse_truncated_stream_raises() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _sse_response([b'data: {"choices": [{"delta": {"cont'])

    with pytest.raises(ProviderError, match="incomplete SSE"):
        await _collect(_provider(handler), _req())


async def test_sse_malformed_payload_raises() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _sse_response([b"data: {oops\n\n"])

    with pytest.raises(BadResponseError, match="Malformed SSE"):
        await _collect(_provider(handler), _req())


async def test_sse_parser_unit() -> None:

    parser = SseParser()
    assert parser.feed(b'data: {"a":') == []
    assert parser.feed(b"1}\n\ndata: [DO") == ['{"a":1}']
    assert parser.feed(b"NE]\n\n") == []
    assert parser.finished is True
    parser.finish()  # no raise on clean end

    broken = SseParser()
    broken.feed(b"data: partial")
    with pytest.raises(ProviderError, match="incomplete SSE"):
        broken.finish()


# ------------------------------------------------------------ cancellation ---


async def test_complete_cancellation_propagates_unwrapped() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200, json=_ok_payload())

    provider = _provider(handler)
    task = asyncio.create_task(provider.complete(_req(timeout_s=30)))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_stream_cancellation_closes_and_propagates() -> None:
    served_chunks = 0

    async def gen():
        nonlocal served_chunks
        served_chunks += 1
        yield _event("a")
        await asyncio.sleep(5)
        served_chunks += 1
        yield _event("b")  # never reached

    class SlowStream(httpx.AsyncByteStream):
        async def __aiter__(self):  # type: ignore[no-untyped-def]
            async for part in gen():
                yield part

        async def aclose(self) -> None:
            return None

    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=SlowStream()
        )

    provider = _provider(handler)

    async def consume() -> list:
        return [chunk async for chunk in provider.stream(_req())]

    task = asyncio.create_task(consume())
    await asyncio.sleep(0.1)  # let the first chunk arrive, then cancel mid-stream
    task.cancel()
    # CancelledError derives from BaseException (not Exception/LlmError):
    # matching it here already proves it was never wrapped as a provider error.
    with pytest.raises(asyncio.CancelledError):
        await task
    assert calls == 1  # cancelled streams are never retried
    assert served_chunks == 1


async def test_stream_yields_before_eof_and_preserves_usage():
    gate = asyncio.Event()

    class Delayed(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield _event("First")
            await gate.wait()
            yield (
                b'data: {"id":"r1","choices":[],'
                b'"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n'
            )
            yield _event(None)

    provider = _provider(lambda _: httpx.Response(200, stream=Delayed()))
    stream = provider.stream(_req())
    assert (await asyncio.wait_for(anext(stream), 1)).delta == "First"
    gate.set()
    final = [part async for part in stream][-1]
    assert final.done and final.usage.total_tokens == 10
    assert final.provider_request_id == "r1"


async def test_sse_requires_done_even_after_complete_lines():
    provider = _provider(lambda _: _sse_response([_event("Partial")]))
    with pytest.raises(BadResponseError):
        await _collect(provider, _req())


async def test_stream_json_fallback_is_one_response_and_one_request():
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "completion-1",
                "choices": [{"message": {"content": "Complete"}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 4},
            },
        )

    chunks = [chunk async for chunk in _provider(handler).stream(_req())]
    assert len(requests) == 1 and requests[0]["stream"] is True
    assert len(chunks) == 1 and chunks[0].done
    assert chunks[0].delta == "Complete"
    assert chunks[0].usage.total_tokens == 14


async def test_stream_rejects_inline_error_after_delta():
    chunks = [_event("Partial"), b'data: {"error":{"message":"private"}}\n\n', _event(None)]
    with pytest.raises(BadResponseError, match="invalid stream event"):
        await _collect(_provider(lambda _: _sse_response(chunks)), _req())


async def test_stream_decodes_multibyte_character_split_between_packets():
    raw = 'data: {"choices":[{"delta":{"content":"Привет"}}]}\n\n'.encode()
    split = raw.index("П".encode()) + 1
    chunks = [raw[:split], raw[split:], _event(None)]
    assert await _collect(_provider(lambda _: _sse_response(chunks)), _req()) == ("Привет", True)
