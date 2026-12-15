# Deployment — MUSE SPARK / AI Business Office

Reproducible deployment from a clean machine to a running, verified system.
Every command below matches the real code — no invented flags, no placeholders
(except secrets, which are never committed and never printed).

Bare-process local runs are loopback-first: backend binds `127.0.0.1` and
the frontend talks to it same-site. In the production Compose topology the
backend listens on `0.0.0.0` **inside its container only** (no published
port); Caddy reaches it over the internal Docker network. Public traffic
must terminate TLS at Caddy or another proxy (see §9 and §14).

## 1. Requirements

- Python 3.12+ (`python --version`).h
- Node.js 20+, npm 10+ (`node --version`, `npm --version`).
- PostgreSQL 16 — Docker (compose file in `backend/`) or a managed instance
  reachable over the network. DB-backed tests require an explicit isolated
  `--pg-base-url`; protected ports `5432`, `5433` and `55433` are rejected,
  and omitting the flag fails closed.
- Docker 29+ with the daemon running, only if using the bundled databases.
- Local backend tests use the opt-in `postgres-test-isolated` Compose service
  on `127.0.0.1:55434`; DB-backed tests are destructive and require an
  explicit `--pg-base-url`. Never use the dev/protected ports `5432`,
  `5433` or `55433` for test overrides. `55434` is not in the protected set,
  but that alone does not make it safe: it is accepted only if the numeric
  loopback host, the explicit port and the fixed test database names all
  validate.
- No external AI provider required: `APP_LLM_PROVIDER=mock` (default) runs
  fully offline. Real work needs an OpenAI-compatible endpoint + key.

## 2. Install dependencies

```powershell
# backend (from backend/): fresh venv + runtime deps
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
# editable install registers the package (setuptools finds app/ only —
# see pyproject [tool.setuptools.packages.find])
.\.venv\Scripts\pip install -e . --no-deps
# dev/test extras: pytest, ruff, plus the legacy postgresql-binaries pin
.\.venv\Scripts\pip install -r requirements-dev.txt
```

```powershell
# frontend (from frontend/): locked install
cd frontend
npm ci
```

`package-lock.json` pins the frontend tree. `backend/requirements.txt`
currently records compatible-version ranges, not a fully locked resolution;
it is reproducible only at the resolver level. Before a production release,
capture an exact backend lock (`pip freeze` from the deploy image, or add a
hash-pinned lockfile) and build from that — do not claim pin-for-pin locking
until it exists.

## 3. Production environment variables

All backend secrets arrive via `APP_*` env (see `backend/app/core/config.py`);
nothing secret has a usable default. Frontend needs only the public backend
URL (baked at build time).

```powershell
$env:APP_ENVIRONMENT = "prod"
$env:APP_DATABASE_URL = "postgresql+asyncpg://USER:PASS@HOST:5432/muse"
$env:APP_SESSION_COOKIE_SECURE = "true"
$env:APP_CORS_ORIGINS = '["https://app.example.com"]'
$env:APP_LLM_PROVIDER = "openai_compat"
$env:APP_LLM_API_KEY = "<provider key, never committed>"
$env:APP_LLM_BASE_URL = "https://api.openai.com/v1"   # or OpenRouter/Ollama gateway
$env:APP_LLM_MODEL = "gpt-4o-mini"
# max_tokens (default) or max_completion_tokens (newer reasoning models)
$env:APP_LLM_MAX_TOKENS_PARAM = "max_tokens"

# External integrations (optional). Without these, providers stay
# "Server setup required" and every connect fails closed with not_configured.
$env:APP_INTEGRATION_ENCRYPTION_KEY = "<Fernet key, generate once>"
$env:APP_GOOGLE_OAUTH_CLIENT_ID = "<Google OAuth client id>"
$env:APP_GOOGLE_OAUTH_CLIENT_SECRET = "<Google OAuth client secret>"
# Must EXACTLY match the Authorized redirect URI in Google Cloud.
$env:APP_INTEGRATION_OAUTH_REDIRECT_URI = "https://app.example.com/api/v1/integrations/oauth/callback"
$env:APP_INTEGRATION_FRONTEND_URL = "https://app.example.com"
```

