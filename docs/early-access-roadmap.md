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
