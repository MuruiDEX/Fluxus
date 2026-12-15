type Artifact = { path: string[]; revision: string; bytes: number };
type Report = { projectId: string; report: { artifacts?: Artifact[] } };

// Report metadata only. No local path is resolved or opened by the renderer.
export function reportFiles(projectId: string, workflow: {
  finalization: Report | null;
  previousReports?: Report[];
}) {
  const seen = new Set<string>();
  const files = [];
  for (const item of [workflow.finalization, ...(workflow.previousReports ?? [])]) {
    if (!item || item.projectId !== projectId) continue;
    for (const file of item.report.artifacts ?? []) {
      if (file.path.some((p) => !p || p === "." || p === ".." || /[\\/\r\n:]/.test(p))) continue;
      const label = file.path.join("/");
      if (!label || label.length > 240 || seen.has(label)) continue;
      seen.add(label);
      files.push({ label, bytes: file.bytes, revision: file.revision });
    }
  }
  return files;
}
