"""Collect safe execution facts and persist them independently of settlement."""

import asyncio
import hashlib
import json
import re
from datetime import UTC, datetime, timedelta

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.logging import get_logger
from app.persistence.models.execution_event import ExecutionEvent

log = get_logger(__name__)
_PROVIDERS = frozenset({"mock", "openai_compat"})
# Use the configured model identifier, never a value echoed by the provider.
# Unknown/private deployment aliases can be represented by the provider alone.
_MODEL_ID = re.compile(r"(?:mock|(?:gpt-|o[134]-|claude-|gemini-)[a-zA-Z0-9.-]+)")


class ExecutionJournal:
    def __init__(self, business_id: str, project_id: str, task_id: str) -> None:
        self._scope = (business_id, project_id, task_id)
        self._factory: async_sessionmaker[AsyncSession] | None = None
        self._rows: list[dict] = []
        self._agent: str | None = None
        self._generation = 0

    def claim(
        self, factory: async_sessionmaker[AsyncSession], agent_id: str, generation: int
    ) -> None:
        self._factory = factory
        self._agent = agent_id
        self._generation = generation
        self.add("task_assignment", "assigned", recipient_agent_id=agent_id)

    def add(
        self,
        kind: str,
        status: str,
        *,
        call_index: int | None = None,
        tool_name: str | None = None,
        related_task_id: str | None = None,
        recipient_agent_id: str | None = None,
        approval_id: str | None = None,
        provider: str | None = None,
        model: str | None = None,
    ) -> int:
        """Accept only typed, already-resolved fields from trusted call sites."""
        sequence = len(self._rows) + 1
        business_id, project_id, task_id = self._scope
        key = json.dumps([*self._scope, self._generation, sequence], separators=(",", ":"))
        occurred_at = datetime.now(UTC)
        if self._rows:
            occurred_at = max(
                occurred_at, self._rows[-1]["occurred_at"] + timedelta(microseconds=1)
            )
        self._rows.append(
            {
                "id": "evt_" + hashlib.sha256(key.encode()).hexdigest(),
                "business_id": business_id,
                "project_id": project_id,
                "task_id": task_id,
                "generation": self._generation,
                "sequence": sequence,
                "occurred_at": occurred_at,
                "actor_agent_id": None if kind == "task_assignment" else self._agent,
                "recipient_agent_id": recipient_agent_id,
                "related_task_id": related_task_id,
                "approval_id": approval_id,
                "kind": kind,
                "status": status,
                "call_index": sequence if kind == "tool_invocation" else call_index,
                "tool_name": tool_name,
                "provider": provider if provider in _PROVIDERS else None,
                "model": model
                if model and len(model) <= 128 and _MODEL_ID.fullmatch(model)
                else None,
            }
        )
        return sequence

    async def persist(self) -> None:
        if self._factory is None or not self._rows:
            return
        try:
            # A single bounded write after execution. Logging failures without
            # SQL parameters keeps metadata out of operational logs as well.
            async with asyncio.timeout(1), self._factory.begin() as session:
                statement = insert(ExecutionEvent).values(self._rows)
                await session.execute(statement.on_conflict_do_nothing(index_elements=["id"]))
        except Exception:
            log.warning("execution observability batch was not recorded")
