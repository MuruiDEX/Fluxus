import { expect, it } from "vitest";
import { positionTasks } from "./office-layout";

it("places siblings together and a join after its deepest prerequisite", () => {
  const layout = positionTasks([
    {id:"join", dependsOn:["second","first"]}, {id:"second", dependsOn:["first"]},
    {id:"first", dependsOn:[]}, {id:"sibling", dependsOn:[]},
  ]);
  expect(layout.map(p => p.column)).toEqual([2,1,0,0]);
  expect(layout[2].row).not.toBe(layout[3].row);
});

it("keeps cycles and missing prerequisites visible as unresolved", () => {
  expect(positionTasks([{id:"a",dependsOn:["a"]},{id:"b",dependsOn:["missing"]}]).map(p=>p.unresolved)).toEqual([true,true]);
});
