"""Structured JSON logging — one line per event, safe to ship to files.

Never log: secrets, API keys, tokens, request bodies with credentials.
Use `logger.bind`-style context via the `extra` mapping instead.
"""

import json
import logging
import sys
from datetime import UTC, datetime


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        trace_id = getattr(record, "trace_id", None)
        if trace_id:
            payload["trace_id"] = trace_id
        context = getattr(record, "context", None)
        if isinstance(context, dict):
            payload["context"] = context
        return json.dumps(payload, ensure_ascii=False)


def _omit_asgi_exception_value(record: logging.LogRecord) -> bool:
    # Uvicorn logs this exception again after Starlette has sent our safe 500.
    if record.exc_info and record.msg == "Exception in ASGI application\n":
        record.exc_info = None
        record.exc_text = None
    return True


def configure_logging(level: str = "INFO") -> None:
    logging.getLogger("uvicorn.error").addFilter(_omit_asgi_exception_value)
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level.upper())


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)
