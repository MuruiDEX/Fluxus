---
name: fluxus-workflow-visualization
description: Use when changing AI Office task branches, dependency navigation, agent filters, or inspector interactions.
---

# Workflow Visualization

## Purpose

Show how real assignments, task dependencies and approvals affect a project.

## When to use

Apply to the AI Office workflow and its adjacent operations panel. Use the design-system skill for shared visual styling.

## Repository context

[Office route](../../../frontend/app/(app)/office/page.tsx) and [LiveOffice](../../../frontend/components/live/LiveOffice.tsx) supply [WorkflowView](../../../frontend/components/workflow/WorkflowView.tsx). The view has stage cards, responsive task branches, agent filters and dependency focus. The [Dashboard workflow](../../../frontend/components/dashboard/AgentWorkflow.tsx) is a separate overview.

## Implementation rules

- Read direction from task prerequisites to their dependents. Preserve dependency identity through filtering, and provide a readable blocked or unresolved state if a prerequisite cannot be shown.
- Show Team Lead, assigned owners, approval gates and execution status from the scoped model. Display tool metadata only when exposed by the relevant contract and distinguish model call, tool request and confirmed outcome.
- Reuse task inspection and dependency focus. Keep desktop flow horizontal and offer a stacked or scrollable view for narrow screens. If pan or zoom is introduced, keep keyboard navigation, focus restoration and a way to reset the view. The current view uses native scrolling and task focus. OfficeOperations presents model usage and intake records. Verify client wiring before assuming that a new backend observability endpoint feeds this panel.
- Respect reduced motion. Derive active accents from the task state.

## Existing components to reuse

Reuse [workflow model](../../../frontend/lib/workflow.ts), [office adapter](../../../frontend/lib/live/office-workflow.ts), [WorkflowView](../../../frontend/components/workflow/WorkflowView.tsx) and [OfficeOperations](../../../frontend/components/workflow/OfficeOperations.tsx).

## Anti-patterns

Fabricated handoffs or tool runs, inferred prerequisite arrows based on card order, and a second graph model or renderer for the same view.

## Acceptance criteria

An operator can identify the owner, blockers, approval and next available action from both desktop and mobile. Focus survives supported navigation, and filtering does not imply a hidden task is absent.

## Verification checklist

- [ ] Exercise branched dependencies, missing owners, active and failed tasks, approval gates, filtering and keyboard focus.
- [ ] Run [workflow view tests](../../../frontend/lib/workflow-view.test.tsx) and the affected [LIVE workflow cases](../../../frontend/e2e/live-workflow.spec.ts).
