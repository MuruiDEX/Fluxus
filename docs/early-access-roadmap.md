# Fluxus Early Access

December 15, 2026 is the release target. Release depends on the gates below.

| Sequence | Early Access gate |
| --- | --- |
| 1. Engine finalization | Local PostgreSQL release rehearsal below. Confirm pilot provider quotas, spend ceilings and recovery access before enabling production traffic. |
| 2. Agent communication | Two-agent prerequisite handoff verified locally through finalization and subsequent project knowledge retrieval. Pilot with a roster that includes an authorized result reader. |
| 3. Business Brain | Local MVP covers knowledge management, project provenance and reuse. Rehearse the owner journey with pilot users. |
| 4. Minimal automation | Ship one explicitly enabled, auditable trigger-to-action flow with approval, bounded execution and a stop control. |
| 5. Integrations and reports | Validate the essential connector, approval and reconciliation paths with a pilot business. Verify costs in its final report. |
| 6. Product polish | Demo 0.1 rehearsed locally on desktop and mobile. Verify the public origin and standalone bundle after publishing. |
| 7. Release readiness | Demonstrate restore, migration rollback, access revocation, spend limits and incident response. Approve invite-only release after the pilot passes. |

Post-launch candidates include a general workflow builder, a broader connector marketplace, richer cross-project knowledge retrieval and higher capacity after load testing. These are outside the December release gates.

## Engine release evidence · November 29

- On isolated PostgreSQL 16.15, two independent worker processes filled project caps of 2, 4, 8 and 16. A third replica polled a saturated run while another sibling was eligible. Releasing one later-arriving call admitted one sibling. Each run drained and completed its join with exactly one priced reservation and usage record per task. The 16-slot case settled 18 tasks for a synthetic total of $1.80.
- Terminating one worker with provider I/O outstanding left one ambiguous reservation marked `lease_expired`. The surviving sibling settled once. The join and the other tenant's task stayed unclaimed, and the interrupted attempt generated no extra provider call.
- A full custom-format database archive restored into a fresh database. Row counts and content digests matched for runs, tasks, projects, execution events, reservations and usage. Upgrade through 0018 and 0019, rollback to 0018 after drain and re-upgrade preserved the records. Downgrading below 0018 with recorded attempt endings was refused.
- Initial pilot settings are one worker replica, two lanes and a project cap of two. Configure explicit business and project spend ceilings, a priced model, and provider RPM/TPM headroom shared with Team Lead. The adapter's bounded HTTP 429 retries do not provide a fleet-wide quota limiter. Confirm quotas before raising lanes or adding replicas. The matrix measured admission correctness with stubs on one host. Production latency, throughput, host failure and paid-provider behavior remain unmeasured.

## AI Workforce 0.1 · November 29

The local acceptance scenario created a goal, answered Team Lead questions and planned work for two specialists through the application API. Agent A failed once. After an explicit retry, Agent B discovered A's persisted task ID, called `task.result` and used its returned summary. The run history retained both attempts. Finalization used the saved outputs and wrote a Brain learning. An authorized agent in a newly planned project retrieved that learning with `knowledge.search`.

The worker ran against PostgreSQL with deterministic providers. Separate checks covered cross-project and cross-business reads, unfinished results, and budget refusal before provider I/O. A Chromium interaction test verified that selecting the recorded source opens its graph node. Pilot setup requires a recipient with an existing `task.result` grant. Reading prior business knowledge requires `knowledge.search`. A grant makes a tool available; a model can still finish without requesting it. Office shows a receipt only after a successful retrieval.

Next, show the owner which planned dependencies have a recipient with result access before Start. Reuse the capability view and existing plan controls. Verify the preview with one eligible and one ineligible recipient, then run the flow with a pilot business.

## Business Brain MVP · December 3

LIVE uses the existing scoped Brain API for search, category and source filters, paging and knowledge management. Entries distinguish manual notes, project learnings and older records whose source was never recorded. Project learnings link to the source project when it is available.