With `APP_ENVIRONMENT=prod` the process refuses to serve unless
`APP_DATABASE_URL` is set, `APP_SESSION_COOKIE_SECURE=true`, and
`APP_CORS_ORIGINS` lists at least one exact HTTPS origin that is not
loopback/local-only (`validate_production_config`, covered by
`tests/test_prod_config.py`). `APP_CORS_ORIGINS` accepts a JSON array of
exact origins only — `"*"`, paths, trailing slashes, and `http://` are
rejected. Defaults (no env) are the safe local set: loopback bind, mock LLM,
Lax non-Secure cookie, local CORS allowlist.

Gmail OAuth is optional and fail-closed: a missing client id/secret or
encryption key makes the provider show **Server setup required**; it never
fakes a connection. The exact Google Cloud redirect URI, scopes, consent
screen, and verification constraints are documented in
[`docs/integrations.md`](integrations.md). Tokens are encrypted at rest with
`APP_INTEGRATION_ENCRYPTION_KEY`; rotating that key requires reconnecting
accounts (old ciphertext cannot be decrypted).

```powershell
# frontend build (from frontend/): bakes the LIVE API origin
$env:NEXT_PUBLIC_APP_MODE = "live"
$env:NEXT_PUBLIC_API_URL = "https://app.example.com"
npm run build:live
```

For local runs omit the vars and use `http://127.0.0.1:8000`
(see `frontend/.env.example`).

## 4. Bootstrap the owner (no public registration by design)

```powershell
cd backend
# database must already be migrated (see §5)
.\.venv\Scripts\python scripts\bootstrap_owner.py create-owner --email op@example.com
# (--password omitted → secure getpass prompt, never argv, never logs)
.\.venv\Scripts\python scripts\bootstrap_owner.py list-users
.\.venv\Scripts\python scripts\bootstrap_owner.py grant --email op@example.com --business biz_1 --role owner
```

A failed attach commits nothing (regression-tested in
`tests/test_bootstrap_owner.py`).

## 5. Alembic migrations

```powershell
cd backend
.\.venv\Scripts\alembic upgrade head   # forward-only on real data
.\.venv\Scripts\alembic current        # must print the single head
.\.venv\Scripts\alembic upgrade head --sql  # offline render check (no DB writes)
```

Single head is enforced by `tests/test_migrations.py` (upgrade/downgrade
cycle on an isolated schema). Downgrades are covered only there — never
downgrade production in place; restore from backup instead (§12).

## 6. Build and run

```powershell
# backend (from backend/, env as in §3)
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# frontend production (from frontend/, after npm run build)
npm run start -- --port 3000
```

Development alternative: `npm run dev` (port 3000) + backend as above.
E2E against production builds: `npm run test:e2e` (DEMO) and
`npm run test:e2e:live` (LIVE backend + Postgres + stub LLM, test-only).

### Public Demo 0.1

Host the frontend on a separate public origin with build-time `NEXT_PUBLIC_APP_MODE=demo`.
From `frontend/`, run `npm ci` and `node scripts/build.mjs demo` with the repository's supported Node version.
On a standalone Node host, copy `public/` and `.next/static/` into `.next/standalone/public/` and
`.next/standalone/.next/static/`, then run `node .next/standalone/server.js` behind HTTPS.
Set `PORT` to the platform's assigned port and `HOSTNAME=0.0.0.0` if the platform requires it.

Keep `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_ALLOW_INSECURE_API` unset for this deployment.
Use a clean build environment with only repository synthetic fixtures. The demo needs only the frontend
and the public mode setting. Database URLs, provider keys, customer data, and the LIVE API proxy belong
outside the demo environment and deployment bundle.

Use synthetic inputs during the public walkthrough. Submit a Northstar Fitness goal via Ask Fluxus, answer Team Lead, and launch the plan.
Open AI Office and let both simulated tasks finish. Return to the project, open the final report, and follow
the saved knowledge link through Business Brain back to its source. Check that the network log has zero
`/api/v1/` calls. Reload to restore the seeded demo state.

## 7. NEXT_PUBLIC_API_URL

Public, baked at `npm run build` time. Local: `http://127.0.0.1:8000`.
Deployed behind the proxy (§9): the public API **origin only**, e.g.
`https://app.example.com` — do not append `/api`. The client adds `/api/v1`.
Paths, queries, fragments, and credentials are rejected by the build.
Rebuild after changing it.

