import { describe, expect, it } from "vite-plus/test";

import {
  createLayout,
  isSettled,
  nodeAt,
  reheat,
  settleLayout,
  stepLayout,
  type Layout,
} from "./BrainGraph.logic";

const ids = ["hub", "a", "b", "c", "loner", "other"];
const edges = [
  { source: "hub", target: "a" },
  { source: "hub", target: "b" },
  { source: "hub", target: "c" },
  { source: "a", target: "missing" },
];
const distance = (layout: Layout, from: string, to: string) => {
  const a = layout.nodes[layout.index.get(from)!]!;
  const b = layout.nodes[layout.index.get(to)!]!;
  return Math.hypot(a.x - b.x, a.y - b.y);
};

describe("Second Brain map layout", () => {
  it("comes to rest and stops needing ticks", () => {
    const layout = createLayout(ids, edges);
    expect(layout.links).toHaveLength(3);
    const ticks = settleLayout(layout, 1_000);
    expect(isSettled(layout)).toBe(true);
    expect(ticks).toBeLessThan(400);
    expect(settleLayout(layout)).toBe(0);
  });

  it("pulls linked nodes together and pushes unlinked ones apart", () => {
    const layout = createLayout(ids, edges);
    settleLayout(layout);
    expect(distance(layout, "hub", "a")).toBeLessThan(distance(layout, "loner", "other"));
    expect(distance(layout, "a", "b")).toBeGreaterThan(10);
    for (const node of layout.nodes) {
      expect(Number.isFinite(node.x) && Number.isFinite(node.y)).toBe(true);
    }
  });

  it("leaves a dragged node where it is held while the rest adjusts", () => {
    const layout = createLayout(ids, edges);
    settleLayout(layout);
    const hub = layout.nodes[layout.index.get("hub")!]!;
    const a = layout.nodes[layout.index.get("a")!]!;
    const fromHold = () => Math.hypot(a.x - 300, a.y + 200);
    const before = fromHold();
    hub.fixed = { x: 300, y: -200 };
    reheat(layout);
    for (let tick = 0; tick < 60; tick++) stepLayout(layout);
    expect([hub.x, hub.y]).toEqual([300, -200]);
    expect(fromHold()).toBeLessThan(before / 2);
  });

  it("keeps known positions when the visible graph changes and only nudges them", () => {
    const first = createLayout(ids, edges);
    settleLayout(first);
    const positions = new Map(first.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
    const next = createLayout(ids.slice(0, 5), edges, positions);
    expect(next.alpha).toBeLessThan(1);
    expect(next.nodes[0]).toMatchObject(positions.get("hub")!);
  });

  it("finds the node under a point", () => {
    const layout = createLayout(["project", "note"], []);
    layout.nodes[1]!.x = 100;
    layout.nodes[1]!.y = 100;
    expect(nodeAt(layout, ["project", "note"], 102, 101, 2)).toBe(1);
    expect(nodeAt(layout, ["project", "note"], 150, 150, 2)).toBe(-1);
  });
});
