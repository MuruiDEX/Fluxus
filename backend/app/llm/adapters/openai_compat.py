"""OpenAI-compatible chat provider over raw httpx (no vendor SDK).

Works against api.openai.com and OpenAI-compatible `/chat/completions`
endpoints that accept Bearer auth (e.g. OpenRouter, Ollama, compatible
gateways). Azure OpenAI's native `api-key`/deployment/`api-version` shape is
not handled here; point this adapter at an OpenAI-compatible gateway instead.

Hard rules enforced here:
- `asyncio.CancelledError` is re-raised unwrapped, never retried; HTTP/SSE
  resources are released in `finally` blocks.
- The API key appears in exactly one place: the Authorization header value.
  It is never logged, never interpolated into messages, and never echoed
  in error details.
- Retries: at most `max_retries` (default 2 → 3 attempts total), exponential
  backoff with jitter, only for 429 and pre-send network failures. A 5xx,
  HTTP 408 response, or post-send transport failure is ambiguous/possibly
  billed and is NOT retried. Never for 401/403/other 4xx. Each attempt carries
  the full per-operation timeout, but it always runs inside ONE derived total
  deadline.
- Total deadline (Stage 18 S2.1): a single wall-clock budget bounds the ENTIRE
  local call — client setup, every attempt, all backoff, response-body
  consumption and local parsing. httpx's `timeout` applies per
  connect/read/write/pool operation and does not cap total time, so a slow but
  steady body can evade inactivity timeouts; the adapter therefore enforces
  its own budget. Expiry raises `ProviderTimeoutError` with
  `ambiguous=True`/`retryable=False` because the request may already have
  reached the provider. A local timeout or cancellation never claims the
  provider stopped processing or billing the request.
- Structured output: `json_schema` mode first (when a schema is provided),
  `json_object` fallback + mandatory local parse-and-validate in both cases.
"""

import asyncio
import json
import random
import time
from collections.abc import AsyncIterator
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import httpx

from app.llm.types import (
    BadResponseError,
    LlmChunk,
    LlmConfigurationError,
    LlmError,
    LlmRequest,
    LlmResponse,
    LlmUsage,
    ProviderAuthError,
    ProviderError,
    ProviderTimeoutError,
    RateLimitedError,
    StructuredOutput,
    TransientProviderError,
)
from app.llm.validate import validate_against_schema

_BACKOFF_BASE_S = 0.5
_BACKOFF_CAP_S = 8.0


class SseParser:
    """Incremental Server-Sent Events parser for OpenAI-style streams.

    Handles: lines split across network chunks, multiple events per chunk,
    `data: [DONE]` termination, and truncated streams (flush at EOF raises
    unless a clean terminator was seen).
    """

    def __init__(self) -> None:
        self._buffer = ""
        self._finished = False

    @property
    def finished(self) -> bool:
        return self._finished

    def feed(self, chunk: bytes | str) -> list[str]:
        """Return complete `data:` payloads extracted from this chunk."""
        if isinstance(chunk, bytes):
            chunk = chunk.decode("utf-8", errors="replace")
        self._buffer += chunk
        payloads: list[str] = []
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            line = line.rstrip("\r")
            if not line:
                continue  # event separator / heartbeat
            if line.startswith(":"):
                continue  # SSE comment / keep-alive
            if line.startswith("data:"):
                payload = line[5:].lstrip()
                if payload == "[DONE]":
                    self._finished = True
                    break
                payloads.append(payload)
            # Other SSE fields (event:, id:, retry:) are ignored by design.
        return payloads

    def finish(self) -> None:
        """Call at clean stream end; raises if the stream broke mid-event."""
        if self._buffer.strip() and not self._finished:
            raise ProviderError("Stream ended with an incomplete SSE event.")
        self._buffer = ""


def _extract_delta(payload: dict[str, Any]) -> str:
    try:
        return str(payload["choices"][0]["delta"].get("content") or "")
    except (KeyError, IndexError, TypeError, AttributeError):
        return ""