`NEXT_PUBLIC_APP_MODE` is required for production builds: `live` for real
server data, `demo` for the self-contained demo. `npm run build` fails if it
is missing; use `npm run build:live` or `npm run build:demo`.

## 8. CORS / cookies / environment

- `APP_CORS_ORIGINS`: exact origins, JSON array. Must include the exact
  frontend origin (scheme + host + port); `localhost` and `127.0.0.1` are
  distinct origins to browsers. Under `APP_ENVIRONMENT=prod` every entry
  must be HTTPS and non-loopback.
- `APP_SESSION_COOKIE_SECURE=true` on any HTTPS deployment (required under
  `APP_ENVIRONMENT=prod`); keep `false` for local plain HTTP.
- `APP_ENVIRONMENT=prod` turns on the startup guard; `local`/`dev`/`test`
  are unaffected. Typos such as `production` are rejected at startup.
- Fixture scripts refuse `APP_ENVIRONMENT=prod` and require an explicit
  opt-in: `scripts/seed_demo.py` needs `APP_ALLOW_DEMO_SEED=1`,
  `scripts/e2e_live_setup.py` needs `APP_ALLOW_E2E_SETUP=1`, and the
  scratch-table diagnostic `scripts/repro_flush_anomaly.py` needs
  `APP_ALLOW_REPRO=1`.
- Remote databases are a separate question. `seed_demo.py` and
  `e2e_live_setup.py` accept a non-loopback host only with the matching
  `APP_ALLOW_REMOTE_DEMO_SEED=1` / `APP_ALLOW_REMOTE_E2E_SETUP=1`;
  `repro_flush_anomaly.py` is loopback-only: `REPRO_DATABASE_URL` must use
  a numeric loopback host and the `/muse_test` database, and a non-loopback
  URL is rejected before the guard runs — `APP_ALLOW_REMOTE_REPRO` cannot
  override that.

## 9. TLS termination (recommended scheme)

The app terminates no TLS itself. Put a reverse proxy (nginx/Caddy/Traefik
or cloud LB) in front:

```
internet ──https──▶ proxy ──http://127.0.0.1:3000──▶ next start
                      └─────http://127.0.0.1:8000──▶ uvicorn (loopback only)
```

The proxy owns certificates, HSTS, and access logs. Backend `api_host`
stays loopback; `session_cookie_secure=true` requires the https frontend
origin. No `TrustedHostMiddleware` is bundled (no host-based URLs are
generated); add it at the proxy layer if its policy requires one.

## 10. Health / readiness / logs / shutdown

- `GET /api/v1/health` — liveness, dependency-free, always 200 when the
  process answers. Includes `version`, `environment`, `contract`.
- `GET /api/v1/readiness` — readiness: 200 `{status: ready}` only after a
  live `SELECT 1` against the configured database, else 503 `degraded`
  (`unconfigured`/`unreachable`). Gate orchestrator traffic on this, not
  on `/health`. No auth (probes carry no credentials), no internals.
- Every response carries `X-Trace-Id`; every error follows the contract
  envelope (`docs/contracts/domain-api.md` §6) with no tracebacks/SQL/
  paths/secrets in `message`. Backend logs one JSON line per event to
  stdout (no secrets, no request bodies with credentials).
- Shutdown: stop uvicorn (`SIGTERM`/Ctrl+C) — lifespan disposes the async
  engine pool; in-flight LLM calls finish or cancel, never half-persist
  (executor compensates or reports `unknown`). `next start` stops with the
  same signal.

## 11. Versioning and rollback

- Version lives in `backend/pyproject.toml` (`version`) and surfaces via
  `/api/v1/health`. Bump it with each release; frontend `package.json`
  carries its own version alongside.
