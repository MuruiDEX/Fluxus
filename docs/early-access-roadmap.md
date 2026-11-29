# Fluxus Early Access

December 15, 2026 is the release target. Release depends on the gates below.

| Sequence | Early Access gate |
| --- | --- |
| 1. Engine finalization | Local PostgreSQL release rehearsal below. Confirm pilot provider quotas, spend ceilings and recovery access before enabling production traffic. |
| 2. Agent communication | Two-agent prerequisite handoff verified locally through finalization and subsequent project knowledge retrieval. Pilot with a roster that includes an authorized result reader. |
| 3. Business Brain | Show the owner the saved report and its project-linked learnings after re-entry. |
| 4. Minimal automation | Ship one explicitly enabled, auditable trigger-to-action flow with approval, bounded execution and a stop control. |
| 5. Integrations and reports | Validate the essential connector, approval and reconciliation paths with a pilot business. Verify costs in its final report. |
| 6. Product polish | Test owner intake, approval and result retrieval on mobile and desktop. Preserve the Dashboard star, orbital rings and Ask Fluxus. |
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
