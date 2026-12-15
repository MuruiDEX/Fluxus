// Keep execution envelopes in the audit data, never render their internal fields.
export function activityText(text: string): string {
  const raw = text.trim();
  if (!raw.startsWith("{") && !raw.startsWith("[")) return text;
  try {
    const result = JSON.parse(raw);
    if (result?.type === "task_llm_result" && typeof result.summary === "string") {
      const summary = result.summary.trim();
      if (summary && !summary.startsWith("{") && !summary.startsWith("[")) return summary;
    }
  } catch {
    // Legacy entries may be truncated. Preserve ordinary bracketed labels.
    if (/^\[[\w -]+\]\s+\S/.test(raw)) return text;
  }
  return "Activity recorded";
}

export function recentActivityText(text: string): string {
  const run = /^Run [a-f0-9]{32} (\w+) → (\w+) \(version \d+\) by /i.exec(text);
  if (run) {
    if (run[1] === "idle" && run[2] === "running") return "Run started";
    return `Run status changed from ${run[1]} to ${run[2]}`.replaceAll("_", " ");
  }
  const brief = /^Brief [a-f0-9]{32} finalized: (\d+) of (\d+) tasks completed, (\d+) learnings saved\.$/i.exec(text);
  if (brief) return `Brief finalized · ${brief[1]} of ${brief[2]} tasks completed · ${brief[3]} saved insights`;
  if (/^Task [a-f0-9]{32} updated by .+\.$/i.test(text)) return "Task updated";
  const message = activityText(text);
  return message.length > 180 ? `${message.slice(0, 179)}…` : message;
}
