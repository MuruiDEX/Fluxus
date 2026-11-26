/** Longest prerequisite depth. Cycles, missing inputs and their descendants
 * stay inspectable in a separate column. Input order breaks ties within a rank. */
export function positionTasks(tasks: readonly {id: string; dependsOn: readonly string[]}[]) {
  const children = new Map<string, number[]>();
  const remaining = tasks.map((task, index) => {
    const prerequisites = new Set(task.dependsOn);
    for (const id of prerequisites) {
      const list = children.get(id) ?? [];
      list.push(index);
      children.set(id, list);
    }
    return prerequisites.size;
  });
  const queue = tasks.flatMap((_, i) => remaining[i] ? [] : [i]);
  const depths = tasks.map(() => 0);
  let last = 0;
  for (let head = 0; head < queue.length; head++) {
    const parent = queue[head];
    last = Math.max(last, depths[parent]);
    for (const child of children.get(tasks[parent].id) ?? []) {
      depths[child] = Math.max(depths[child], depths[parent] + 1);
      if (--remaining[child] === 0) queue.push(child);
    }
  }
  const rows = new Map<number,number>();
  return tasks.map((_, i) => {
    const unresolved = remaining[i] !== 0;
    const column = unresolved ? last + 1 : depths[i];
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return {column, row, unresolved};
  });
}