The PostgreSQL rehearsal preserved an existing note across migration 0020 and verified scoped updates and deletion, rejection of foreign writes, and retrieval of project knowledge by an authorized agent in a subsequent project. DEMO uses synthetic Northstar knowledge, including a sample project learning. Browser checks at 1440 and 390 pixels exercised local edits and confirmed zero backend requests. DEMO changes last until reload. The LIVE production bundle passed the browser scenario against an isolated PostgreSQL database, including search, editing, deletion and persistence after reload.

Next product step is a pilot walkthrough from project report to Brain and back to the source project. Use the walkthrough to validate whether the source and saved learning are clear before beginning automation work.

## Demo 0.1 release candidate · December 3

The desktop DEMO walkthrough starts at Ask Fluxus, builds a Northstar sample plan in Team Lead, and shows Brand Identity waiting for Market Research in AI Office. After both simulated tasks finish, the final report and Business Brain show the saved outcomes and link back to the same project. The 390 px smoke test covers intake and source navigation. Browser tests observed zero LIVE API calls. Reload restores the seeded demo state.

The LIVE pilot exercised an approval-gated project with the real API, worker and isolated PostgreSQL using a deterministic provider. The tester followed the final report to its Brain learning after reload, then reopened the source project and its persisted report without regenerating it. Public DEMO publication and verification at the final HTTPS origin are pending. See [deployment instructions](deployment.md#public-demo-01).

## Demo 0.2 · Account foundation · December 4

**VERIFIED_LOCALLY.** An operator-provisioned account can sign in, create its first business, create and switch to additional businesses, edit its display name, and sign out other sessions. Business creation commits the business, owner membership and activity event together. Mutations use the existing session and CSRF checks. PostgreSQL tests verify that another account cannot read the new businesses and that revocation preserves both the current session and a different user's session.

To reproduce the browser check, use a fresh loopback PostgreSQL database migrated to head and a synthetic user without memberships. Open the LIVE frontend in two independent browser contexts. Sign in to both. In the first, create a business from the initial screen, open Settings, save a display name, and create and switch between two businesses. In Sessions & security, confirm sign-out of other sessions. The second browser should return to login when it next loads Settings. Restart the backend while keeping the same database, then reload both browsers. The first must retain the saved name and business memberships. The second must still be signed out.

**VERIFIED_LOCALLY.** Registration verifies the email before creating the user. Password recovery consumes a single-use token and revokes every existing session. The browser scenario uses a file outbox and isolated PostgreSQL. PostgreSQL tests cover token expiry, generic responses for unknown accounts, and throttling shared by multiple application instances. SMTP delivery still needs an authorized sender and end-to-end mailbox verification.

Reproduce with the loopback outbox configuration in the deployment guide. From sign-in, request registration and follow the `verify` link in the outbox as an external navigation. Choose a password and sign in from two independent browser contexts. Request recovery, restart the API against the same database, then follow the `reset` link and save a replacement password. Reopening that link and signing in with the former password must fail, the second context must return to sign-in, and the new password must work.

## Demo 0.2 · Models & Providers · December 4

**VERIFIED_WITH_MOCKS.** An owner can manage encrypted OpenRouter and OpenAI connections, discover or manually set model IDs, set a business default and assign agent overrides. The Team Lead and task executor use the existing reservation and usage ledger. Focused PostgreSQL tests exercise the HTTP adapter with deterministic responses, including budget and missing-tariff rejection before a provider request. External model inference and real email delivery remain unverified. See [configuration](deployment.md#demo-02-account-access-and-managed-providers).

**VERIFIED_WITH_MOCKS.** Milestone B adds DeepSeek and operator-approved
OpenAI-compatible HTTPS gateways. The custom transport pins a public IPv4
address and retains hostname verification. Execution requires a tariff for the
specific provider and model. Local Ollama remains a desktop connector task.

**VERIFIED_WITH_MOCKS.** Milestone C exercises the managed adapter, worker and
PostgreSQL with two parallel analyses, a dependent reviewer that reads both
results, finalization, and retrieval of the saved learning from a later
project. Production rejects mock selection. Owner authorization, a key
entered in Settings, and an approved budget are required for the
[real-provider acceptance run](demo-02-provider-acceptance.md).

Milestone D has a [Windows client and builder](../desktop/README.md) for the
existing HTTPS frontend. The unsigned x64 NSIS rehearsal installer and its
SHA-256 were generated and checked locally. The unpacked client opened its
native window at the rehearsal HTTPS origin. Installation, uninstall and
authenticated LIVE use still need a disposable Windows profile and an
authorized Fluxus origin. Workspace access, the local provider connector and
release distribution remain pending. Google OAuth remains disabled.

## Demo 0.2 · Local Project Workspaces · December 4

**VERIFIED_LOCALLY** for the Windows filesystem service and native workspace
panel with synthetic LIVE API responses. The desktop menu opens the scoped
file explorer. Business and project folders map to the authenticated
account on the configured origin. The native smoke test creates a file,
renames it, exports completed task results with provenance, restarts the app,
and reopens the export. It also exports the stored project goal and final
report. Separate Windows tests exercise revision conflicts, NTFS junction and
hard-link rejection, overlapping mappings, storage limits, and preservation
of existing files.

**IMPLEMENTED_UNVERIFIED** for interactive selection of a real LIVE business
and native dialogs against an installed client. Agent-facing capabilities and
the desktop Ollama connector remain pending. Cloud workers currently have no
authority to access these local folders. The local revision guard and
provenance-aware export are available for a future authorized bridge.

The proposed OpenRouter acceptance run is documented with the exact model,
published route pricing, and a $0.50 authorization gate. Managed OpenRouter
requests ask for charge data and restrict routing to compatible endpoints under
the operator tariff. The paid provider run remains pending owner approval.

## Demo 0.2 · Local Runtime foundation · December 4

Device registration, presence checks and revocation use account and business
membership, session CSRF, and a device proof. Revision `0024_runtime_devices`
binds each device to its membership. The Electron panel uses OS-protected
proof storage and holds project-folder permissions on the device.

## Demo 0.2 · Engine-to-Desktop delivery · December 5

**VERIFIED_LOCALLY** for the connected API, worker, PostgreSQL and Electron
flow. Revision `0025_runtime_operations` stores encrypted operations and
results, bound to the project, device and exact task attempt. Desktop polls
from the selected project and asks the operator to confirm each write. The
worker consumes a result before continuing that task attempt.

With deterministic model responses, two parallel agents and a dependent
reviewer created `outputs/analysis.md`, `outputs/strategy.md` and
`reports/review.md`. The final report recorded task generations, operation IDs
and SHA-256 hashes. After restarting Electron and the local HTTPS API, the
panel reopened the file and showed all six successful operations. A later
project retrieved the knowledge saved by the first report. The
[desktop guide](../desktop/README.md) has the reproduction steps.

The business owner can set workspace capabilities in the agent profile.
Browser verification confirmed saving, persistence after reloading the page,
and revocation of write capability while read capability stayed active.

Installed Windows lifecycle against the intended LIVE origin, a hard process
kill during an in-flight write, local Ollama and real OpenRouter inference
remain pending. The test uses fixture dialog responses and synthetic data.

## Demo 0.2 · Business and project setup · December 6

The LIVE business creator offers a short profile and an explicit review.
Migration `0026_business_context` adds the owner-supplied business background
to scoped planning and agent prompts. The dashboard reads setup progress from
the saved business, provider routing, roster and projects. Desktop workspace
and execution readiness require their own checks.

Business owners can create agents from role templates, edit responsibilities,
and duplicate profile details without copying model selection or permissions.
Agent profiles use the managed provider catalog and routing API. Project
templates prefill the Team Lead brief. The persisted project retains the
owner’s goal and instructions. File approvals and artifact history stay on
the existing managed Desktop path.

Real-provider acceptance and the installed Windows lifecycle are still
release gates. Team and budget edits continue through the existing project
editor. Browser file uploads and a combined setup status for Desktop workspace
and execution remain pending.

The isolated December 6 browser run created a business and an analyst,
connected a deterministic provider, discovered two models, saved the
analyst's selected model and reopened the planned project after reload.
Backend tests verified that the managed model selection reached the provider
request and usage ledger. The Windows Electron smoke run exercised local file
creation, rename, export and restart with synthetic API responses.

The usability follow-up adds owner-only business profile edits, project
instructions before future attempts, project readiness and a single-file
UTF-8 import into the managed Desktop workspace. A local HTTPS test exercised
the import, sent edited instructions to the worker, verified generated bytes
and artifact hashes, reopened Desktop and checked Business Brain retrieval.
Desktop heartbeat is evidence of recent contact. Folder state stays local.

Webpack remains the verified Windows build fallback for LIVE and DEMO.
Turbopack's Windows child-process failure remains open.

## Demo 0.2 · Project lifecycle · December 10

Ask Fluxus can create another Team Lead brief in a settled, finalized project.
Saving the plan appends tasks and prepares an explicit, versioned Start.
The workspace and cumulative project usage keep the same project ID. Each
brief keeps its own report and Business Brain provenance. Agents with the
existing task-result permission can retrieve bounded references to completed
work from the preceding cycle.

Business owners can grant and revoke Business Brain search, set a cumulative
agent AI ceiling, and archive or restore finalized projects. The ceiling uses
the existing usage ledger and reservation holds. Agent ceilings require a
priced model. Archive preserves source project links and workspace files.
Managed Desktop import accepts supported UTF-8 inputs.

Apply `0027_project_lifecycle` after `0026_business_context` before starting
the API or worker. Rollback after storing lifecycle or agent-budget data
requires a pre-upgrade backup. Real-provider acceptance and the Windows
installer lifecycle against an authorized LIVE origin remain release gates.

The [connected Desktop test](../backend/tests/test_runtime_workforce.py)
registered a test owner through the email outbox, configured a business and
four model routes, and ran two cycles in one managed workspace over local
HTTPS and PostgreSQL. The second review consumed the first report and task
result and created `reports/follow-up.md`. After restarting the API and
Electron, the test reopened both reports, and a later project retrieved the
first cycle’s Business Brain entry. The provider responses came from a
deterministic transport. The conversational test below extends that same
live application flow.

## Demo 0.2 · Conversational workspace · December 10

Migration `0028_conversations` stores private conversations in PostgreSQL.
An intake thread follows its project when the user saves the first plan.
Later cycles reuse the same thread, workspace, versioned Start and approvals.
ASK and PLAN turns use the provider registry and budget ledger. AGENT opens
the existing project controls. AUTO stays outside this release.

The Business Architect proposes an editable business profile, team and managed
workspace using a sponsoring business's configured provider. An explicit
confirmation creates the business. Agent setup uses the existing Agents
interface. First-time users can create the initial business manually.

Prompt context uses a bounded history and scoped selections. Managed file
paths are references for agent work and do not grant the chat server file
access. The current conversation limit is 100 turns.

On December 11 the connected loopback HTTPS test passed against a styled
LIVE Webpack build. The browser created an edited Business Architect proposal,
then drafted and saved the second plan in the original project's conversation.
Electron executed both cycles in the same workspace. The test reopened the
saved conversation after restart, sent an ASK message with a file reference,
and checked that the execution state stayed settled. It also checked that
Tailwind styles were applied and the page fit desktop and mobile widths.
The first plan and provider and agent setup were exercised over the HTTPS API.

## Demo 0.2 · Final acceptance · December 11

The [native Windows launcher](demo-02-local-live.md) built the Webpack LIVE
frontend, migrated a fresh PostgreSQL cluster to `0028_conversations`, and
served FastAPI and Next.js under a single HTTPS loopback origin. The worker
started with two lanes. A strict TLS client verified the CA chain and IP SAN.
The unauthenticated session request returned HTTP 401.

The unsigned Windows x64 installer for the loopback origin was built and its
SHA-256 verified. The owner confirmed that the installed client launched in
`FluxusTest` using its per-user CA trust. The opt-in deterministic rehearsal
now runs on separate PostgreSQL using the existing HTTPS identity. The fixture
transport, provider routing and output schemas were verified through the real
adapter. UI sign-in, workspace persistence after restart and uninstall, and
the full installed-client flow remain gates. Real OpenRouter generation remains
pending credentials and separate spending approval.
