# Demo 0.2 checkpoint manifest

The baseline is local `main` at `0264142`. The account, provider, Business
Brain and runtime checkpoint is already recorded on `feat/demo-0.2` in
`b98544f`. The lists below preserve the original checkpoint inventory. Release
follow-ups cover the Desktop workspace interface, the Windows build output
location, and the owner acceptance instructions.

Desktop runtime hardening covers the Windows profile policy, project-directory identity, and local reconciliation. The accompanying PostgreSQL and Electron harnesses use deterministic model responses and temporary files.

## Runtime and application source

- `backend/app/api/v1/account_access.py`
- `backend/app/api/v1/agents.py`
- `backend/app/api/v1/auth.py`
- `backend/app/api/v1/briefs.py`
- `backend/app/api/v1/executions.py`
- `backend/app/api/v1/providers.py`
- `backend/app/api/v1/router.py`
- `backend/app/api/v1/runtime_delivery.py`
- `backend/app/api/v1/runtime_devices.py`
- `backend/app/api/v1/schemas.py`
- `backend/app/api/v1/writes.py`
- `backend/app/capabilities/engine.py`
- `backend/app/capabilities/registry.py`
- `backend/app/capabilities/runtime.py`
- `backend/app/core/account_email.py`
- `backend/app/core/auth_limits.py`
- `backend/app/core/config.py`
- `backend/app/core/errors.py`
- `backend/app/core/logging.py`
- `backend/app/execution/executor.py`
- `backend/app/execution/scheduler.py`
- `backend/app/execution/worker.py`
- `backend/app/llm/adapters/openai_compat.py`
- `backend/app/llm/base.py`
- `backend/app/llm/connections.py`
- `backend/app/llm/provider_egress.py`
- `backend/app/main.py`
- `backend/app/persistence/engine.py`
- `backend/app/persistence/models/account_challenge.py`
- `backend/app/persistence/models/agent.py`
- `backend/app/persistence/models/business.py`
- `backend/app/persistence/models/provider_connection.py`
- `backend/app/persistence/models/runtime_device.py`
- `backend/app/persistence/models/runtime_operation.py`
- `backend/app/persistence/repositories/concrete.py`
- `desktop/build.cjs`
- `desktop/fluxus.ico`
- `desktop/local-runtime.cjs`
- `desktop/main.cjs`
- `desktop/origin.cjs`
- `desktop/package-lock.json`
- `desktop/package.json`
- `desktop/runtime-device-store.cjs`
- `desktop/workspace-preload.cjs`
- `desktop/workspace-ui.js`
- `desktop/workspace-window.cjs`
- `desktop/workspace.css`
- `desktop/workspace.html`
- `desktop/workspaces.cjs`
- `frontend/app/(app)/brain/page.tsx`
- `frontend/app/(app)/projects/[id]/view.tsx`
- `frontend/app/(app)/projects/new/page.tsx`
- `frontend/app/(app)/settings/page.tsx`
- `frontend/app/account-access/page.tsx`
- `frontend/app/login/page.tsx`
- `frontend/components/system/AccountActions.tsx`
- `frontend/components/system/AuthGate.tsx`
- `frontend/components/system/BrainCreate.tsx`
- `frontend/components/system/BusinessSwitcher.tsx`
- `frontend/components/system/ModelProviders.tsx`
- `frontend/components/system/PlanDriver.tsx`
- `frontend/components/system/ResolvedCapabilities.tsx`
- `frontend/lib/account.ts`
- `frontend/lib/api.ts`
- `frontend/lib/data/seed-northstar.ts`
- `frontend/lib/domain/types.ts`
- `frontend/lib/live/mappers.ts`
- `frontend/lib/store/app.ts`
- `frontend/lib/store/live.ts`
- `frontend/lib/store/writes.ts`

## Migrations

- `backend/alembic/versions/0021_account_challenges.py`
- `backend/alembic/versions/0022_provider_connections.py`
- `backend/alembic/versions/0023_provider_selection.py`
- `backend/alembic/versions/0024_runtime_devices.py`
- `backend/alembic/versions/0025_runtime_operations.py`

## Tests and test harnesses

- `backend/tests/conftest.py`
- `backend/tests/test_auth.py`
- `backend/tests/test_cors.py`
- `backend/tests/test_managed_workforce.py`
- `backend/tests/test_migrations.py`
- `backend/tests/test_provider_egress.py`
- `backend/tests/test_providers.py`
- `backend/tests/test_reads.py`
- `backend/tests/test_runtime_devices.py`
- `backend/tests/test_runtime_workforce.py`
- `backend/tests/test_workforce.py`
- `backend/tests/test_writes.py`
- `desktop/local-runtime.test.cjs`
- `desktop/origin.test.cjs`
- `desktop/runtime-crash.test.cjs`
- `desktop/runtime-electron-acceptance.cjs`
- `desktop/runtime-integration-driver.cjs`
- `desktop/workspace-smoke.cjs`
- `desktop/workspaces.test.cjs`
- `frontend/e2e/live-intake.spec.ts`
- `frontend/e2e/live-workflow.spec.ts`
- `frontend/lib/store/live-agents-brain.test.ts`

## Configuration and documentation

- `deploy/docker-compose.prod.yml`
- `deploy/preflight.ps1`
- `deploy/prod.env.example`
- `desktop/.gitignore`
- `desktop/README.md`
- `docs/contracts/wire-manifest.json`
- `docs/demo-02-provider-acceptance.md`
- `docs/deployment.md`
- `docs/early-access-roadmap.md`
- `docs/demo-02-checkpoint-manifest.md`
- `docs/demo-02-release-notes.md`

## Separate review

- `docs/deployment.md#public-demo-01`
- `frontend/e2e-prod/demo-release.spec.ts`
- `frontend/playwright.prod.config.ts`

The Demo 0.1 public scenario and Playwright configuration on the existing
Demo 0.2 branch match the snapshots on `codex/demo-0.1-release` at `74a0d51`.
The detached deployment heading remains untracked. The main deployment guide
contains material from both releases.

## Exclude from staging

- `artifacts/`, including generated installers, unpacked binaries, Electron snapshots and fixtures, screenshots, provenance output, and the preserved duplicate Brain page.
- Local database contents, build output, dependencies, caches, logs, workspace mappings, browser or Electron profiles, and credential files.

## Secret review

The changed text paths were checked for private-key headers, common API-token formats, inline database credentials and nonempty secret assignments. Matches in `deploy/prod.env.example` and `docs/deployment.md` were placeholders in configuration examples. Generated binaries, profiles and excluded artifacts were outside the text scan. Keep them out of source control.

## Release gates

- Use only the managed workspace under a private local Windows profile. External folders and concurrently writable untrusted workspaces are out of scope.
- Verify the built installer with the intended authorized LIVE origin in a disposable Windows profile. The existing installers predate this change.
- Reconcile an unknown local write before a user retries it. The server retains the original attempt outcome.
