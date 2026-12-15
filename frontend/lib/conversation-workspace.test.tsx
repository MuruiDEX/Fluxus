import { it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewAgent } from "@/components/system/ConversationTools";
import { UsageDetails } from "@/components/system/ProjectActivity";

it("requires approval and keeps proposed grants visible", () => {
  const html = renderToStaticMarkup(<ReviewAgent businessId="biz" offer={{
    name:"Researcher",role:"Analyst",instructions:"Verify results",responsibilities:["Check inputs"],
    budget:"0.75",capabilities:["workspace.read"],
  }} route="route" model="local" disabled={false} confirm={async()=>{}} />);
  expect(html).toContain("I approve");
  expect(html).toContain("workspace.read");
  expect(html).toMatch(/<button[^>]*disabled/);
});

it("separates priced project totals, unknown expenses and recorded tokens", () => {
  const html = renderToStaticMarkup(<UsageDetails usage={{
    items:[{totalTokens:150, projectId:"mine",businessId:"biz"}, {totalTokens:20,projectId:"other", businessId:"biz"}],
    total:4,summary:{confirmedCost:"0.15",estimatedCost:"0.03",unknownCount:1},
  }} businessId="biz" projectId="mine"/>);
  expect(html).toContain("150");
  expect(html).not.toContain("170");
  expect(html).toContain("0.15");
  expect(html).toContain("0.03");
  expect(html).toContain("1 unknown");
});
