---
name: fluxus-agent-orchestration
description: Use when changing Team Lead planning, run admission, scheduling, task execution, or recovery.
---

# Agent Orchestration

## Purpose

Preserve durable execution and protect provider calls, approvals and billing across concurrency and restart.

## When to use

Apply when changing brief generation, agent assignment, task decomposition, task claim, run controls or retries.

## Repository context

[Brief handlers](../../../backend/app/api/v1/briefs.py) implement questions, answers, plan and finalization. [Scheduler](../../../backend/app/execution/scheduler.py) selects eligible tasks and [worker](../../../backend/app/execution/worker.py) uses bounded lanes. The [executor](../../../backend/app/execution/executor.py) owns task attempts.

## Implementation rules

- Validate decomposition, owner eligibility and dependency edges through existing plan admission. Recheck run state, membership, ownership and generation at the relevant transaction boundary. Preserve the existing lock order and release admission locks before provider I/O.
- Honor run version checks and persisted control transitions. Pause and cancellation fence future admission. Previously admitted work keeps its settlement and fencing obligations.
- Follow the recovery path for abandoned or ambiguous attempts. Require explicit retry where supported and reconcile uncertain external actions before replay.
- Reserve applicable project and business exposure before provider I/O. Preserve one reservation and settlement per admitted attempt, including priced, unpriced and ambiguous cases.

## Existing components to reuse

Reuse [Team Lead planning](../../../backend/app/teamlead/planning.py), [run controls](../../../backend/app/api/v1/runs.py), [recovery](../../../backend/app/execution/recovery.py), [usage repository](../../../backend/app/persistence/repositories/usage.py), and [settlement](../../../backend/app/usage/settlement.py). Follow [finalization validation](../../../backend/app/teamlead/finalize.py) and the [Brain entry model](../../../backend/app/persistence/models/brain_entry.py) when changing report or learning persistence.

## Anti-patterns

Browser-owned scheduling, unbounded fan-out, stale-owner writes, retrying uncertain side effects, and an independent budget ledger.

## Acceptance criteria

Eligible work progresses under the existing bounds. Paused, stale, blocked or unaffordable work is fenced at the proper boundary. Finalization preserves report and Business Brain persistence.

## Verification checklist

- [ ] Select relevant [dependency](../../../backend/tests/test_task_dependencies.py), [run](../../../backend/tests/test_project_runs.py), [recovery](../../../backend/tests/test_managed_recovery.py), [budget](../../../backend/tests/test_budget_enforcement.py) and [finalization](../../../backend/tests/test_finalize.py) cases.
- [ ] For admission changes, exercise concurrent claims, restart or lease takeover, and denial before provider I/O.
