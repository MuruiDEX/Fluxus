---
name: fluxus-backend
description: Builds Fluxus backend features in FastAPI, SQLAlchemy, Pydantic v2, and Alembic. Use when adding or changing API routes, services, persistence models, schemas, migrations, or capability handlers under backend/app.
---

# Fluxus Backend

Thin routers, explicit services, scoped persistence. Every change is business-scoped and testable.

## Layout

- `app/api/v1/*.py` — HTTP boundary: parse, authorize, call a service, map errors.
- `app/api/v1/schemas.py` — request/response models. Pydantic v2, `model_config = ConfigDict(...)`.
- `app/capabilities/` — capability protocol, registry, engine, builtins.
- `app/persistence/` — engine, session, models, repositories.
- `app/execution/`, `app/llm/`, `app/integrations/`, `app/usage/` — domain services.
- `alembic/versions/` — migrations.

Routers do not contain business rules. Services do not build HTTP responses.

## API rules

- Every mutating route requires an authenticated principal and an explicit business scope.
- Resolve the business from the session or path, then verify membership/ownership before any read or write.
- Return 404 (not 403) for resources outside the caller's business.
- Use the shared error envelope; do not leak stack traces or provider messages.
- Validate input at the schema boundary, not deep in services.
- Paginate lists; never return unbounded collections.
- New endpoints need a contract test and an authz test.

## SQLAlchemy rules

- One session per request; commit at the service boundary, roll back on exception.
- Use `select()` with explicit columns when the whole row is not needed.
- Always include `business_id` in filters for business-owned tables.
- Avoid lazy loading in loops; use `selectinload`/`joinedload` or a second query.
- Do not build SQL with f-strings. Use bound parameters.
- Keep model changes backward compatible for one release when data exists.

## Migrations

- Generate with Alembic, then review by hand.
- Never edit an applied migration; add a new revision.
- Add indexes and constraints in the same revision as the column when safe.
- Test upgrade and downgrade against the test Postgres.
- Destructive changes need a backfill plan and a separate deploy step.

## Errors and transactions

- Wrap multi-row writes in one transaction.
- Map domain exceptions to HTTP codes in one place.
- Fail closed: missing config, tenant, or permission denies the action.
- Log identifiers, not payloads or secrets.

## Verification

```powershell
py -3 -m pytest backend/tests/test_<area>.py -q
py -3 -m pytest --pg-base-url "postgresql://muse@127.0.0.1:55434" -q
ruff check backend
ruff format --check backend
```

Run the focused test first, the full gate once at the end.
