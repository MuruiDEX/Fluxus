---
name: fluxus-design-system
description: Use when changing Fluxus visual styling, responsive layout, or the Quasar Intelligence Core.
---

# Design System

## Purpose

Keep Fluxus recognizable as premium Y2K tech futurism with a minimal, readable interface.

## When to use

Apply to dashboard composition, theme and typography, interactive ornament, or shared visual primitives.

## Repository context

The dashboard composes the Quasar and Ask Fluxus in [DashboardHero](../../../frontend/components/dashboard/DashboardHero.tsx). The Quasar is SVG with CSS-driven disk trails and inward particles.

## Implementation rules

- Use the semantic surface, text, status, border and focus roles in [globals.css](../../../frontend/app/globals.css). Follow existing typography roles, shell geometry and spacing before introducing values.
- Preserve the four-point Fluxus star, thin inclined disk, restrained cyan and violet accents, and independently selectable agent controls. Keep decoration out of the accessibility tree and hit-testing.
- Preserve visible keyboard focus, meaningful labels, and textual status. Follow reduced-motion preferences and keep the visibility-based pause for decorative core animation.

## Existing components to reuse

Use [FluxusMark](../../../frontend/components/system/FluxusMark.tsx), [controls](../../../frontend/components/system/controls.tsx), [badges](../../../frontend/components/system/badges.tsx), and [UI primitives](../../../frontend/components/system/ui.tsx).

## Anti-patterns

A raster core, invented status colors, animated controls that imply activity, and token forks for one screen.

## Acceptance criteria

At 320, 390 and 1440 CSS px, the document fits horizontally and the core, node controls and Ask Fluxus remain readable and usable. Aim for 4.5:1 contrast for normal text and 3:1 for large text and essential control boundaries. Keep supported theme and motion modes legible.

## Verification checklist

- [ ] Inspect desktop and mobile renders, both supported themes and keyboard focus.
- [ ] Run [token checks](../../../frontend/lib/design/tokens.test.ts) and the affected [core browser cases](../../../frontend/e2e-prod/intelligence-core.spec.ts).