- Tag both production images per release, then keep the previous backend and
  frontend tags. `deploy/rollback.ps1` rolls back the **application tier
  only** and requires the previous image tags, a real `prod.env`, and a
  readable backup:

  ```powershell
  powershell -ExecutionPolicy Bypass -File deploy/rollback.ps1 `
    -PreviousApiImage fluxus-api:0.1.0-20261001 `
    -PreviousWebImage fluxus-web:live-20261001 `
    -BackupFile D:\fluxus-backups\fluxus-prod-muse-20261021-120000.dump -Yes
  ```

  It recreates only `backend` and `frontend` with `--no-build --no-deps`
  (Postgres, Caddy, volumes, migrations, and data untouched) and waits for
  both healthchecks. It never restores, drops, or migrates a database and
  never runs a schema downgrade.
- A database rollback is **manual and separately authorized**. Restore the
  pre-upgrade backup to a scratch database first, verify it (§12), then
  restore live or create a fresh database and repoint `APP_DATABASE_URL`.
  Never `alembic downgrade` live data and never drop/recreate the live
  database blindly.
- After either path, verify with §10 checks, `scripts/smoke_check.py`, and
  `deploy/verify.ps1` (§13).

## 12. Backup / restore and disaster actions

Production Compose backups use `deploy/backup.ps1` — a timestamped
`pg_dump -Fc` of the `postgres` service plus a `pg_restore --list` header
check. It requires explicit `-Yes` (never runs from preflight or deploy),
fails closed on bad config/placeholders/unavailable DB, never restores,
deletes, or overwrites, never prints secrets, and never proves a full
restore — always drill restores on a scratch database first.

```powershell
# from the repo root; prod.env must already be configured (§14.2)
powershell -ExecutionPolicy Bypass -File deploy/backup.ps1 -Yes
# optional: -BackupDir D:\fluxus-backups (default: deploy/backups/)
```

The script dumps inside the `postgres` container over its local socket (no
password on any command line), writes one unique
`fluxus-prod-<db>-<timestamp>.dump` file, refuses to overwrite, and keeps
failed/empty output deleted. Manual fallback without Compose:

```powershell
# backup (custom format: schema + data, single file)
pg_dump "$env:APP_DATABASE_URL" -Fc -f muse-backup.dump
# restore to a SCRATCH database first and verify — never over live data blind
pg_restore -d "postgresql://USER:PASS@HOST:5432/muse_verify" muse-backup.dump
# only then, with the backend stopped, restore live (or repoint APP_DATABASE_URL)
```

Verify a restore with: table list vs. `alembic history`, row counts on
`businesses`/`users`, `alembic current` on the restored URL, then the
smoke check below. On incident: stop backend → restore → start → verify →
post-mortem the logs (trace ids correlate client reports to server lines).
The Stage 17 restore drill is recorded in §14.6; repeat it after any
Postgres or infrastructure change. A `pg_restore --list` header check is a
format check, not proof that a full restore succeeds.

## 13. Smoke test and post-deployment verification

Anonymous backend checks (stdlib only):

```powershell
# anonymous checks only
python backend/scripts/smoke_check.py --base-url http://127.0.0.1:8000
# full pass with operator credentials (session revoked at the end)
python backend/scripts/smoke_check.py --base-url https://app.example.com `
  --email op@example.com --password '...' --origin https://app.example.com
