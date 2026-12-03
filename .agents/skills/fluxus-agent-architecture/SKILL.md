---
name: fluxus-agent-architecture
description: Designs and reviews Fluxus agent capabilities, approvals, execution fencing, and usage accounting. Use when adding a capability, wiring a tool, changing approval flow, handling side effects, or debugging an execution that must not run twice.
---

# Fluxus Agent Architecture

The model proposes; the system disposes. No side effect happens inside the model-request path.

## Core invariants

1. A capability validates input and returns a proposal, never performs an external write.
2. A write creates a persisted pending approval plus an encrypted action payload.
3. The side effect runs only after a human approves, in a separate execution step.
4. Execution is fenced so a retry cannot apply the same action twice.
5. Ambiguous external outcomes are recorded as `unknown` and never auto-retried.
6. Every lookup is business-scoped; missing scope fails closed.
7. Missing provider configuration returns `not_configured`, not a partial attempt.
8. Every execution emits an audit event and usage record.

## Adding a capability

- Implement the protocol in `app/capabilities/`; register it in the registry.
- Declare input/output types and whether it is read-only or write.
- Validate and normalize input at the boundary.
- For writes: create the approval and encrypted action; return an approval reference.
- For reads: scope by business and return only the caller's data.
- Add unit tests for validation and contract tests for the registered manifest.
- Add an integration test for approve → execute → audit.
- Update `docs/integrations.md` or the relevant capability doc.

## Approvals

- Store the exact payload that will execute, encrypted at rest.
- Bind the approval to business, actor, capability, and target.
- Single-use; consume atomically.
- Expire stale approvals.
- Show the human a readable summary, not raw JSON.
- Denying an approval must leave no side effect.

## Execution

- Re-check authorization at execution time; approval is not a substitute.
- Use a transaction plus a fencing token or unique idempotency key.
- Record start, outcome, provider response id, and error class.
- On timeout after send: mark `unknown`, surface it, do not retry.
- On definite pre-send failure: mark failed and allow a new attempt.

## Security

- Encrypt tokens, PKCE verifiers, and action payloads (Fernet key from config).
- Hash single-use OAuth state; never log it.
- Owner-only connect/disconnect for integrations.
- Never place secrets in prompts, logs, or audit payloads.

## Review checklist

- [ ] Capability cannot write directly.
- [ ] Approval is persisted, scoped, single-use, and encrypted.
- [ ] Execution is idempotent and fenced.
- [ ] `unknown` is terminal for automatic retry.
- [ ] All queries are business-scoped.
- [ ] Audit and usage rows are written.
- [ ] Tests cover deny, retry, and ambiguous outcome.
