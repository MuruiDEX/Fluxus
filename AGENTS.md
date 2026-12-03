# Fluxus

Multi-tenant AI business workspace: FastAPI + SQLAlchemy + PostgreSQL backend, Next.js 16 + React 19 frontend.

## Commands

- Backend tests: `py -3 -m pytest --pg-base-url "postgresql://muse@127.0.0.1:55434" -q`
- Backend lint: `ruff check backend` and `ruff format --check backend`
- Frontend from repo root: `npm run typecheck`, `npm run lint`, `npm run test`
- Frontend build/demo: `npm --prefix frontend run build:demo`
- Run the focused test while iterating; the full gate once after the last edit.

## Invariants

- Every business-owned read/write filters `business_id`; missing scope fails closed.
- Capabilities never perform external writes. A write creates a pending approval plus an encrypted action; the side effect runs only after human approval.
- Execution is idempotent and fenced. Ambiguous sends are recorded `unknown` and never auto-retried.
- Tokens, PKCE verifiers, and action payloads are encrypted at rest. Never log secrets.
- Owner-only connect/disconnect for integrations. Provider misconfiguration returns `not_configured`.
- Preserve `.cloud-attachments/` and existing docs unless the task explicitly changes them.

## Layout

- `backend/app/api/v1` — HTTP boundary.
- `backend/app/capabilities` — protocol, registry, engine, builtins.
- `backend/app/persistence` — engine, session, models, repositories.
- `backend/app/integrations`, `execution`, `llm`, `usage` — domain services.
- `backend/alembic/versions` — migrations; never edit an applied revision.
- `frontend/app`, `frontend/components`, `frontend/lib`.

## Skills

- Backend/API change: `fluxus-backend` + `fluxus-testing`.
- Schema, query, or index: `fluxus-database`.
- Capability, approval, or execution: `fluxus-agent-architecture`.
- Fluxus UI: `fluxus-design`; use `frontend-design`/`emil-design-eng` only for general polish.
- TypeScript types or type errors: `typescript-strict`.
- Security-sensitive change: `security-and-hardening`.
- Any bug: `systematic-debugging`. Before done: `verification-before-completion`.

## Working rules

- Smallest correct diff; no drive-by refactors or dependency upgrades.
- Read `frontend/AGENTS.md` and the relevant guide in `frontend/node_modules/next/dist/docs/` before frontend work.
- Do not run `git reset`, force push, merge, or rebase. Do not commit or push without instruction.
- Do not run `npm audit fix --force`.