```

Anonymous checks verify: health, honest readiness, envelope+trace-id on 404,
CORS preflight, uniform 401, login cookie flags, authenticated read, uniform
foreign-404, marketplace shape, logout revocation. Exit 0 = all green.

After a production Compose deploy (§14), run the read-only HTTPS gate
`deploy/verify.ps1` from any machine — no credentials, no mutations, TLS
always validated, 10s default timeout (`-TimeoutSec 2..120`):

```powershell
powershell -ExecutionPolicy Bypass -File deploy/verify.ps1 -BaseUrl https://app.example.com
```

Exact checks performed (each mirrors a real backend contract):
- `GET /api/v1/health` → 200 `{status:ok, version, environment, contract}`
  plus `X-Trace-Id` (liveness; `HealthResponse` + `trace_id_middleware`).
- `GET /api/v1/readiness` → 200 `{status:ready, database:ok}` plus
  `X-Trace-Id`; a 503 `{status:degraded, ...}` FAILS the run — gate traffic
  on this, not on `/health`.
- `GET /api/v1/no-such-route-verify` → 404 contract envelope
  `{error:{code:not_found, message, trace_id}}` with the body `trace_id`
  matching the `X-Trace-Id` header.
- `OPTIONS /api/v1/auth/logout` with `Origin: <base>` →
  `Access-Control-Allow-Origin: <base>` exactly plus
  `Access-Control-Allow-Credentials: true`; a foreign origin must NOT be
  echoed (CORS allowlist from `APP_CORS_ORIGINS`). Preflight-only: no
  browser is involved and no session is created.
- `GET /` → 200 `text/html` storefront (proves Caddy routes non-`/api`
  traffic to the Next.js server).

Exit codes: 0 all passed; 1 base-URL usage problem (missing/http/loopback);
2 a check failed; 3 unreachable before checks completed. Limitations: this
proves the public contract surface only — it never logs in, never drills a
restore, and never replaces load or backup testing.

## 14. Production Compose deployment

`deploy/docker-compose.prod.yml` is the only supported production topology:
Caddy terminates TLS and owns ports 80/443; the frontend, backend, and
PostgreSQL publish nothing and talk over internal networks only
(`backend_net` is `internal: true`). One-shot `migrate` (`alembic upgrade
head`) must complete before `backend` and `worker` start; migration failure blocks the
deployment instead of reporting success. `backend` stays a single
replica with a single uvicorn worker — the login throttle is process-local
(`backend/app/core/rate_limit.py`); do not scale past 1 or add workers
without moving the throttle to a shared store. The frontend image bakes
`NEXT_PUBLIC_APP_MODE=live` plus the public HTTPS origin: LIVE never
falls back to demo data (fail-closed `AuthGate` + `backendRequestsEnabled`).

The backend container listens on `0.0.0.0:8000` inside `backend_net` so
Caddy can proxy to `backend:8000`; it publishes no host port. Its Docker
healthcheck probes `127.0.0.1:8000` from inside the same container.

### 14.1 Prerequisites

- A Linux/macOS/Windows host with Docker 29+ and the daemon running.
- A real domain whose A/AAAA record already points at this host (ACME needs
  it on first boot), with inbound 80+443 reachable.
- No real credentials or public deployment yet — everything below is local
  until the `up` step in §14.4, which only you run on your own server.

### 14.2 Configure secrets (never commit them)

```powershell
# from the repo root
Copy-Item deploy/prod.env.example deploy/prod.env
# edit deploy/prod.env: real DOMAIN, ACME_EMAIL, PUBLIC_API_ORIGIN
# (https origin matching DOMAIN), POSTGRES_PASSWORD (long random),
# APP_DATABASE_URL (password MUST match POSTGRES_PASSWORD), APP_CORS_ORIGINS
# (JSON array containing PUBLIC_API_ORIGIN). deploy/prod.env is gitignored.
```

`deploy/preflight.ps1` is the read-only gate — it never starts services,
touches DNS, changes firewall rules, migrates, or deletes data:

```powershell
# repeatable; safe to run as often as needed
powershell -ExecutionPolicy Bypass -File deploy/preflight.ps1
```

It fails fast when `prod.env` is missing (exit 1), any required value is
blank or still a template placeholder (exit 2), 80/443 is occupied (exit 3),
or the Docker daemon is down (exit 4). It validates `DOMAIN` against
`PUBLIC_API_ORIGIN`, the CORS allowlist against the prod guard, and the DB
password consistency — printing variable NAMES only, never secret values.

### 14.3 Validate and build (no services started)

```powershell
cd deploy
docker compose --env-file prod.env -f docker-compose.prod.yml config --quiet
docker compose --env-file prod.env -f docker-compose.prod.yml build
```

`config --quiet` checks Compose syntax and required interpolation without
printing the resolved environment. Only Caddy publishes host ports, and
PostgreSQL attaches only to the internal `backend_net`.

### 14.4 Deploy sequence (first boot and upgrades)

```powershell
cd deploy
# 0. back up live data BEFORE any migration (§12) — never skip on upgrade
# 1. start the database
docker compose --env-file prod.env -f docker-compose.prod.yml up -d --wait postgres
# 2. run the schema gate and propagate its exit code
docker compose --env-file prod.env -f docker-compose.prod.yml up --no-deps --exit-code-from migrate migrate
# 3. start the app tier and ingress (gated on migration success and database readiness)
docker compose --env-file prod.env -f docker-compose.prod.yml up -d backend frontend caddy
docker compose --env-file prod.env -f docker-compose.prod.yml ps
# 4. start autonomous execution after verifying provider configuration (§14.7)
docker compose --env-file prod.env -f docker-compose.prod.yml up -d worker
```

First boot: Caddy issues its certificate (minutes), then serves
`https://DOMAIN/` (frontend) with `https://DOMAIN/api/*` proxied to the
backend — a single public origin, so the Secure Lax session cookie works
same-site with no cross-origin CORS. Bootstrap the owner (§4), then run
the smoke test (§13) against `https://DOMAIN`. Gate traffic on
`/api/v1/readiness` (live `SELECT 1`), not `/api/v1/health` (liveness).

