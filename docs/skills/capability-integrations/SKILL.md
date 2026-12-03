---
name: fluxus-capability-integrations
description: Use when adding or editing an agent capability, provider connection, or approval-gated external operation.
---

# Capability Integrations

## Purpose

Keep tool discovery, authorization and external execution inside the existing capability and integration boundaries.

## When to use

Apply to tool registration, grants, OAuth, request timeouts, reconciliation and exposed tool metadata.

## Repository context

[CapabilityExecutor](../../../backend/app/capabilities/engine.py) applies execution policy to registered tools. The [integration service](../../../backend/app/integrations/service.py) and provider adapters handle external connections and operations.

## Implementation rules

- Register tools with existing specs and registry. Validate inputs, enforce business, agent and execution scope at invocation, and recheck grants at the side-effect boundary.
- Reuse server-side credential handling and encryption. Scope credentials to the business connection and keep secrets out of prompts, frontend payloads, errors and logs.
- Apply existing approval and reconciliation paths for external writes. Preserve approved payload binding, current connection and grant checks, bounded timeouts, and distinct definite failure versus unknown outcome.
- Expose only authorized, bounded metadata. Safe statuses and summaries can describe the operation without raw payloads, credentials or private model reasoning.

## Existing components to reuse

Use the [registry](../../../backend/app/capabilities/registry.py), [built-ins](../../../backend/app/capabilities/builtin.py), [crypto](../../../backend/app/integrations/crypto.py), [Gmail capabilities](../../../backend/app/integrations/gmail_capabilities.py) and [approval handlers](../../../backend/app/api/v1/approvals.py). Provider details live in [Integrations](../../integrations.md).

## Anti-patterns

Provider calls bypassing a grant, approval treated as a perpetual permission, and automatic replay after an ambiguous external write.

## Acceptance criteria

Unauthorized or unapproved calls have no external effects. Operators can distinguish completed, rejected and unknown outcomes using permitted metadata.

## Verification checklist

- [ ] Run focused [capability integration](../../../backend/tests/test_capabilities_integration.py) and [approval](../../../backend/tests/test_approvals.py) cases.
- [ ] For provider writes, use controlled provider responses for approval, revocation, timeout and reconciliation. Verify redaction and business isolation.
