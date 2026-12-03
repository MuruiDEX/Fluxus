---
name: fluxus-performance
description: Use when measuring or improving Fluxus rendering, workflow scalability, motion, or network efficiency.
---

# Performance

## Purpose

Make measurable improvements while keeping interaction and execution state accurate.

## When to use

Apply to slow Dashboard or Office updates, large task collections, animation cost or redundant requests.

## Repository context

[Live refresh](../../../frontend/lib/live/use-live-refresh.ts) centralizes per-screen visibility-aware polling. Dashboard [hero](../../../frontend/components/dashboard/DashboardHero.tsx) memoizes decorative artwork and pauses it when hidden or offscreen.

## Implementation rules

- Record a baseline for the affected surface. Measure React commits during refresh, browser frame or paint cost during motion, and request counts by scope when network behavior changes.
- Narrow subscriptions and stabilize meaningful inputs before adding memoization. Keep transient activity updates from recalculating unrelated task layout. Measure large graphs before adding virtualization and preserve prerequisite navigation and focus if virtualizing.
- Prefer SVG and CSS for the current Quasar and native layout for workflow cards. Consider Three.js only with a demonstrated visual need, accessibility fallback and measured cost.
- Reuse existing polling and stale-response handling. Keep pause and reduced-motion behavior and preserve keyboard access when rendering is optimized.

## Existing components to reuse

Reuse [live refresh](../../../frontend/lib/live/use-live-refresh.ts), [scoped stores](../../../frontend/lib/store/live.ts), and [WorkflowView](../../../frontend/components/workflow/WorkflowView.tsx).

## Anti-patterns

Blanket memoization, a second poller, animation tied to refresh ticks, and silent task truncation to improve benchmarks.

## Acceptance criteria

Before-and-after measurements use comparable device, viewport and data. The measured bottleneck improves and affected input, focus, rendering and scope checks still pass.

## Verification checklist

- [ ] Reproduce with representative data and inspect the affected path in browser tools.
- [ ] Report baseline, result and a regression check for the changed metric.
