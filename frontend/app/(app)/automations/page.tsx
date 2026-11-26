import Link from "next/link";
import { ArrowRight, Bot, Clock, GitBranch, ListChecks, Plug, ShieldCheck, Zap } from "lucide-react";
import { Badge } from "@/components/system/badges";
import { Card, PageHeader } from "@/components/system/ui";

const steps = [
  { name: "Trigger", detail: "Receive a business event or start on a schedule.", icon: Zap },
  { name: "Condition and router", detail: "Filter inputs and route matching records into branches.", icon: GitBranch },
  { name: "Delay", detail: "Wait until a defined time before continuing.", icon: Clock },
  { name: "AI agent", detail: "Assign a workflow step to a specialist.", icon: Bot },
  { name: "Human approval", detail: "Hold a branch for a human decision.", icon: ShieldCheck },
  { name: "Integration action", detail: "Use a connection with the required permissions.", icon: Plug },
] as const;

export default function AutomationsPage() {
  return (
    <>
      <PageHeader title="Automations" badge={<Badge tone="warning">Planned</Badge>}
        sub="Explore the proposed workflow structure and open the project controls available today." />
      <Card className="flux-panel min-w-0 space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading-sm font-semibold text-fg">Workflow example</h2>
          <Badge tone="neutral">Preview</Badge>
        </div>
        <p className="text-body-sm text-fg-muted">
          This example describes a future automation. The builder, scheduler, and reusable automation templates are unavailable.
        </p>
        <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {steps.map(({ name, detail, icon: Icon }) => (
            <li key={name} className="rounded-control border border-line bg-surface p-3">
              <Icon aria-hidden="true" size={19} className="mb-2 text-brand" />
              <h3 className="text-body-sm font-semibold text-fg">{name}</h3>
              <p className="mt-1 text-caption text-fg-muted">{detail}</p>
            </li>
          ))}
        </ol>
        <div className="rounded-control border border-line bg-surface-sunken p-3 text-caption text-fg-muted">
          <p className="flex items-center gap-2 font-semibold text-fg"><ListChecks aria-hidden="true" size={16} /> Execution history</p>
          <p className="mt-1">Automation history, error details, and workflow retries require the future automation runtime.</p>
        </div>
      </Card>
      <Card className="flux-panel flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="text-heading-sm font-semibold text-fg">Project execution</h2>
          <p className="mt-1 text-caption text-fg-muted">Open AI Office for existing project runs, approval gates, and supported task retries.</p>
        </div>
        <Link href="/office" className="inline-flex items-center gap-1.5 text-body-sm font-semibold text-brand underline">
          Open AI Office <ArrowRight aria-hidden="true" size={16} />
        </Link>
      </Card>
    </>
  );
}