def _extract_text(payload: Any) -> str:
    if not isinstance(payload, dict) or "choices" not in payload:
        raise BadResponseError("Provider response has no 'choices'.")
    try:
        content = payload["choices"][0]["message"].get("content") or ""
        return content if isinstance(content, str) else json.dumps(content)
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise BadResponseError(f"Response has no usable message content: {exc}") from exc


def _nonnegative_count(value: Any) -> int | None:
    """Parse a provider token count, or None when it is not usable evidence."""
    if value is None or isinstance(value, bool):
        return None
    try:
        count = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    # A JSON float such as 3.5 is not a token count; integer-valued floats are
    # accepted because some compatible gateways serialise counts that way.
    if isinstance(value, (float, Decimal)) and value != count:
        return None
    if count < 0:
        return None
    return count


def _details_count(node: Any, key: str) -> int | None:
    if not isinstance(node, dict):
        return None
    return _nonnegative_count(node.get(key))


def _extract_usage(payload: dict[str, Any], *, openrouter: bool = False) -> LlmUsage:
    usage = payload.get("usage")
    if not isinstance(usage, dict):
        # No usage object at all: reported stays False so the cost path can
        # classify the call as `estimated`/`unknown` rather than pretend 0.
        return LlmUsage()

    # An OpenAI-compatible usage object must carry both token counts. Missing
    # keys are not zero evidence: an empty or total-only object must fall back
    # to the conservative reservation path instead of becoming a confirmed $0.
    if "prompt_tokens" not in usage or "completion_tokens" not in usage:
        return LlmUsage()
    prompt = _nonnegative_count(usage.get("prompt_tokens"))
    completion = _nonnegative_count(usage.get("completion_tokens"))
    if prompt is None or completion is None:
        return LlmUsage()

    expected_total = prompt + completion
    if "total_tokens" in usage:
        total = _nonnegative_count(usage.get("total_tokens"))
        # The OpenAI-compatible contract makes total_tokens the sum of the
        # two counts. A contradictory total is not trustworthy usage evidence;
        # an omitted total remains supported via the computed fallback.
        if total is None or total != expected_total:
            return LlmUsage()
    else:
        total = expected_total

    cost = None
    if openrouter and type(usage.get("cost")) in (str, int, float, Decimal):
        try:
            reported_cost = Decimal(str(usage["cost"]))
            if reported_cost.is_finite() and reported_cost >= 0:
                cost = reported_cost
        except InvalidOperation:
            pass
    return LlmUsage(
        prompt_tokens=prompt,
        completion_tokens=completion,
        total_tokens=total,
        cached_tokens=_details_count(usage.get("prompt_tokens_details"), "cached_tokens"),
        reasoning_tokens=_details_count(usage.get("completion_tokens_details"), "reasoning_tokens"),
        cost_estimate=cost,
        reported=True,
    )


def _error_for_status(status: int) -> LlmError:
    if status in (401, 403):
        return ProviderAuthError(f"Provider rejected server credentials (HTTP {status}).")
    if status == 429:
        return RateLimitedError(f"Provider rate limit (HTTP {status}).")
    if status == 402:
        return ProviderError("The provider requires an available balance.", details={"status": 402})
    if status == 404:
        return ProviderError(
            "The provider could not find the selected model or completion endpoint.",
            details={"status": 404},
        )
    if status == 408:
        # The provider received the request but did not answer in time. It may
        # still have processed (and billed) the call, so this is NOT proof of a
        # safe pre-send failure: hold the outcome ambiguous and never resend.
        error = ProviderError(f"Provider request timeout (HTTP {status}).")
        error.ambiguous = True
        error.retryable = False
        return error
    if 500 <= status <= 599:
        # A server error can be returned after the provider has accepted or
        # billed the request. Treat the outcome as ambiguous and do not resend.
        error = TransientProviderError(f"Provider server error (HTTP {status}).")
        error.ambiguous = True
        error.retryable = False
        return error
    return ProviderError(f"Provider returned HTTP {status}.")


