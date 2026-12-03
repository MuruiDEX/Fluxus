---
name: fluxus-backend-api
description: Use when changing FastAPI routes, wire schemas, authorization, persistence, or API synchronization.
---

# Backend Api

## Purpose

Keep server contracts, scope enforcement and durable state aligned with frontend consumers.

## When to use

Apply to request and response models, API routes, database migrations, activity or observability reads and contract changes.

## Repository context

[Application entry](../../../backend/app/main.py) mounts [v1 routes](../../../backend/app/api/v1/router.py). Python dependencies and test configuration live in [pyproject](../../../backend/pyproject.toml). SQLAlchemy persistence and Alembic migrations back the LIVE API.

## Implementation rules

- Follow adjacent route patterns for version checks, errors, session, business membership, role authorization and CSRF on mutations. Enforce scope on every lookup and write, including references and pagination.
- Keep DB changes in the existing migration chain. Prefer additive changes and scope-safe foreign keys and indexes. Check upgrade and downgrade on isolated PostgreSQL when supported.
- Keep wire aliases, enum values and nullability aligned across Pydantic and TypeScript. Regenerate the manifest through the existing generator when the contract changes.
- Persist authoritative state in the existing repositories. Use scoped bounded event reads with safe projections. Clarify event coverage where persistence is best-effort. LIVE API state stays separate from DEMO fixtures.

## Existing components to reuse

Reuse [schemas](../../../backend/app/api/v1/schemas.py), [contract guard](../../../backend/app/core/auth.py), [identity and membership guards](../../../backend/app/core/identity.py), [repositories](../../../backend/app/persistence/repositories), [migrations](../../../backend/alembic/versions), and the [manifest generator](../../../backend/scripts/gen_wire_manifest.py). Consult the [contract](../../contracts/domain-api.md) and [generated manifest](../../contracts/wire-manifest.json).

## Anti-patterns

Hand-edited manifests, client-side RBAC as enforcement, unbounded event reads, and migration tests against a developer or production database.

## Acceptance criteria

Wire checks pass on both sides. Scope bypasses fail, errors follow existing conventions, and consumers can distinguish authoritative state from unavailable data.

## Verification checklist

- [ ] Run affected pytest cases with isolation appropriate to the change.
- [ ] Run [backend wire checks](../../../backend/tests/test_wire_manifest.py), [frontend wire checks](../../../frontend/lib/wire-manifest.test.ts), or [migration cases](../../../backend/tests/test_migrations.py) as applicable.
