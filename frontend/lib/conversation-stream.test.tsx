import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationMarkdown } from "@/components/system/ConversationMarkdown";
import { readTurn } from "@/lib/conversation-stream";

it("renders code and lists without loading external content or trusting HTML", () => {
  const text = "**Result**\n\n- first\n\n```js\nalert(1)\n```\n![hidden](https://example.test) <iframe src=x> [bad](javascript:bad)";
  const html = renderToStaticMarkup(<ConversationMarkdown text={text} />);
  expect(html).toContain("<strong>Result</strong>");
  expect(html).toContain("<li>");
  expect(html).toContain("<pre");
  expect(html).not.toMatch(/<iframe|<img|javascript:|href=/);
});

it("decodes split UTF-8 and requires a final committed thread", async () => {
  const chunks: string[] = [];
  const bytes = new TextEncoder().encode('{"delta":"Привет"}\n{"thread":{"version":2}}\n');
  const stream = new ReadableStream({ start(c) {
    c.enqueue(bytes.slice(0, 11)); c.enqueue(bytes.slice(11)); c.close();
  } });
  expect(await readTurn(stream, (part) => chunks.push(part))).toEqual({ version: 2 });
  expect(chunks).toEqual(["Привет"]);
  await expect(readTurn(new Response('{"delta":"partial"}\n').body!, () => {})).rejects.toThrow();
});

it("keeps provider error codes when a stream fails", async () => {
  const response = new Response('{"error":{"code":"provider_auth_error","message":"Check provider","status":500}}\n');
  await expect(readTurn(response.body!, () => {})).rejects.toMatchObject({ code: "provider_auth_error" });
});

it("offers only scoped, unique file references from current and previous reports", async () => {
  const { reportFiles } = await import("@/lib/report-files");
  const report = (projectId: string, name: string, revision: string) => ({
    projectId, report: { artifacts: [{ path: ["outputs", name], revision, bytes: 32 }] },
  });
  const files = reportFiles("abc", {
    finalization: report("abc", "a.md", "latest"),
    previousReports: [report("abc", "a.md", "old"), report("other", "b.md", "other"),
      report("abc", "..", "invalid"), report("abc", "c.md", "valid")],
  });
  expect(files.map((f) => [f.label, f.revision])).toEqual([
    ["outputs/a.md", "latest"], ["outputs/c.md", "valid"],
  ]);
});