### 14.5 Recovery precautions

- `postgres` data persists in the `pgdata_prod` volume; `caddy_data` holds
  certificates. Never delete volumes as a cleanup shortcut.
- Follow the worker rollback steps in §14.7 before restoring previous
  **application images** with `deploy/rollback.ps1`
  (`-PreviousApiImage`, `-PreviousWebImage`, `-BackupFile`, `-Yes`). It never
  touches Postgres data, Caddy, volumes, migrations, or databases.
- Database recovery is manual and separately authorized (§11, §12): restore
  the verified backup to a scratch database, verify it, then restore live or
  repoint `APP_DATABASE_URL`; never `alembic downgrade` live data and never
  drop/recreate the live database blindly.
- The compose file itself changes rarely; tag images per release and keep
  the previous tags available locally (rollback never pulls or builds).
- Known limits: throttle resets on backend restart; ACME needs 80/443
  reachable at issuance AND renewal; `mock` LLM serves real data with
  offline AI (set `openai_compat` + key for real execution).

### 14.6 Restore drill status

**PASSED (2026-10-21, Stage 17).** A throwaway PostgreSQL 16 cluster on a
non-default port was created under the OS temp directory; two uniquely named
disposable databases were created. The source was migrated to Alembic
`b4e8f1a2c3d4`, seeded with one business/user/owner membership, dumped with
`pg_dump -Fc` (53,039 bytes, 117 archive entries), and restored into the
second database with `pg_restore`. Verified: identical 18-table public
schema, matching Alembic revision, row counts `1/1/1`, the owner-membership
join invariant, 56 FK/CHECK constraints, and a rejected invalid membership
role (CHECK enforced). A backend started against the restored database
returned health 200 `{status:ok}` and readiness 200
`{status:ready,database:ok}`. The temp cluster, databases, and archive were
removed afterward; no existing dev/test/prod database, Docker volume, or
backup was touched. This proves this fixture/restore path, not every future
backup — repeat the drill after Postgres or infrastructure changes.

### 14.7 Autonomous execution worker

The `worker` service uses the same `fluxus-api:prod` image as the API. Its
command is `python -m app.execution.worker`. It waits for PostgreSQL health
and a successful `alembic upgrade head`, including revisions
`0013_integrations`, `0014_project_runs`, and `0015_run_recovery`.
Projects remain idle until an authorized user selects Start. The worker
has a separate outbound network for provider access, uses the internal
network for PostgreSQL, and has no published ports.

Set the same database, LLM provider, model, output cap, and tariff settings
used by the API. For priced production work, set `APP_LLM_PROVIDER=openai_compat`,
`APP_LLM_API_KEY`, `APP_LLM_BASE_URL`, `APP_LLM_MODEL`, and
`APP_USAGE_TARIFFS_JSON` in `prod.env`. The worker receives an explicit
environment allowlist. If Gmail capabilities are enabled, it needs the
integration encryption key and Google OAuth client credentials to use
authorized connections. Gmail decisions and dispatch remain in the API.
Keep `APP_EXECUTION_CAPABILITIES_ENABLED` consistent across the services.

The worker defaults to two execution lanes, one second between idle
polls, one CPU, and 512 MiB RAM. Set `APP_EXECUTION_WORKER_CONCURRENCY` from
1 to 16 and size the deployment for the configured provider limits.
`APP_MAX_ACTIVE_TASKS_PER_PROJECT` bounds independent tasks across workers
sharing a project. Use the same value on every worker (1–16, default 2).
Before enabling more than two slots, stop all old API and worker processes,
apply `0018_attempt_end` and `0019_run_extra_slots`, then start matching versions.
Lowering the limit lets admitted attempts drain. Before downgrading 0019,
set the cap to two, let the extra slots drain, and stop workers. Revision 0018
downgrade is refused when attempt endings or failure codes exist. Keep the
schema at 0018 or later to retain that evidence. Worker lanes are process-local;
the project cap is shared by workers using the same PostgreSQL database.
Drain old workers and stop old API instances before upgrading through
`0017_parallel_slot`. Drain secondary slots before downgrading. Deploy the API
before the Office frontend to expose concurrent generations. During a mixed-version
rollout Office reports unavailable attempt details for older APIs. Phase 2 uses
the existing Phase 1 schema. The
worker restarts independently with `unless-stopped`. Its healthcheck uses
the process heartbeat file. This shows poll-loop liveness and expires when
all lanes repeatedly fail. It does not probe the remote provider. Read the
structured heartbeat for busy lanes, completed polls, and failing lanes.

