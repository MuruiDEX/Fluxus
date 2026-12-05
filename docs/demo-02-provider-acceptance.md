# Demo 0.2 real provider acceptance

## Proposed OpenRouter run

Candidate `deepseek/deepseek-v4-flash-0731`, checked on December 6, 2026.
OpenRouter listed $0.0458 input and $0.27 output per million tokens on the
[model page](https://openrouter.ai/deepseek/deepseek-v4-flash-0731). Its Cohere
row listed $0.08 input and $0.27 output. Rates and capabilities vary by route.
Recheck structured output support and pricing in the
[endpoint catalog](https://openrouter.ai/api/v1/models/deepseek/deepseek-v4-flash-0731/endpoints)
before inference. The proposed total allowance is $0.50, pending explicit owner approval.

Use a dedicated provider key with its own $0.50 cap and a freshly isolated
business with a $0.50 business cap. A candidate Fluxus tariff uses conservative
ceilings of $0.10 per million input and $0.30 per million output, expressed as
`0.00010` and `0.00030` per thousand for `openrouter`. Managed routing
requires supported parameters and rejects routes over those ceilings or with
a per-request flat fee. Keep token ceilings in place. If no route matches,
stop and review the configuration. Compare sub-cent charges against the
OpenRouter generation history because Fluxus' budget ledger rounds to cents.

This run contacts a real provider only after the owner authorizes the provider,
model and total spend. Use an isolated LIVE business and PostgreSQL instance,
the standard API and worker, and a key dedicated to the rehearsal. The owner
enters the key in **Settings → Models & Providers**. Keep the key, session
cookies and raw provider payloads out of chat, screenshots and logs.

## Setup

1. Start the API and worker with the same managed-provider settings, key
   encryption secret and vetted tariff catalog. Set worker and project
   concurrency to two. Follow [deployment configuration](deployment.md#demo-02-account-access-and-managed-providers).
2. Register or sign in as the isolated business owner. Hire two analysts and a
   reviewer. Grant the analysts `workspace.read` and `workspace.create`, and give
   the reviewer the same workspace permissions plus `task.result` and
   `knowledge.search`. Set the
   business default and reviewer override in Models & Providers. Assign the
   same authorized model to each role if the allowance covers only one model.
3. Apply the approved ceiling to the business **before** starting intake.
   Set an approved project ceiling before starting its run. If supported,
   apply a provider-side cap on the dedicated provider key as well. Disable
   unpriced execution. Discovery is a GET-based check. Planning, task
   execution and finalization can all use the spending allowance.

## Project

In Ask Fluxus submit this synthetic case:

> Decide whether to use cohort B as the baseline for our next survey.
> Cohort A accepted 21 of 35 responses. Cohort B accepted 27 of 40 responses.
> Revenue was USD 12,500 and direct cost was USD 9,500.
> Write `outputs/acceptance.md` with numerators, denominators, rates and the
> percentage-point difference. Save `outputs/margin.md` with the gross-margin
> calculation and a sensitivity case where direct cost rises 10%.
> Assign one analyst to acceptance rates and a second to gross margin.
> Those tasks have no dependency on each other. Assign the reviewer to a third
> task that depends on both results. The reviewer must retrieve both task
> outputs with task.result, explain the small-sample limitation, and recommend
> a reusable baseline. Verify both files with workspace.read and write the
> recommendation, trade-offs and follow-up criteria to `reports/review.md`.
> Ask before proceeding if anything essential is missing.

Review the Team Lead plan before **Start**. Confirm the two independent
branches and both incoming dependencies on the reviewer. The expected
reference figures are 60% for A, 67.5% for B, a 7.5 percentage-point difference,
24% gross margin and 16.4% in the sensitivity case. In Desktop open **Fluxus →
Project workspace**, enroll the device, grant access to the managed project
folder, and start its runtime. Inspect each proposed write before approving it.

After the run completes, generate the final report. Compare the table and
recommendation with the persisted task outputs and save or inspect the
project learning in Business Brain. Open its source project. Start a
second project by requesting the prior cohort recommendation, with the
reviewer explicitly using `knowledge.search`; confirm the cited learning
and source. Restart the API and worker against the same database and reopen
the project, report, Brain entry and usage history.

## Evidence to record

- Capture the plan and AI Office before and after the join. Record task and
  attempt IDs and that the two analytical requests overlapped.
- Record configured and observed provider/model, provider request IDs where
  available, token usage, and cost source. Compare a charge with the provider
  dashboard when available. A locally computed tariff is an estimate of the
  invoice even when reported token counts are confirmed.
- Verify both `result_retrieved` events, report output provenance, Brain
  source link, and a successful knowledge retrieval in the second project.
- Open all three files from the managed project folder. Compare their results
  against the reference figures and match the artifact hashes, task IDs and
  generations to the final report.
- On the isolated business, use a zero business budget to check that a new
  billable start is refused before provider I/O. Record the refusal and the
  absence of a corresponding provider call, then restore the approved ceiling.
- Record actual response quality and any unexpected outcomes. A deterministic
  rehearsal is VERIFIED_WITH_MOCKS. Only a completed external run supports
  VERIFIED_WITH_REAL_SERVICES.
