---
name: fluxus-design
description: Applies the Fluxus visual language to product UI. Use when building or reviewing Fluxus pages, panels, forms, empty states, dialogs, or any component in frontend/. Covers tokens, typography, spacing, color, motion, and interaction states.
---

# Fluxus Design

Fluxus is a calm, dense, technical workspace. Clarity first, atmosphere second. Never decorative at the cost of legibility.

## Tokens

Use the CSS variables in `frontend/app/globals.css`; do not hardcode hex values.

- Ink: `--color-ink-950` … `--color-ink-400` for text hierarchy.
- Mist: `--color-mist-50` … `--color-mist-300` for backgrounds and borders.
- Brand: `--color-brand-500` primary action; `600` hover; `100` selected tint.
- Accents: `ice`, `electric`, `holo` for status and highlights only.
- Night: `--color-night-*` for dark surfaces.
- Radii: `--radius-card`, `--radius-control`.

One accent per view. If everything glows, nothing does.

## Typography

- `--font-sans` (Inter) for UI; `--font-mono` for IDs, code, timestamps, and tabular data.
- Page title: 24–30px, semibold, tight tracking.
- Section title: 16–18px, semibold.
- Body: 14px, line-height 1.5.
- Meta: 12–13px, ink-400/500.
- Never center long prose. Never use more than three sizes in one panel.

## Spacing and layout

- 4px base. Prefer 8/12/16/24/32.
- Cards: 16–24px padding, `--radius-card`, 1px mist border, no heavy shadows.
- Page shell: max-width container, consistent gutters, sticky header only when it earns it.
- Dense data uses rows and dividers, not nested cards.
- Align labels and values on a shared baseline.

## Interaction states

Every interactive element needs: default, hover, focus-visible, active, disabled, loading.

- Focus ring: 2px brand, 2px offset, never removed.
- Disabled: reduced contrast, `cursor: not-allowed`, no hover lift.
- Loading: preserve layout; no spinner that shifts content.
- Errors: inline, next to the field, with a recovery action.
- Empty states: explain what this is, why it is empty, and the next action.

## Motion

- 120–200ms for state changes; 200–300ms for entrances.
- Animate opacity and transform only.
- Respect `prefers-reduced-motion`.
- No motion on data refresh unless it communicates progress.
- One orchestrated entrance beats many independent fades.

## Copy

- Sentence case. No exclamation marks.
- Buttons name the action ("Connect Gmail", not "Submit").
- Errors say what happened and what to do next.
- Avoid internal jargon in user-facing text.

## Review checklist

- [ ] Tokens used; no raw hex or arbitrary spacing.
- [ ] All interactive states present, including focus-visible.
- [ ] Text contrast meets WCAG AA on its actual background.
- [ ] Layout holds with long labels, empty data, and 320px width.
- [ ] Loading, empty, and error states designed, not implied.
- [ ] Keyboard path works without a mouse.
- [ ] Motion is subtle and reduced-motion safe.
