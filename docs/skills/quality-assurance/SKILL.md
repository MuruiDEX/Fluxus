---
name: fluxus-quality-assurance
description: Use when selecting, writing, or running Fluxus regression, contract, browser, or release checks.
---

# Quality Assurance

## Purpose

Make the completion claim match the evidence and keep tests safe to run.

## When to use

Apply to changes with behavior, persistence, security, wire format or visual acceptance criteria.

## Repository context

[Development setup](../../development.md) describes commands and isolation. [Frontend scripts](../../../frontend/package.json) expose lint, type checking, tests and DEMO/LIVE builds. [Backend pytest config](../../../backend/pyproject.toml) defines async test behavior.

## Implementation rules

- For a reproducible regression or new business rule, first identify a test that fails for the right reason, then exercise the smallest working change. Reuse fixtures and test seams.
- Use targeted Vitest and pytest for logic, both wire suites for contract changes, and Playwright or manual browser checks for real interaction and visual acceptance. Report whether the browser used DEMO, a controlled response, or the real LIVE backend.
- Use only a verified, dedicated loopback PostgreSQL service with the documented explicit test URL for DB-backed tests. The fixture can recreate tables or schemas.
- Test relevant invariants at the enforcement boundary. Cover role and tenant isolation, CSRF, stale ownership, approval, budget admission or repeat delivery when the change touches them.

## Existing components to reuse

Reuse [backend fixtures](../../../backend/tests/conftest.py), [production browser config](../../../frontend/playwright.prod.config.ts), [LIVE browser config](../../../frontend/playwright.live.config.ts), and existing adjacent regression cases.

## Anti-patterns

Broad suites for Markdown-only changes, production credentials in tests, and claiming a successful end-to-end flow based on a unit test.

## Acceptance criteria

Acceptance criteria have evidence. The handoff records checks and results, skipped coverage and why, and any meaningful unresolved behavior.

## Verification checklist

- [ ] Run focused checks and inspect the final diff.
- [ ] For user-visible changes, verify affected desktop/mobile and DEMO/LIVE paths. For release-affecting changes, build the affected modes with their proper configuration.
- [ ] For documentation-only changes, verify format, links and claims against source.
