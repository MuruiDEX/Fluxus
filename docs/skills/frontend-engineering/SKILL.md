---
name: fluxus-frontend-engineering
description: Use when editing Fluxus Next.js routes, React components, Zustand stores, or frontend API consumers.
---

# Frontend Engineering

## Purpose

Keep page behavior consistent across local simulation and server-backed workspaces.

## When to use

Apply to route composition, scoped state, data adapters, loading states and user actions.

## Repository context

[Package scripts](../../../frontend/package.json) define the Next.js App Router, React, Zustand, Vitest and Playwright toolchain. Read [frontend agent rules](../../../frontend/AGENTS.md) before source edits.

## Implementation rules

- Keep interactive state with its owner. Use the route and live container for mode, scope and loading. Pass view models to presentation components.
- Route server calls through the shared API client and live mappers. Preserve credential and CSRF handling. Guard stale responses and mutations across business or project changes.
- Distinguish initial loading, empty data, failed requests and background refresh. Keep drafts on recoverable errors and avoid duplicate writes.
- In LIVE, Ask Fluxus starts Team Lead intake and links to the persisted brief. In DEMO, it opens the simulated intake. A general chat API would require separate backend support.

## Existing components to reuse

Reuse [API client](../../../frontend/lib/api.ts), [auth](../../../frontend/lib/store/auth.ts), [live stores](../../../frontend/lib/store/live.ts), [live mappers](../../../frontend/lib/live/mappers.ts), [Ask Fluxus](../../../frontend/components/dashboard/AskFluxus.tsx) and [intake store](../../../frontend/lib/store/intake.ts).

## Anti-patterns

Component-local fetch wrappers, simulated success in LIVE, copied route-level timers, and stale data presented as belonging to the newly selected business.

## Acceptance criteria

Both affected modes show accurate screen and action states. Keyboard submission and navigation remain usable. Scope changes cannot display an earlier response under another business.

## Verification checklist

- [ ] Run focused Vitest, TypeScript and ESLint.
- [ ] Exercise loading, empty, error, recovery and mode-specific behavior in the browser when affected. See [QA](../quality-assurance/SKILL.md).