```powershell
# from deploy/
docker compose --env-file prod.env -f docker-compose.prod.yml ps worker
docker compose --env-file prod.env -f docker-compose.prod.yml logs --tail 100 worker
docker compose --env-file prod.env -f docker-compose.prod.yml stop worker
docker compose --env-file prod.env -f docker-compose.prod.yml up -d worker
```

On stop, the worker stops admitting tasks, gives admitted work 30 seconds
to drain, then cancels the remaining coroutines. Compose allows 90 seconds
for shutdown and settlement cleanup. Restart discovers persisted work.
If a task settled before the interruption, it advances from that result.
Expired leases outside the recovery deadline, stale generations, and
uncertain provider outcomes require attention. Resolve ambiguous financial
holds through the authorized reconciliation endpoints before retrying.
The system provides atomic admission and generation-fenced persistence.
A provider can accept a request before the worker loses its response, so
provider-side exactly-once execution is not guaranteed.

For rollback, pause managed runs, let admitted work drain, and reconcile
remaining active slots before stopping the worker. Keep the migrated
database and an API release that honors managed admission guards. The
existing image rollback script only changes the API and web images. Start
the worker again only from a compatible release. An API release predating
managed admission is unsafe while managed runs remain in the database.

The local autonomous browser rehearsal uses a fresh loopback PostgreSQL
database named `muse_autonomous_e2e` on a non-development port. Set
`FLUXUS_AUTONOMOUS_E2E_DB` to its asyncpg URL and set `APP_DATABASE_URL` to
that same URL for the migration. From `backend/`, run
`python -m alembic upgrade head` and `python scripts/e2e_autonomous_setup.py`.
From `frontend/`, run `node scripts/build.mjs live-e2e` and
`npx playwright test -c playwright.autonomous.config.ts`. Ports 3000, 8000,
and 8099 must be free. The suite starts the API, frontend, and recording
provider stub on loopback, and manages the worker process separately.
To run the existing LIVE intake and workflow regression suite without
Docker, point `FLUXUS_LEGACY_E2E_DB` at a separate fresh loopback database
named `muse_live_e2e` on a non-development port, then run
`npx playwright test -c playwright.live.config.ts e2e/live-intake.spec.ts e2e/live-workflow.spec.ts`.

## Demo 0.2 account access and managed providers

Use the existing Compose stack for the first LIVE installation on an
approved Docker host. Caddy serves the LIVE Next.js app and proxies
`/api/*` to FastAPI on the same HTTPS origin. PostgreSQL and the Engine worker
have no public ports. Run migrations once and check that Alembic is at
`0026_business_context` before release acceptance. Keep the `pgdata_prod`
volume and back it up with the existing database procedure. It stores both
business data and runtime operation history. Exercise an ordinary restart
and confirm the same history remains available.

Keep the existing Vercel DEMO project separate. Its build uses
`NEXT_PUBLIC_APP_MODE=demo` and no LIVE API URL. Only public mode and origin
belong in the LIVE frontend build. Keep encryption keys, database credentials
and SMTP settings in the server environment. Caddy access logging is disabled
because the Local Runtime proof travels in a custom request header. Do not
enable request-header logging at any additional proxy.

If using hosted services instead of this stack, choose the network and email
plan before provisioning. A database service must have a private route from the
API and worker, with no public database listener. A split Vercel/Railway setup
needs an authorized HTTPS API upstream and a same-origin `/api/*` proxy at the
LIVE frontend. Confirm that the hosting plan permits outbound implicit-TLS
SMTP. The current email transport uses SMTP over TLS from connection start,
typically port 465. The Compose deployment uses the public HTTPS origin for
account links and keeps SMTP credentials out of the worker and migration job.

### Cost assumptions for the first LIVE host

The Compose option needs one Linux Docker host, persistent database storage,
and a domain with an approved DNS record. Reusing a host with spare capacity
and an existing domain avoids a new hosting subscription. Actual incremental
cost depends on the owner's host, storage, backups, and traffic.

