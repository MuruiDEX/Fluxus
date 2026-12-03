---
name: fluxus-testing
description: Writes and runs Fluxus tests across pytest, real PostgreSQL, and the Vitest/Testing Library frontend. Use when adding a feature, fixing a bug, changing behavior, or deciding which verification gate to run.
---

# Fluxus Testing

Test behavior at the boundary. Prefer a real database and a real render over mocks that prove nothing.

## Backend (pytest)

- Tests live in `backend/tests/`, fixtures in `conftest.py`, builders in `factories.py`.
- Use the real PostgreSQL test instance via `--pg-base-url`; never SQLite.
- Name tests by behavior: `test_rejects_cross_business_read`, not `test_route_2`.
- Arrange–act–assert; one behavior per test.
- Assert the response, the persisted row, and the authorization outcome where relevant.
- Freeze or inject time; never depend on wall-clock ordering.
- Clean state per test; no order dependence.
- Mock only external providers and the network, never the repository under test.

Cover, for every mutating path:

1. Happy path.
2. Missing/invalid input.
3. Unauthenticated and wrong-business access.
4. Idempotency or duplicate handling.
5. Failure leaves no partial write.

## Frontend (Vitest)

- Tests live beside the component or in the existing test folders.
- Query by role and accessible name; avoid brittle CSS selectors.
- Test user-visible behavior and states: loading, empty, error, success.
- Mock network at the boundary, not the component's own hooks.
- No snapshot-only tests for interactive UI.
- Every new page/component needs at least one state test.

## Gates

```powershell
# focused
py -3 -m pytest backend/tests/test_<area>.py -q

# backend full
py -3 -m pytest --pg-base-url "postgresql://muse@127.0.0.1:55434" -q
ruff check backend
ruff format --check backend

# frontend
npm run test -- --run
npm run typecheck
npm run lint
npm run build:demo
```

Run the focused test while iterating. Run the full gate once after the last edit. Report the exact command and result.

## Rules

- A bug fix starts with a failing test that reproduces it.
- Do not weaken an assertion to make a test pass.
- Do not delete a test because it is inconvenient; fix the behavior or explain why the test is obsolete.
- A skipped test is a known risk; state it in the report.
