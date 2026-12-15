"""Usage ledger + budget reservation repositories (Stage 16).

Discipline:
- `UsageRepository.append` is idempotent on `idempotency_key` and exposes NO
  update/delete — the ledger is append-only by construction.
- Both reservation paths take the business row lock; project reservations
  then lock the project. The caller keeps provider I/O outside the transaction.
- `set_status` uses conditional UPDATEs (active → target) so settlement is a
  compare-and-set: exactly one caller settles a reservation.
"""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.persistence.enums import ReservationStatus
from app.persistence.exceptions import new_id, validate_id
from app.persistence.models.agent import Agent
from app.persistence.models.business import Business
from app.persistence.models.usage import BudgetReservation, UsageReconciliation, UsageRecord
from app.persistence.repositories.base import quantize_money
from app.persistence.repositories.concrete import ProjectRepository
from app.persistence.repositories.spend import quantize_spend

_PENDING = (ReservationStatus.ACTIVE.value, ReservationStatus.AMBIGUOUS.value)


class UsageRepository:
    model = UsageRecord

    async def get_by_key(
        self, session: AsyncSession, business_id: str, idempotency_key: str
    ) -> UsageRecord | None:
        res = await session.execute(
            select(UsageRecord).where(
                UsageRecord.business_id == business_id,
                UsageRecord.idempotency_key == idempotency_key,
            )
        )
        return res.scalar_one_or_none()

    async def append(
        self, session: AsyncSession, business_id: str, data: dict[str, Any]
    ) -> UsageRecord:
        """Insert one canonical ledger row; re-appending the same key is a no-op."""
        key = str(data["idempotency_key"])
        existing = await self.get_by_key(session, business_id, key)
        if existing is not None:
            return existing
        payload = dict(data)
        raw_id = payload.get("id")
        payload["id"] = raw_id if raw_id is not None else new_id()
        validate_id(payload["id"])
        if payload.get("cost_amount") is not None:
            payload["cost_amount"] = quantize_money(
                payload["cost_amount"], quantum=Decimal("1e-12")
            )
        payload["business_id"] = business_id
        payload.setdefault("occurred_at", datetime.now(UTC))
        record = UsageRecord(**payload)
        try:
            # Savepoint so a concurrent writer that wins the UNIQUE
            # idempotency_key race doesn't abort the caller's transaction.
            async with session.begin_nested():
                session.add(record)
                await session.flush()
        except IntegrityError:
            existing = await self.get_by_key(session, business_id, key)
            if existing is None:
                raise
            return existing
        return record

    async def list_for_business(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[UsageRecord]:
        stmt = select(UsageRecord).where(UsageRecord.business_id == business_id)
        if project_id is not None:
            stmt = stmt.where(UsageRecord.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(UsageRecord.task_id == task_id)
        stmt = (
            stmt.order_by(UsageRecord.occurred_at.desc(), UsageRecord.id)
            .limit(limit)
            .offset(offset)
        )
        res = await session.execute(stmt)
        return list(res.scalars().all())

    async def list_for_attempt(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        task_id: str,
        attempt_key: str,
    ) -> list[UsageRecord]:
        """All ledger rows for one task attempt, oldest first.

        Manual reconciliation uses this to show the operator the existing
        provider/model evidence for the exact attempt without touching another
        tenant or attempt.
        """
        stmt = (
            select(UsageRecord)
            .where(
                UsageRecord.business_id == business_id,
                UsageRecord.task_id == task_id,
                UsageRecord.attempt_key == attempt_key,
            )
            .order_by(UsageRecord.occurred_at.asc(), UsageRecord.id.asc())
        )
        res = await session.execute(stmt)
        return list(res.scalars().all())

    async def count_for_business(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
    ) -> int:
        stmt = (
            select(func.count())
            .select_from(UsageRecord)
            .where(UsageRecord.business_id == business_id)
        )
        if project_id is not None:
            stmt = stmt.where(UsageRecord.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(UsageRecord.task_id == task_id)
        res = await session.execute(stmt)
        return int(res.scalar_one())

    async def totals_by_status(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
    ) -> dict[str, tuple[Decimal, int]]:
        """`status -> (summed cost, row count)` for the requested scope."""
        stmt = (
            select(
                UsageRecord.usage_status,
                func.coalesce(func.sum(UsageRecord.cost_amount), 0),
                func.count(),
            )
            .where(UsageRecord.business_id == business_id)
            .group_by(UsageRecord.usage_status)
        )
        if project_id is not None:
            stmt = stmt.where(UsageRecord.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(UsageRecord.task_id == task_id)
        rows = (await session.execute(stmt)).all()
        return {str(status): (quantize_spend(total), int(count)) for status, total, count in rows}

    async def totals_by_call_kind(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
    ) -> dict[str, dict[str, tuple[Decimal, int]]]:
        """`call_kind -> status -> (summed cost, row count)` for the scope.

        Rows with a NULL `call_kind` (legacy Stage 16 rows written before the
        column) are grouped under the empty-string key so they are never lost
        from the summary.
        """
        stmt = (
            select(
                func.coalesce(UsageRecord.call_kind, ""),
                UsageRecord.usage_status,
                func.coalesce(func.sum(UsageRecord.cost_amount), 0),
                func.count(),
            )
            .where(UsageRecord.business_id == business_id)
            .group_by(UsageRecord.call_kind, UsageRecord.usage_status)
        )
        if project_id is not None:
            stmt = stmt.where(UsageRecord.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(UsageRecord.task_id == task_id)
        rows = (await session.execute(stmt)).all()
        out: dict[str, dict[str, tuple[Decimal, int]]] = {}
        for kind, status, total, count in rows:
            out.setdefault(str(kind), {})[str(status)] = (quantize_spend(total), int(count))
        return out

    async def taskless_confirmed_total(
        self, session: AsyncSession, business_id: str, project_id: str
    ) -> Decimal:
        """Confirmed project-scoped usage with NO task (Stage 16.1).

        Disjoint from `Task.cost_accrued` (which is confirmed task-linked only),
        so adding this to project spend never double-counts.
        """
        stmt = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business_id,
            UsageRecord.project_id == project_id,
            UsageRecord.task_id.is_(None),
            UsageRecord.usage_status == "confirmed",
        )
        total = (await session.execute(stmt)).scalar_one()
        return quantize_spend(total)

    async def taskless_estimated_total(
        self, session: AsyncSession, business_id: str, project_id: str
    ) -> Decimal:
        """Estimated project-scoped usage with NO task — fail-closed headroom.

        Counted against the budget ceiling (not confirmed spend): an estimated
        task-less call is real exposure whose exact cost is uncertain.
        """
        stmt = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business_id,
            UsageRecord.project_id == project_id,
            UsageRecord.task_id.is_(None),
            UsageRecord.usage_status == "estimated",
        )
        total = (await session.execute(stmt)).scalar_one()
        return quantize_spend(total)

    async def estimated_total(
        self, session: AsyncSession, business_id: str, project_id: str
    ) -> Decimal:
        """All estimated project-scoped exposure, task-linked or task-less.

        Confirmed task-linked cost lives in `Task.cost_accrued`/`ai_spent`, but
        an estimated task-linked row is deliberately excluded from those
        confirmed-only aggregates. It must still consume budget headroom.
        """
        stmt = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business_id,
            UsageRecord.project_id == project_id,
            UsageRecord.usage_status == "estimated",
        )
        total = (await session.execute(stmt)).scalar_one()
        return quantize_spend(total)

    async def unknown_consumed_reservation_total(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
    ) -> Decimal:
        """Consumed holds linked to an `unknown` usage row.

        An unknown row has no dollar cost, but the reservation amount is the
        only auditable exposure left after the provider answered without a
        usable price. It is disjoint from:
        - `estimated` rows (counted by their ledger cost, not their hold), and
        - active/ambiguous holds (counted by `pending_total`).
        """
        stmt = (
            select(func.coalesce(func.sum(BudgetReservation.amount), 0))
            .join(UsageRecord, UsageRecord.id == BudgetReservation.usage_record_id)
            .where(
                BudgetReservation.business_id == business_id,
                BudgetReservation.status == "consumed",
                UsageRecord.business_id == business_id,
                UsageRecord.usage_status == "unknown",
            )
        )
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        total = (await session.execute(stmt)).scalar_one()
        return quantize_spend(total)

    async def confirmed_cost_for_task(
        self, session: AsyncSession, business_id: str, task_id: str
    ) -> Decimal:
        stmt = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business_id,
            UsageRecord.task_id == task_id,
            UsageRecord.usage_status == "confirmed",
        )
        total = (await session.execute(stmt)).scalar_one()
        return quantize_spend(total)

    async def business_usage_totals(
        self, session: AsyncSession, business_id: str
    ) -> tuple[Decimal, Decimal]:
        """`(confirmed, estimated)` spend for ALL usage in the business.

        Business-scoped Team Lead calls must see project-linked spend too: the
        business ceiling is an umbrella over every AI attempt.
        """
        stmt = (
            select(
                UsageRecord.usage_status,
                func.coalesce(func.sum(UsageRecord.cost_amount), 0),
            )
            .where(
                UsageRecord.business_id == business_id,
                UsageRecord.usage_status.in_(("confirmed", "estimated")),
            )
            .group_by(UsageRecord.usage_status)
        )
        rows = (await session.execute(stmt)).all()
        totals = {str(status): quantize_spend(total) for status, total in rows}
        return totals.get("confirmed", Decimal("0")), totals.get("estimated", Decimal("0"))


class BudgetReservationRepository:
    model = BudgetReservation

    async def record_attempt_end(
        self, session: AsyncSession, business_id: str, project_id: str, task_id: str,
        generation: int, end: str, *, reservation_id: str | None = None,
        failure_code: str | None = None,
    ) -> None:
        """Caller owns the successful task fence in this transaction."""
        hold = BudgetReservation
        scope = (
            hold.business_id == business_id, hold.project_id == project_id,
            hold.task_id == task_id, hold.execution_generation == generation,
        )
        if reservation_id is None:
            # Historical recovery may have zero or ambiguous reservation identities.
            ids = (await session.scalars(select(hold.id).where(*scope).limit(2))).all()
            if len(ids) != 1:
                return
            reservation_id = ids[0]
        safe_codes = {
            "provider_error", "provider_timeout", "rate_limited", "provider_auth_error",
            "bad_response", "configuration_error", "missing_deliverable", "validation_failed",
            "workspace_operation_blocked", "workspace_outcome_unknown",
        }
        safe_failure = failure_code if end == "failed" and failure_code in safe_codes else None
        result = await session.execute(
            update(hold).where(*scope, hold.id == reservation_id, hold.attempt_end.is_(None))
            .values(
                failure_code=safe_failure,
                attempt_end=end, attempt_ended_at=func.clock_timestamp(), updated_at=hold.updated_at
            )
        )
        if result.rowcount != 1:
            raise RuntimeError("Attempt ending conflicts with the fenced transition.")

    async def get_by_key(
        self, session: AsyncSession, business_id: str, idempotency_key: str
    ) -> BudgetReservation | None:
        res = await session.execute(
            select(BudgetReservation).where(
                BudgetReservation.business_id == business_id,
                BudgetReservation.idempotency_key == idempotency_key,
            )
        )
        return res.scalar_one_or_none()

    async def get_by_id(
        self, session: AsyncSession, business_id: str, reservation_id: str
    ) -> BudgetReservation | None:
        """Tenant-scoped read, always refreshed from the database.

        Manual reconciliation first inspects the row without a lock to identify
        its task. The refreshed read is also used to diagnose a lost CAS after
        the canonical task → reservation locks have been acquired.
        """
        stmt = (
            select(BudgetReservation)
            .where(
                BudgetReservation.business_id == business_id,
                BudgetReservation.id == reservation_id,
            )
            .execution_options(populate_existing=True)
        )
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    def _ambiguous_task_execution_scope(self):  # type: ignore[no-untyped-def]
        return (
            BudgetReservation.status == ReservationStatus.AMBIGUOUS.value,
            BudgetReservation.task_id.is_not(None),
            BudgetReservation.project_id.is_not(None),
        )

    @staticmethod
    def _generation_match(stmt, execution_generation: int | None):  # type: ignore[no-untyped-def]
        """Exact generation match, including the explicit NULL branch.

        `NULL` is its own scope: it never matches an integer (including zero),
        and an integer never matches a legacy/unknown NULL row.
        """
        if execution_generation is None:
            return stmt.where(BudgetReservation.execution_generation.is_(None))
        return stmt.where(BudgetReservation.execution_generation == execution_generation)

    async def get_ambiguous_task_execution(
        self, session: AsyncSession, business_id: str, reservation_id: str
    ) -> BudgetReservation | None:
        """One ambiguous, task/project-scoped reservation (read only)."""
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
            *self._ambiguous_task_execution_scope(),
        )
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    async def list_ambiguous_task_execution(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[BudgetReservation]:
        """Ambiguous holds that belong to a real task execution.

        Taskless Team Lead/project holds are deliberately excluded: they are out
        of scope for slice 4 and must not appear in this read surface.
        """
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            *self._ambiguous_task_execution_scope(),
        )
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        stmt = (
            stmt.order_by(BudgetReservation.created_at.asc(), BudgetReservation.id.asc())
            .limit(limit)
            .offset(offset)
        )
        res = await session.execute(stmt)
        return list(res.scalars().all())

    async def count_ambiguous_task_execution(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
    ) -> int:
        stmt = (
            select(func.count())
            .select_from(BudgetReservation)
            .where(
                BudgetReservation.business_id == business_id,
                *self._ambiguous_task_execution_scope(),
            )
        )
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        res = await session.execute(stmt)
        return int(res.scalar_one())

    async def lock_ambiguous_task_execution(
        self,
        session: AsyncSession,
        business_id: str,
        reservation_id: str,
        *,
        task_id: str,
        project_id: str,
        attempt_key: str,
        execution_generation: int | None,
    ) -> BudgetReservation | None:
        """Lock the exact ambiguous hold after its task row is already locked.

        The caller MUST acquire the task lock first; this method never locks a
        task. `populate_existing` is mandatory: the pre-lock inspection may have
        loaded the same identity, and a stale status would defeat the CAS.
        """
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
            BudgetReservation.status == ReservationStatus.AMBIGUOUS.value,
            BudgetReservation.task_id == task_id,
            BudgetReservation.project_id == project_id,
            BudgetReservation.attempt_key == attempt_key,
        )
        stmt = self._generation_match(stmt, execution_generation)
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    async def resolve_ambiguous(
        self,
        session: AsyncSession,
        business_id: str,
        reservation_id: str,
        *,
        task_id: str,
        project_id: str,
        attempt_key: str,
        execution_generation: int | None,
        usage_record_id: str,
        reason: str = "manual_provider_charge",
    ) -> bool:
        """CAS `ambiguous → reconciled` on the exact execution scope.

        The predicates — not the preceding read/lock — are authoritative. A
        NULL generation matches only `execution_generation IS NULL`; an integer
        never matches a NULL/legacy row and vice versa. Returns True iff this
        caller applied the transition.
        """
        stmt = update(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
            BudgetReservation.status == ReservationStatus.AMBIGUOUS.value,
            BudgetReservation.task_id == task_id,
            BudgetReservation.project_id == project_id,
            BudgetReservation.attempt_key == attempt_key,
        )
        stmt = self._generation_match(stmt, execution_generation)
        stmt = stmt.values(
            status=ReservationStatus.RECONCILED.value,
            reason=reason,
            usage_record_id=usage_record_id,
        )
        result = await session.execute(stmt)
        await session.flush()
        return (result.rowcount or 0) == 1

    async def resolve_ambiguous_no_charge(
        self,
        session: AsyncSession,
        business_id: str,
        reservation_id: str,
        *,
        task_id: str,
        project_id: str,
        attempt_key: str,
        execution_generation: int | None,
        reason: str = "manual_no_charge",
    ) -> bool:
        """CAS `ambiguous → released` for an explicitly attested no-charge.

        Requires the same exact execution scope as ``resolve_ambiguous`` and,
        additionally, an unlinked hold (``usage_record_id IS NULL``). That
        proves no confirmed ledger row was already attached. The predicates are
        authoritative: a NULL generation matches only NULL, never an integer.
        """
        stmt = update(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
            BudgetReservation.status == ReservationStatus.AMBIGUOUS.value,
            BudgetReservation.task_id == task_id,
            BudgetReservation.project_id == project_id,
            BudgetReservation.attempt_key == attempt_key,
            BudgetReservation.usage_record_id.is_(None),
        )
        stmt = self._generation_match(stmt, execution_generation)
        stmt = stmt.values(
            status=ReservationStatus.RELEASED.value,
            reason=reason,
        )
        result = await session.execute(stmt)
        await session.flush()
        return (result.rowcount or 0) == 1

    async def get_for_task(
        self,
        session: AsyncSession,
        business_id: str,
        task_id: str,
        *,
        execution_generation: int | None = None,
        statuses: tuple[str, ...] | None = None,
    ) -> BudgetReservation | None:
        """Latest reservation for one task, always tenant-scoped.

        `execution_generation` is optional: omitting it keeps legacy/task-less
        lookups working. When supplied, NULL-generation rows never match.

        Ordering is deterministic across attempt keys: `run_seq` is only unique
        per `(business_id, attempt_key)`, so two attempts on one task can tie.
        `created_at DESC, id DESC` gives a stable winner (same-transaction rows
        share `created_at`, hence the id tie-breaker).
        """
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.task_id == task_id,
        )
        if execution_generation is not None:
            stmt = stmt.where(BudgetReservation.execution_generation == execution_generation)
        if statuses is not None:
            stmt = stmt.where(BudgetReservation.status.in_(statuses))
        stmt = stmt.order_by(
            BudgetReservation.created_at.desc(), BudgetReservation.id.desc()
        ).limit(1)
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    async def get_for_settlement(
        self,
        session: AsyncSession,
        business_id: str,
        reservation_id: str,
        *,
        task_id: str | None = None,
        attempt_key: str | None = None,
        execution_generation: int | None = None,
    ) -> BudgetReservation | None:
        """Lock one reservation and prove its full settlement scope.

        Generation-scoped task settlement calls this BEFORE appending a ledger
        row: a worker must never charge another generation's hold, and an
        `ambiguous`/`released` hold must never gain a ledger entry after
        recovery. The `FOR UPDATE` lock serializes this validation against
        recovery's active→ambiguous UPDATE, so the following append + CAS
        observe one stable status.

        With no generation the legacy/Team Lead lookup is unchanged (business
        + id, plus any supplied task/attempt scope). A NULL reservation
        generation never matches a supplied integer, including zero.
        """
        if execution_generation is not None and (task_id is None or attempt_key is None):
            raise ValueError("generation-scoped settlement requires task_id and attempt_key")
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
        )
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        if attempt_key is not None:
            stmt = stmt.where(BudgetReservation.attempt_key == attempt_key)
        if execution_generation is not None:
            stmt = stmt.where(BudgetReservation.execution_generation == execution_generation)
        # Always refresh the locked row: session identity maps may carry a stale
        # status from the claiming transaction (`expire_on_commit=False`). The
        # settlement decision must observe the committed state under this lock,
        # exactly like the manual-reconciliation lock does.
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    async def pending_total(
        self, session: AsyncSession, business_id: str, project_id: str
    ) -> Decimal:
        """Sum of active + ambiguous reservations — the reserved-but-unsettled live exposure."""
        stmt = select(func.coalesce(func.sum(BudgetReservation.amount), 0)).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.project_id == project_id,
            BudgetReservation.status.in_(_PENDING),
        )
        total = (await session.execute(stmt)).scalar_one()
        return Decimal(str(total))

    async def business_pending_total(self, session: AsyncSession, business_id: str) -> Decimal:
        """Active + ambiguous exposure across the whole business.

        This includes project-scoped reservations: the business ceiling is an
        umbrella over all AI attempts, not just business-scoped ones.
        """
        stmt = select(func.coalesce(func.sum(BudgetReservation.amount), 0)).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.status.in_(_PENDING),
        )
        total = (await session.execute(stmt)).scalar_one()
        return Decimal(str(total))

    async def _supersede_attempt(
        self, session: AsyncSession, business_id: str, attempt_key: str
    ) -> None:
        # A prior run of the SAME attempt that never settled (e.g. the process
        # crashed mid-call) may have reached the provider. Converting its
        # `active` reservation to `ambiguous` is fail-closed: the exposure
        # keeps counting, and it is never auto-released. (Different attempt
        # keys - i.e. genuine retries - keep their own reservations.)
        await session.execute(
            update(BudgetReservation)
            .where(
                BudgetReservation.business_id == business_id,
                BudgetReservation.attempt_key == attempt_key,
                BudgetReservation.status == ReservationStatus.ACTIVE.value,
            )
            .values(
                status=ReservationStatus.AMBIGUOUS.value,
                reason="superseded_attempt",
            )
        )

    async def _next_run_seq(self, session: AsyncSession, business_id: str, attempt_key: str) -> int:
        last_seq = (
            await session.execute(
                select(func.coalesce(func.max(BudgetReservation.run_seq), 0)).where(
                    BudgetReservation.business_id == business_id,
                    BudgetReservation.attempt_key == attempt_key,
                )
            )
        ).scalar_one()
        return int(last_seq) + 1

    async def lock_business(self, session: AsyncSession, business_id: str) -> Business | None:
        stmt = (
            select(Business)
            .where(Business.id == business_id)
            # NO KEY UPDATE serializes admissions and budget edits while allowing
            # foreign-key checks on usage rows being written by settlement.
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        return (await session.execute(stmt)).scalar_one_or_none()

    async def _fits_business_budget(
        self, session: AsyncSession, business: Business, amount: Decimal
    ) -> bool:
        budget = business.ai_budget or Decimal("0")
        if budget <= 0:
            return True

        # Use one statement snapshot: settlement can move a hold into the
        # ledger while admission holds the business row lock.
        ledger = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business.id,
            UsageRecord.usage_status.in_(("confirmed", "estimated")),
        )
        pending = select(func.coalesce(func.sum(BudgetReservation.amount), 0)).where(
            BudgetReservation.business_id == business.id,
            BudgetReservation.status.in_(_PENDING),
        )
        unknown = (
            select(func.coalesce(func.sum(BudgetReservation.amount), 0))
            .join(UsageRecord, UsageRecord.id == BudgetReservation.usage_record_id)
            .where(
                BudgetReservation.business_id == business.id,
                BudgetReservation.status == "consumed",
                UsageRecord.business_id == business.id,
                UsageRecord.usage_status == "unknown",
            )
        )
        exposure = ledger.scalar_subquery() + pending.scalar_subquery() + unknown.scalar_subquery()
        committed = (await session.execute(select(exposure))).scalar_one()
        return committed + amount <= budget

    async def agent_exposure(
        self, session: AsyncSession, business_id: str, agent_id: str
    ) -> tuple[Decimal, Decimal, Decimal]:
        """Read the agent ledger and unsettled exposure in one settlement snapshot."""
        ledger = select(func.coalesce(func.sum(UsageRecord.cost_amount), 0)).where(
            UsageRecord.business_id == business_id, UsageRecord.agent_id == agent_id,
        )
        holds = select(func.coalesce(func.sum(BudgetReservation.amount), 0)).where(
            BudgetReservation.business_id == business_id, BudgetReservation.agent_id == agent_id,
        )
        unknown_usage = select(UsageRecord.id).where(
            UsageRecord.business_id == business_id, UsageRecord.usage_status == "unknown",
        )
        exposure = holds.where(or_(
            BudgetReservation.status.in_(_PENDING),
            (BudgetReservation.status == "consumed")
            & BudgetReservation.usage_record_id.in_(unknown_usage),
        ))
        return tuple((await session.execute(select(
            ledger.where(UsageRecord.usage_status == "confirmed").scalar_subquery(),
            ledger.where(UsageRecord.usage_status == "estimated").scalar_subquery(),
            exposure.scalar_subquery(),
        ))).one())

    async def reserve(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str,
        task_id: str | None = None,
        agent: Agent | None = None,
        attempt: int = 0,
        attempt_key: str,
        amount: Decimal,
        currency: str = "USD",
        mode: str = "guaranteed",
        execution_generation: int | None = None,
    ) -> BudgetReservation | None:
        """Reserve against the project and business AI budgets atomically.

        Locks the business before the project, sums confirmed spend + estimated exposure +
        consumed unknown-price holds + pending reservations, and inserts an
        `active` reservation iff the budget ceiling still holds. Returns None
        when the reservation
        would breach the ceiling (caller aborts the whole surrounding
        transaction, including any task claim). A `budget`/`ai_budget` of 0 or
        NULL means "no limit": still reserve, so exposure stays visible, but
        never block.

        `task_id` is optional (Stage 16.1): Team Lead calls may be project-scoped
        without a task. Still requires a `project_id` (there is no budget to
        reserve against without a project).
        """
        amount = quantize_money(amount)
        business = await self.lock_business(session, business_id)
        if business is None:
            return None
        project = await ProjectRepository().lock_for_update(session, business_id, project_id)
        if project is None:
            return None
        if not await self._fits_business_budget(session, business, amount):
            return None
        if agent is not None:
            if agent.business_id != business_id or task_id is None:
                raise ValueError("Agent reservation must match the task business scope.")
            if agent.ai_budget is not None and (
                mode != "guaranteed"
                or sum(await self.agent_exposure(session, business_id, agent.id), Decimal(0))
                + amount > agent.ai_budget
            ):
                return None
        await self._supersede_attempt(session, business_id, attempt_key)
        budget = project.ai_budget if project.ai_budget is not None else Decimal("0")
        if budget > 0:
            pending = await self.pending_total(session, business_id, project_id)
            usage_repo = UsageRepository()
            # Estimated task-linked and task-less rows are real exposure not
            # captured by ai_spent (which counts confirmed only). A consumed
            # hold linked to an `unknown` row also remains counted: otherwise
            # the provider's unpriced call would vanish from the ceiling.
            estimated = await usage_repo.estimated_total(session, business_id, project_id)
            unknown_holds = await usage_repo.unknown_consumed_reservation_total(
                session, business_id, project_id=project_id
            )
            committed = Decimal(str(project.ai_spent or 0)) + estimated + unknown_holds + pending
            if committed + amount > budget:
                return None
        run_seq = await self._next_run_seq(session, business_id, attempt_key)
        reservation = BudgetReservation(
            id=new_id(),
            business_id=business_id,
            project_id=project_id,
            task_id=task_id,
            agent_id=agent.id if agent is not None else None,
            attempt=attempt,
            attempt_key=attempt_key,
            run_seq=run_seq,
            amount=amount,
            currency=currency,
            status=ReservationStatus.ACTIVE.value,
            mode=mode,
            execution_generation=execution_generation,
            idempotency_key=f"reserve:{attempt_key}:{run_seq}",
        )
        session.add(reservation)
        await session.flush()
        return reservation

    async def reserve_business(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        attempt: int = 0,
        attempt_key: str,
        amount: Decimal,
        currency: str = "USD",
        mode: str = "guaranteed",
        execution_generation: int | None = None,
    ) -> BudgetReservation | None:
        """Reserve against the business ceiling for a business-scoped call.

        Shares the business row lock with project-scoped admissions.
        The ceiling counts ALL business usage (project-linked and
        business-scoped confirmed + estimated rows), consumed holds linked to
        unknown-price rows, plus every active/ambiguous reservation, because
        the business budget is an umbrella over all AI attempts.

        A NULL/zero business budget means "no limit": callers still create a
        zero-amount `best_effort` hold so the attempt stays visible, but the
        ceiling is never checked and nothing is blocked. Such a hold identifies
        the attempt; it does not reserve money or represent financial exposure.
        """
        amount = quantize_money(amount)
        business = await self.lock_business(session, business_id)
        if business is None or not await self._fits_business_budget(session, business, amount):
            return None
        await self._supersede_attempt(session, business_id, attempt_key)
        run_seq = await self._next_run_seq(session, business_id, attempt_key)
        reservation = BudgetReservation(
            id=new_id(),
            business_id=business_id,
            project_id=None,
            task_id=None,
            attempt=attempt,
            attempt_key=attempt_key,
            run_seq=run_seq,
            amount=amount,
            currency=currency,
            status=ReservationStatus.ACTIVE.value,
            mode=mode,
            execution_generation=execution_generation,
            idempotency_key=f"reserve:{attempt_key}:{run_seq}",
        )
        session.add(reservation)
        await session.flush()
        return reservation

    async def set_status(
        self,
        session: AsyncSession,
        business_id: str,
        reservation_id: str,
        *,
        from_statuses: tuple[str, ...],
        to_status: str,
        reason: str = "",
        usage_record_id: str | None = None,
        task_id: str | None = None,
        attempt_key: str | None = None,
        execution_generation: int | None = None,
    ) -> bool:
        """Atomic compare-and-set on the reservation. Returns True iff applied.

        `task_id`/`attempt_key` add optional execution scope to the CAS so a
        settlement can only ever touch the reservation belonging to that exact
        attempt. Omit them for legacy/Team Lead callers whose lookup is already
        uniquely addressed by `reservation_id`.

        `execution_generation` adds the ownership-generation fence (Stage 18
        S2.2.4.5). It requires the task/attempt scope as well, and matches only
        that exact integer: a NULL generation (legacy/Team Lead) never matches,
        including when zero is supplied. Omitting it preserves legacy behavior.
        """
        if execution_generation is not None and (task_id is None or attempt_key is None):
            raise ValueError("generation-scoped settlement requires task_id and attempt_key")
        values: dict[str, Any] = {"status": to_status, "reason": reason}
        if usage_record_id is not None:
            values["usage_record_id"] = usage_record_id
        stmt = update(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.id == reservation_id,
            BudgetReservation.status.in_(from_statuses),
        )
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        if attempt_key is not None:
            stmt = stmt.where(BudgetReservation.attempt_key == attempt_key)
        if execution_generation is not None:
            stmt = stmt.where(BudgetReservation.execution_generation == execution_generation)
        stmt = stmt.values(**values)
        result = await session.execute(stmt)
        await session.flush()
        return (result.rowcount or 0) == 1

    async def mark_active_ambiguous(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        reason: str = "recovery_stale",
        task_id: str | None = None,
        project_id: str | None = None,
        attempt_key: str | None = None,
        before_execution_generation: int | None = None,
    ) -> int:
        """Convert crashed `active` holds to `ambiguous` (fail-closed).

        A run that never settled may have reached the provider, so its hold is
        NEVER released — it keeps counting against the budget until an operator
        reconciles it. Scope by any combination of task/project/attempt; with no
        scope this would match every active hold, so callers must pass one
        (enforced by the tests, not the DB).

        `before_execution_generation` is the lease-takeover fence (Stage 18
        S2.2.4.5): it additionally matches only rows whose generation is NULL
        (legacy/unknown) or strictly older than the new generation. Rows from
        the new or a future generation are excluded. NULL is included
        explicitly as legacy — it is never treated as generation zero.
        """
        stmt = (
            update(BudgetReservation)
            .where(
                BudgetReservation.business_id == business_id,
                BudgetReservation.status == ReservationStatus.ACTIVE.value,
            )
            .values(status=ReservationStatus.AMBIGUOUS.value, reason=reason)
        )
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        if attempt_key is not None:
            stmt = stmt.where(BudgetReservation.attempt_key == attempt_key)
        if before_execution_generation is not None:
            stmt = stmt.where(
                or_(
                    BudgetReservation.execution_generation.is_(None),
                    BudgetReservation.execution_generation < before_execution_generation,
                )
            )
        result = await session.execute(stmt)
        await session.flush()
        return int(result.rowcount or 0)

    async def mark_task_active_ambiguous(
        self,
        session: AsyncSession,
        business_id: str,
        task_id: str,
        reason: str = "recovery_stale",
        *,
        before_execution_generation: int | None = None,
    ) -> int:
        """Task-scoped convenience wrapper (Stage 16 recovery)."""
        return await self.mark_active_ambiguous(
            session,
            business_id,
            reason=reason,
            task_id=task_id,
            before_execution_generation=before_execution_generation,
        )

    async def list_pending(
        self, session: AsyncSession, business_id: str, *, project_id: str | None = None
    ) -> list[BudgetReservation]:
        stmt = select(BudgetReservation).where(
            BudgetReservation.business_id == business_id,
            BudgetReservation.status.in_(_PENDING),
        )
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        res = await session.execute(stmt.order_by(BudgetReservation.id))
        return list(res.scalars().all())

    async def status_totals(
        self,
        session: AsyncSession,
        business_id: str,
        *,
        project_id: str | None = None,
        task_id: str | None = None,
    ) -> dict[str, Decimal]:
        stmt = select(
            BudgetReservation.status, func.coalesce(func.sum(BudgetReservation.amount), 0)
        ).where(BudgetReservation.business_id == business_id)
        if project_id is not None:
            stmt = stmt.where(BudgetReservation.project_id == project_id)
        if task_id is not None:
            stmt = stmt.where(BudgetReservation.task_id == task_id)
        stmt = stmt.group_by(BudgetReservation.status)
        rows = (await session.execute(stmt)).all()
        return {str(status): Decimal(str(total)) for status, total in rows}


class UsageReconciliationRepository:
    """Append-only audit rows for manual ambiguous-reservation reconciliation."""

    model = UsageReconciliation

    async def get_by_reservation(
        self, session: AsyncSession, business_id: str, reservation_id: str
    ) -> UsageReconciliation | None:
        stmt = select(UsageReconciliation).where(
            UsageReconciliation.business_id == business_id,
            UsageReconciliation.reservation_id == reservation_id,
        )
        res = await session.execute(stmt)
        return res.scalar_one_or_none()

    async def create(
        self, session: AsyncSession, business_id: str, data: dict[str, Any]
    ) -> UsageReconciliation:
        payload = dict(data)
        raw_id = payload.get("id")
        payload["id"] = raw_id if raw_id is not None else new_id()
        validate_id(payload["id"])
        if payload.get("amount") is not None:
            payload["amount"] = quantize_money(payload["amount"], quantum=Decimal("1e-12"))
        payload["business_id"] = business_id
        row = UsageReconciliation(**payload)
        session.add(row)
        await session.flush()
        return row
