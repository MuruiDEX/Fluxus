import { describe, expect, it } from "vitest";
import { officeIntakeMessages } from "@/components/workflow/OfficeOperations";
import type { ApiBrief } from "@/lib/api";

describe("Office intake messages", () => {
  it("uses stored questions and the matching human answer field only", () => {
    const brief: ApiBrief = {
      id: "brief", businessId: "business", projectId: "project", status: "planned", goal: "Goal",
      contract: "v1",
      questions: [{ id: "first", text: "Which audience?" }, { id: "second", text: "Which region?" }],
      answers: [
        null, { question_id: "third", text: "Unmatched answer" },
        { question_id: "first", text: "Small shops", privateReasoning: "excluded" },
        { question_id: "second", text: { message: "malformed" } },
      ],
      summary: { privateReasoning: "excluded" },
    };
    expect(officeIntakeMessages(brief)).toEqual([
      { id: "first", question: "Which audience?", answer: "Small shops" },
      { id: "second", question: "Which region?", answer: undefined },
    ]);
  });
});
