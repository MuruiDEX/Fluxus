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

## Mandatory skill workflow

Before each task, read applicable AGENTS.md files and discover global, plugin and repository skills by description. Read project memory once per session. Load and follow the matching SKILL.md instructions before work. Start with one primary skill and add only distinct relevant workflows. Reuse unchanged instructions within the session. If unavailable, report the gap and use the closest supported workflow.

| Task | Required when available |
| --- | --- |
| Architecture or dependency impact | Use Graphify when connected, architecture guidance and `context-engineering`. Otherwise trace targeted references locally. |
| Bugs | `systematic-debugging` and `test-driven-development`. Reproduce and add a failing regression before fixing the cause. |
| Backend/API | `fluxus-backend`, `fluxus-agent-architecture`, `fluxus-testing` |
| Schema, queries or indexes | `fluxus-database`, `security-and-hardening` |
| Security-sensitive work | `security-and-hardening` |
| Capabilities, approvals, execution or AI agents | `fluxus-agent-architecture`, plus `prompt-engineering` for AI agents |
| Frontend and UX | `fluxus-design`, `frontend-design` for polish, `product-acceptance` for UX. Keep `emil-design-eng` for general polish only. |
| TypeScript types or type errors | `typescript-strict` |
| Performance | `efficient-coding`, `token-efficiency` |
| Refactoring | `code-simplification`, `ponytail` |
| Testing or behavior changes | `fluxus-testing`, `test-driven-development` |
| Final verification | `verification-before-completion`, `product-acceptance` |

Use the simplest reliable change, targeted context and RTK or filtered output. Avoid redundant scans, model calls and subagents. Preserve durable decisions and verified checkpoints without secrets. Never weaken checks. Finish with the skills actually applied, their effect, fresh verification evidence and remaining limitations.

## Working rules

- Smallest correct diff; no drive-by refactors or dependency upgrades.
- Read `frontend/AGENTS.md` and the relevant guide in `frontend/node_modules/next/dist/docs/` before frontend work.
- Do not run `git reset`, force push, merge, or rebase. Do not commit or push without instruction.
- Do not run `npm audit fix --force`.
