# Fluxus Engineering Skills Kit

Start with the smallest applicable skill. Read its linked sources in the current checkout before changing behavior. Add a second skill only when the change crosses a real boundary, such as an Office feature that changes the API contract.

| Skill | Use when |
| --- | --- |
| [Design System](design-system/SKILL.md) | Use when changing Fluxus visual styling, responsive layout, or the Quasar Intelligence Core. |
| [Frontend Engineering](frontend-engineering/SKILL.md) | Use when editing Fluxus Next.js routes, React components, Zustand stores, or frontend API consumers. |
| [Workflow Visualization](workflow-visualization/SKILL.md) | Use when changing AI Office task branches, dependency navigation, agent filters, or inspector interactions. |
| [Agent Orchestration](agent-orchestration/SKILL.md) | Use when changing Team Lead planning, run admission, scheduling, task execution, or recovery. |
| [Capability Integrations](capability-integrations/SKILL.md) | Use when adding or editing an agent capability, provider connection, or approval-gated external operation. |
| [Backend Api](backend-api/SKILL.md) | Use when changing FastAPI routes, wire schemas, authorization, persistence, or API synchronization. |
| [Performance](performance/SKILL.md) | Use when measuring or improving Fluxus rendering, workflow scalability, motion, or network efficiency. |
| [Quality Assurance](quality-assurance/SKILL.md) | Use when selecting, writing, or running Fluxus regression, contract, browser, or release checks. |

## Working in Fluxus

- Follow the user's scope and applicable repository instructions. The [frontend AGENTS.md](../../frontend/AGENTS.md) applies to frontend work, including its requirement to consult the installed Next.js documentation. This catalog is the repository entry point for the kit. Automatic skill discovery depends on the agent host.
- Verify paths, dependencies and behavior against the working tree. A Graphify index can guide navigation after checking its revision against local HEAD and accounting for uncommitted changes.
- Start with the closest implementation, reuse existing boundaries and deliver the smallest end-to-end slice. Add a dependency or abstraction only for a concrete need. Record significant architecture decisions in the relevant existing documentation and keep operational instructions in one place.
- Use [Architecture](../architecture.md) for system context, [Development](../development.md) for commands and database isolation, and [Deployment](../deployment.md) for environment and release settings. Preserve existing worktree changes.
