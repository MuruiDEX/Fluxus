---
name: typescript-strict
description: Writes and reviews strict TypeScript in the Fluxus frontend. Use when adding types, fixing type errors, shaping API responses, or replacing any/assertions with safe narrowing.
---

# TypeScript Strict

Types are a design tool, not a formality. Make illegal states unrepresentable and keep the boundary honest.

## Rules

- Keep `strict` on. Do not add `// @ts-ignore` or `// @ts-expect-error` without a comment and a linked issue.
- No `any`. Use `unknown` at boundaries, then narrow.
- No non-null assertion (`!`) unless the invariant is proven one line above.
- No `as` casts to silence an error; fix the type or validate at runtime.
- Prefer inference for locals; annotate exported functions and public props.
- Use `readonly` for data that must not mutate.
- Use discriminated unions for state machines and API results.
- Use `satisfies` to check a value without widening it.

## Boundaries

- API responses are `unknown` until validated. Parse with a schema or a narrow type guard.
- Do not trust `response.json()`; give it a type only after validation.
- Map transport types to view models; do not leak snake_case or nullable backend fields into components.
- Dates cross the boundary as ISO strings; parse once, at the edge.

## Modeling

```ts
type Result<T> =
  | { status: "ok"; data: T }
  | { status: "error"; message: string };
```

- Prefer a union over optional fields that depend on each other.
- Prefer a const object plus `keyof typeof` over `enum`.
- Use `Record<Key, Value>` when every key must exist.
- Use generics only when at least two concrete uses exist.

## React

- Type props explicitly; do not use `React.FC`.
- Children: `React.ReactNode`.
- Event handlers: type the element (`React.ChangeEvent<HTMLInputElement>`).
- Do not widen state to `any`; model loading, empty, error, and success.
- Keep server/client boundaries typed; do not pass functions across them.

## Imports and modules

- `import type` for type-only imports.
- No circular type imports; move shared types to a `types.ts`.
- Prefer named exports; default exports only where the framework requires them.

## Verification

```powershell
npm run typecheck
npm run lint
```

Treat a new `any`, an added assertion, or a disabled check as a review failure unless justified in the diff.