class OpenAICompatProvider:
    name = "openai_compat"

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str = "https://api.openai.com/v1",
        default_model: str = "gpt-4o-mini",
        timeout_s: float = 30.0,
        max_retries: int = 2,
        max_tokens_param: Literal["max_tokens", "max_completion_tokens"] = "max_tokens",
        transport: httpx.AsyncBaseTransport | None = None,
        trust_env: bool = True,
        openrouter_max_price: dict[str, float] | None = None,
    ) -> None:
        if not api_key:
            raise LlmConfigurationError("OpenAICompatProvider requires a non-empty api_key.")
        if max_tokens_param not in ("max_tokens", "max_completion_tokens"):
            raise LlmConfigurationError(f"Unsupported max_tokens_param: {max_tokens_param!r}.")
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._default_model = default_model
        self._timeout_s = timeout_s
        self._max_retries = max(0, max_retries)
        self._max_tokens_param = max_tokens_param
        self._transport = transport
        self._trust_env = trust_env
        self._openrouter_max_price = openrouter_max_price
        # Idempotency-Key is only documented for the official OpenAI endpoint.
        # Sending it to arbitrary compatible gateways is avoided unless opted in.
        self._supports_idempotency = httpx.URL(self._base_url).host == "api.openai.com"

    def _headers(self, request: LlmRequest | None = None) -> dict[str, str]:
        # The single place the key is ever used. Never log this dict.
        headers = {"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"}
        if request is not None and request.idempotency_key and self._supports_idempotency:
            headers["Idempotency-Key"] = request.idempotency_key
        return headers

    def _body(self, request: LlmRequest, *, stream: bool) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": request.model or self._default_model,
            "messages": [m.model_dump() for m in request.messages],
            "stream": stream,
        }
        if stream and self.name in {"openai", "openai_compat", "deepseek"}:
            body["stream_options"] = {"include_usage": True}
        if request.max_tokens is not None:
            # Exactly one spelling: sending both can be rejected by strict
            # servers and would make the wire cap ambiguous.
            body[self._max_tokens_param] = request.max_tokens
        if request.temperature is not None:
            body["temperature"] = request.temperature
        if request.structured is not None:
            body["response_format"] = (
                {"type": "json_object"}
                if self.name == "deepseek" or self.name.startswith("custom-")
                else self._response_format(request.structured)
            )
        if self.name == "deepseek":
            body["thinking"] = {"type": "disabled"}
        if self._openrouter_max_price is not None:
            stage = request.metadata.get("stage")
            if request.structured and stage in {
                "brief_summary", "brief_questions", "brief_finalize", "architect",
                "agent_proposal", "plan_generation", "execution", "review",
            } and body["model"] in (
                "deepseek/deepseek-v4-flash-0731",
                "deepseek/deepseek-v4-flash-20260731",
            ):
                # Request a bounded reasoning share only for analytical first turns.
                share = min(512, (request.max_tokens or 0) // 4)
                analytical = stage in {"plan_generation", "execution", "review"}
                body["reasoning"] = (
                    {"max_tokens": share}
                    if analytical and share >= 128 and not request.metadata.get("recovery")
                    else {"enabled": False}
                )
            body["provider"] = {
                "require_parameters": True,
                "max_price": self._openrouter_max_price,
            }
            body["usage"] = {"include": True}
        return body

    @staticmethod
    def _response_format(structured: StructuredOutput) -> dict[str, Any]:
        if structured.mode == "json_schema" and structured.schema:
            return {
                "type": "json_schema",
                "json_schema": {
                    "name": "result",
                    "strict": structured.strict,
                    "schema": structured.schema,
                },
            }
        return {"type": "json_object"}

    @staticmethod
    def _prepare_structured(text: str, structured: StructuredOutput | None) -> Any:
        if structured is None:
            return None
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise BadResponseError(f"Structured output is not valid JSON: {exc}") from exc
        if structured.schema:
            violations = validate_against_schema(data, structured.schema)
            if violations:
                raise BadResponseError(f"Structured output violates schema: {violations}")
        return data

    @staticmethod
    def _backoff_delay(retry_index: int) -> float:
        # 0.5, 1.0, 2.0 … seconds, capped, plus jitter.
        return min(_BACKOFF_CAP_S, _BACKOFF_BASE_S * (2**retry_index)) + random.uniform(0, 0.25)

    @staticmethod
    def _backoff_budget_s(max_retries: int) -> float:
        """Conservative wall-clock budget for every retry backoff.

        Mirrors `_backoff_delay`'s cap and jitter exactly (jitter is < 0.25),
        so the total deadline below never cuts a retry that the existing
        retry policy is entitled to make.
        """
        return sum(
            min(_BACKOFF_CAP_S, _BACKOFF_BASE_S * (2**retry_index)) + 0.25
            for retry_index in range(max(0, max_retries))
        )

    def _total_deadline_s(self, request: LlmRequest) -> float:
        """Hard wall-clock budget for one complete local provider operation.

        Derived from the SAME inputs the adapter already uses, so it changes no
        retry count, per-attempt timeout or provider parameter. The per-attempt
        timeout follows `request.timeout_s` (executor/API cap) when supplied,
        otherwise the client default; all attempts and their backoff share this
        one budget rather than each resetting it.
        """
        attempt_timeout = request.timeout_s or self._timeout_s
        attempts = self._max_retries + 1
        return max(0.0, attempts * attempt_timeout + self._backoff_budget_s(self._max_retries))

    @staticmethod
    def _deadline_error(deadline_s: float) -> ProviderTimeoutError:
        error = ProviderTimeoutError(
            f"Provider call exceeded its {deadline_s:.2f}s total deadline."
        )
        # The request may have been transmitted (and billed) before the local
        # budget expired. The phase is unknowable here, so fail closed: never
        # retry and never treat this as proof that no charge occurred.
        error.ambiguous = True
        error.retryable = False
        return error

    @staticmethod
    def _remaining_s(deadline_at: float) -> float:
        """Return time left before `deadline_at`, or raise once exhausted."""
        remaining = deadline_at - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        return remaining

    def _classify_transport_error(self, exc: Exception) -> LlmError:
        """Map a transport failure, distinguishing pre-send from post-send.

        A pre-send failure (connect refused, connect timeout, pool timeout)
        proves the request never reached the provider, so it is safe to retry
        and its reservation can be released. A post-send failure (read/write
        error, read timeout) leaves the outcome unknown — possibly billed — so
        it is marked `ambiguous` and is NOT retried (an unsafe retry could
        double-bill), and its reservation is held, never auto-released.
        """
        if isinstance(exc, httpx.TimeoutException):
            error: LlmError = ProviderTimeoutError(
                f"Provider request timed out: {type(exc).__name__}."
            )
            error.ambiguous = not isinstance(exc, (httpx.ConnectTimeout, httpx.PoolTimeout))
        elif isinstance(exc, (httpx.ConnectError, httpx.PoolTimeout)):
            error = TransientProviderError(
                f"Provider unreachable before send: {type(exc).__name__}."
            )
            error.ambiguous = False
        else:
            error = TransientProviderError(f"Provider network failure: {type(exc).__name__}.")
            error.ambiguous = True
        # Never retry an ambiguous (possibly-billed) failure.
        error.retryable = error.retryable and not error.ambiguous
        return error

    async def _single_attempt(
        self, client: httpx.AsyncClient, request: LlmRequest, *, stream: bool
    ) -> httpx.Response:
        url = f"{self._base_url}/chat/completions"
        try:
            outgoing = client.build_request(
                "POST", url, headers=self._headers(request), json=self._body(request, stream=stream)
            )
            response = await client.send(outgoing, stream=stream)
        except asyncio.CancelledError:
            raise
        except (
            httpx.TimeoutException,
            httpx.ConnectError,
            httpx.ReadError,
            httpx.WriteError,
            httpx.PoolTimeout,
            httpx.HTTPError,
        ) as exc:
            raise self._classify_transport_error(exc) from exc
        if 200 <= response.status_code < 300:
            return response
        # Auth + other 4xx are final. 429 is retryable; 408 and 5xx are
        # ambiguous and explicitly marked non-retryable by `_error_for_status`.
        await response.aclose()
        raise _error_for_status(response.status_code)

    async def _with_retries(
        self, client: httpx.AsyncClient, request: LlmRequest, *, stream: bool
    ) -> tuple[httpx.Response, int]:
        """Send with bounded retries. Returns (response, attempts_used)."""
        attempts = self._max_retries + 1
        last_error: LlmError | None = None
        for attempt in range(attempts):
            try:
                return await self._single_attempt(client, request, stream=stream), attempt + 1
            except asyncio.CancelledError:
                raise
            except LlmError as exc:
                last_error = exc
                if not exc.retryable or attempt == attempts - 1:
                    raise
                await asyncio.sleep(self._backoff_delay(attempt))
        assert last_error is not None  # attempts >= 1 always
        raise last_error

    def _client(self, timeout_s: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=self._transport,
            timeout=timeout_s,
            trust_env=self._trust_env,
            follow_redirects=False,
        )

    async def cancelled_receipt(self, generation: str) -> LlmResponse | None:
        """A single read-only lookup on the configured OpenRouter origin."""
        if (
            self._openrouter_max_price is None
            or self._base_url != "https://openrouter.ai/api/v1"
            or not generation.startswith("gen-")
            or len(generation) > 200
        ):
            return None
        try:
            async with asyncio.timeout(4), self._client(3) as client:
                reply = await client.get(
                    self._base_url + "/generation",
                    headers=self._headers(),
                    params={"id": generation},
                )
            if reply.status_code != 200:
                return None
            data = reply.json(parse_float=Decimal)["data"]
            if data["id"] != generation or not (
                data.get("cancelled") is True or data.get("finish_reason") in ("stop", "length")
            ):
                return None
            usage = _extract_usage(
                {"usage": {
                    "prompt_tokens": data["native_tokens_prompt"],
                    "completion_tokens": data["native_tokens_completion"],
                    "cost": data["total_cost"],
                }},
                openrouter=True,
            )
            if not usage.reported or usage.cost_estimate is None:
                return None
            return LlmResponse(
                text="", usage=usage, provider_request_id=generation, model=data["model"],
                metadata={"route": data.get("provider_name")},
            )
        except (TimeoutError, httpx.HTTPError, KeyError, TypeError, ValueError):
            return None

    async def complete(self, request: LlmRequest) -> LlmResponse:
        deadline_s = self._total_deadline_s(request)
        try:
            # ONE budget spans connection setup, every retry, backoff, body
            # read and local parsing. On expiry this cancels the in-flight
            # coroutine; httpx then closes the client/socket in its context
            # managers. Remote provider processing is NOT guaranteed stopped.
            async with asyncio.timeout(deadline_s):
                async with self._client(request.timeout_s or self._timeout_s) as client:
                    response, attempts = await self._with_retries(client, request, stream=False)
                try:
                    payload = response.json(parse_float=Decimal)
                except (json.JSONDecodeError, ValueError) as exc:
                    raise BadResponseError(f"Provider returned non-JSON body: {exc}") from exc
                usage = (
                    _extract_usage(payload, openrouter=self._openrouter_max_price is not None)
                    if isinstance(payload, dict)
                    else LlmUsage()
                )
                request_id = payload.get("id") if isinstance(payload, dict) else None
                receipt = LlmResponse(
                    text="",
                    usage=usage,
                    model=str(payload.get("model", "")) if isinstance(payload, dict) else "",
                    provider_request_id=str(request_id) if request_id else None,
                    attempts=attempts,
                    metadata={"provider": self.name, "route": (
                        payload.get("provider") if isinstance(payload, dict) else None
                    )},
                )
                try:
                    text = _extract_text(payload)
                    reason = payload["choices"][0].get("finish_reason")
                    if request.structured and reason == "length":
                        error = BadResponseError("Structured response truncated at output limit.")
                        error.truncated = True
                        raise error
                    data = self._prepare_structured(text, request.structured)
                except BadResponseError as exc:
                    exc.receipt = receipt
                    raise
                return receipt.model_copy(update={"text": text, "data": data})
        except TimeoutError as exc:
            # `asyncio.timeout` only; external CancelledError propagates
            # unchanged because it is not a TimeoutError.
            raise self._deadline_error(deadline_s) from exc

    async def stream(self, request: LlmRequest) -> AsyncIterator[LlmChunk]:
        deadline_s = self._total_deadline_s(request)
        deadline_at = time.monotonic() + deadline_s
        try:
            async for chunk in self._stream_chunks(request, deadline_at):
                yield chunk
        except TimeoutError as exc:
            raise self._deadline_error(deadline_s) from exc

    async def _stream_chunks(
        self, request: LlmRequest, deadline_at: float
    ) -> AsyncIterator[LlmChunk]:
        # The client MUST stay open for the whole stream: it owns the socket.
        client = self._client(request.timeout_s or self._timeout_s)
        response: httpx.Response | None = None
        try:
            try:
                # Connection + retries share the same budget as every read
                # below; no attempt may reset the deadline.
                async with asyncio.timeout(self._remaining_s(deadline_at)):
                    response, attempts = await self._with_retries(client, request, stream=True)
            except asyncio.CancelledError:
                raise
            parser = SseParser()
            usage = LlmUsage()
            request_id = None
            try:
                # Some compatible servers ignore stream=true. Consume that single
                # response once, without resending or manufacturing deltas.
                if response.headers.get("content-type", "").startswith("application/json"):
                    async with asyncio.timeout(self._remaining_s(deadline_at)):
                        await response.aread()
                    try:
                        payload = response.json(parse_float=Decimal)
                    except ValueError as exc:
                        raise BadResponseError("Invalid completion JSON.") from exc
                    yield LlmChunk(
                        done=True,
                        delta=_extract_text(payload),
                        attempts=attempts,
                        usage=_extract_usage(
                            payload, openrouter=self._openrouter_max_price is not None
                        ),
                        provider_request_id=str(payload.get("id") or "") or None,
                    )
                    return
                chunks = response.aiter_text()
                while True:
                    try:
                        async with asyncio.timeout(self._remaining_s(deadline_at)):
                            chunk = await anext(chunks)
                    except StopAsyncIteration:
                        break
                    for payload_text in parser.feed(chunk):
                        try:
                            payload = json.loads(payload_text, parse_float=Decimal)
                        except json.JSONDecodeError as exc:
                            raise BadResponseError(f"Malformed SSE payload: {exc}") from exc
                        if not isinstance(payload, dict) or "error" in payload:
                            raise BadResponseError("Provider returned an invalid stream event.")
                        if payload.get("id"):
                            request_id = str(payload["id"])
                        if payload.get("usage") is not None:
                            usage = _extract_usage(
                                payload, openrouter=self._openrouter_max_price is not None
                            )
                        delta = _extract_delta(payload)
                        if delta:
                            yield LlmChunk(delta=delta, provider_request_id=request_id)
                    if parser.finished:
                        break
                parser.finish()
                if not parser.finished:
                    raise BadResponseError("Stream ended before DONE.")
            except httpx.HTTPError as exc:
                raise BadResponseError("Provider stream interrupted.") from exc
            except ProviderError as exc:
                exc.ambiguous = True
                raise
            finally:
                await response.aclose()
            yield LlmChunk(
                done=True, usage=usage, attempts=attempts, provider_request_id=request_id
            )
        except asyncio.CancelledError:
            raise
        finally:
            await client.aclose()