Railway advertises Hobby from $5/month and Pro from $20/month, with usage
overages. Vercel advertises Pro from $20/month plus usage. The existing
DEMO can stay on its current project. Neon advertises a Free plan and a
usage-based Launch plan, with private networking listed under Scale. A Neon
endpoint that is reachable publicly does not meet the LIVE database requirement.
Resend advertises a free SMTP tier with volume limits. Verify sender-domain
ownership and plan limits before selecting it. Estimates exclude inference,
domain registration and taxes.
[Railway pricing](https://railway.com/pricing) ·
[Vercel pricing](https://vercel.com/pricing) ·
[Neon pricing](https://neon.com/pricing) ·
[Resend pricing](https://resend.com/pricing)

Before owner acceptance, run `deploy/verify.ps1` against the authorized HTTPS
origin, check the worker's Compose heartbeat status, and verify registration
and password reset with the approved mail sender. Verify the signed-in session
survives restart. Then follow the [Windows release checklist](demo-02-release-notes.md)
and the [OpenRouter scenario](demo-02-provider-acceptance.md). Obtain authorization
for hosting, migrations and inference separately.

Apply migrations through `0028_conversations` for the conversational LIVE build.
If the Turbopack CSS subprocess exits early on Windows, set the same LIVE
environment variables and run `node node_modules/next/dist/bin/next build --webpack`
from `frontend/`. Both bundlers use the installed Tailwind loader.
For loopback account tests, set `APP_ACCOUNT_EMAIL_TRANSPORT=outbox`, point
`APP_ACCOUNT_OUTBOX_PATH` to a private temporary directory, and set
`APP_ACCOUNT_PUBLIC_ORIGIN` to the local frontend origin. Inspect the outbox
using synthetic addresses. Treat its links as credentials, and keep the
directory outside static hosting and version control.

For real mail, set `APP_ACCOUNT_EMAIL_TRANSPORT=smtp`, configure a canonical
HTTPS `APP_ACCOUNT_PUBLIC_ORIGIN`, an authorized `APP_ACCOUNT_EMAIL_SENDER`,
and `APP_ACCOUNT_SMTP_HOST`, `APP_ACCOUNT_SMTP_PORT`,
`APP_ACCOUNT_SMTP_USERNAME`, and `APP_ACCOUNT_SMTP_PASSWORD`. The transport
requires implicit TLS. Keep recovery disabled until receipt and link behavior
have been checked with a real mailbox. Configure trusted proxy addresses so
client IP throttling works consistently across API replicas.

For managed provider routing, set `APP_MANAGED_PROVIDERS_ENABLED=true` on the
API and worker, and give both the same stable `APP_PROVIDER_ENCRYPTION_KEY`
from the secret store. Owners configure OpenRouter or OpenAI in **Settings →
Models & Providers**. Add operator-verified rates to `APP_USAGE_TARIFFS_JSON`
for each enabled execution model under `openrouter` or `openai_compat`.
Discovery uses read-only provider endpoints. OpenRouter checks the key,
DeepSeek checks balance availability, and OpenAI checks access to the model
catalog. Custom gateway discovery checks catalog reachability. A public
catalog cannot prove that a key can run completions. Execution requires a
model tariff and uses the existing project and business budget limits.
Production rejects the mock adapter. Use the test environment for deterministic
checks.

For DeepSeek, configure tariffs under `deepseek` with the exact model IDs.
Use conservative rates for the approved model and account. DeepSeek prices
can depend on cache use and time of day. The settings panel displays operator
tariffs as estimates. Discovery displays the context and output limits
published by DeepSeek when available.

Custom gateways require an operator-managed JSON map in
`APP_CUSTOM_PROVIDER_ENDPOINTS`, shared by the API and worker. Map each
trusted canonical HTTPS base URL to an approved public IPv4 address. Use a
DNS hostname, the default TLS port and an optional base path. The backend
sends connections to the specified IP and verifies the certificate against
the HTTPS hostname. Redirects and environment proxies are disabled. Update
the IP pin only after independently verifying the provider's new address
and apply the same change to both processes. Use the tariff provider ID
shown in Settings for that gateway. Gateway model IDs can be entered
manually if it does not implement discovery. Keep network egress policy
restricted to intended providers. Local or private addresses are outside
this transport. Ollama requires a separate desktop connector.
