---
name: fluxus-database
description: Designs and reviews Fluxus PostgreSQL schema, queries, indexes, and migrations with strict business scoping. Use when adding tables or columns, writing non-trivial queries, diagnosing slow endpoints, or planning a data migration.
---

# Fluxus Database

PostgreSQL is the source of truth. Tenancy and correctness beat clever queries.

## Schema conventions

- UUID primary keys; `timestamptz` for time; `numeric` for money, never floats.
- Every business-owned table carries `business_id` with an FK and an index.
- Enforce invariants in the database: `NOT NULL`, `UNIQUE`, `CHECK`, FKs.
- Use `JSONB` only for genuinely schemaless payloads; index it deliberately.
- Soft-delete only when history matters; otherwise delete.
- Name constraints and indexes explicitly so migrations are reviewable.

## Query rules

- Every business-owned query filters `business_id` first.
- Select only needed columns; avoid `SELECT *` in hot paths.
- Avoid N+1: batch with `IN`, `selectinload`, or a join.
- Use keyset pagination for large or live lists; offset pagination only for small sets.
- No string-built SQL. Parameterize everything.
- Cap result sets even for internal endpoints.

## Indexing

Add an index when a query pattern is real, not speculative:

- FK columns used for scoping and joins.
- Composite `(business_id, created_at)` for tenant timelines.
- Partial indexes for sparse flags (`WHERE status = 'pending'`).
- Unique indexes for idempotency keys.

Check with `EXPLAIN (ANALYZE, BUFFERS)` before and after. Remove indexes that no query uses.

## Migrations

- One logical change per revision.
- Add column nullable or with a safe default; backfill; then enforce `NOT NULL`.
- Create indexes concurrently on large live tables when supported.
- Never rewrite an applied migration.
- Test upgrade on a copy of realistic data.
- Keep a rollback path or an explicit "irreversible" note.

## Test database

```powershell
py -3 -m pytest --pg-base-url "postgresql://muse@127.0.0.1:55434" -q
```

Tests use real Postgres, not SQLite. Assert constraints and scoping, not just happy paths.

## Review checklist

- [ ] `business_id` present, indexed, and filtered in every access path.
- [ ] Constraints express the invariant.
- [ ] Migration is reversible or documented as irreversible.
- [ ] Query plan checked for new hot paths.
- [ ] No unbounded list, no N+1, no raw SQL string building.
- [ ] Money and timestamps use the right types.
