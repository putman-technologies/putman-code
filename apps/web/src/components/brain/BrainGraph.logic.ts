import type {
  SecondBrainGraph,
  SecondBrainGraphNode,
  SecondBrainNodeKind,
} from "@t3tools/contracts";

/**
 * A small d3-style force layout: many-body repulsion, link springs and a pull to the centre,
 * cooled by `alpha`. It is stepped only while warm, so a settled map costs nothing to keep open.
 */
export interface LayoutNode {
  readonly id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Set while a node is dragged; the layout leaves it there. */
  fixed: { x: number; y: number } | null;
  degree: number;
}

export interface Layout {
  readonly nodes: LayoutNode[];
  readonly links: ReadonlyArray<{ readonly source: number; readonly target: number }>;
  readonly index: ReadonlyMap<string, number>;
  alpha: number;
}

const ALPHA_MIN = 0.001;
const ALPHA_DECAY = 1 - ALPHA_MIN ** (1 / 300);
const VELOCITY_DECAY = 0.4;
const REPULSION = -60;
const LINK_DISTANCE = 46;
const CENTER_STRENGTH = 0.03;

export function createLayout(
  nodeIds: readonly string[],
  edges: ReadonlyArray<{ readonly source: string; readonly target: string }>,
  previous?: ReadonlyMap<string, { readonly x: number; readonly y: number }>,
): Layout {
  const index = new Map(nodeIds.map((id, position) => [id, position]));
  const links = edges.flatMap((edge) => {
    const source = index.get(edge.source);
    const target = index.get(edge.target);
    return source === undefined || target === undefined || source === target
      ? []
      : [{ source, target }];
  });
  let kept = 0;
  const nodes = nodeIds.map((id, position): LayoutNode => {
    const prior = previous?.get(id);
    if (prior) kept++;
    // Phyllotaxis start, as d3 does: deterministic and evenly spread.
    const radius = 10 * Math.sqrt(0.5 + position);
    const angle = position * Math.PI * (3 - Math.sqrt(5));
    return {
      id,
      x: prior?.x ?? radius * Math.cos(angle),
      y: prior?.y ?? radius * Math.sin(angle),
      vx: 0,
      vy: 0,
      fixed: null,
      degree: 0,
    };
  });
  for (const link of links) {
    nodes[link.source]!.degree++;
    nodes[link.target]!.degree++;
  }
  // Mostly-known positions only need a nudge, not a full re-layout.
  const alpha = nodeIds.length > 0 && kept / nodeIds.length > 0.8 ? 0.3 : 1;
  return { nodes, links, index, alpha };
}

export function isSettled(layout: Layout): boolean {
  return layout.alpha < ALPHA_MIN;
}

export function reheat(layout: Layout, alpha = 0.3): void {
  layout.alpha = Math.max(layout.alpha, alpha);
}

/** One tick. */
export function stepLayout(layout: Layout): void {
  const { nodes, links } = layout;
  const alpha = layout.alpha;
  const count = nodes.length;
  for (let i = 0; i < count; i++) {
    const a = nodes[i]!;
    for (let j = i + 1; j < count; j++) {
      const b = nodes[j]!;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      if (dx === 0 && dy === 0) {
        // Coincident nodes get a deterministic nudge apart.
        dx = (j - i) * 1e-3;
        dy = (i - j) * 1e-3;
      }
      const distance2 = Math.max(dx * dx + dy * dy, 1);
      const force = (REPULSION * alpha) / distance2;
      a.vx += dx * force;
      a.vy += dy * force;
      b.vx -= dx * force;
      b.vy -= dy * force;
    }
  }
  for (const link of links) {
    const source = nodes[link.source]!;
    const target = nodes[link.target]!;
    const dx = target.x + target.vx - source.x - source.vx || 1e-3;
    const dy = target.y + target.vy - source.y - source.vy || 1e-3;
    const length = Math.sqrt(dx * dx + dy * dy);
    const strength = 1 / Math.min(source.degree, target.degree);
    const pull = ((length - LINK_DISTANCE) / length) * alpha * strength;
    const bias = source.degree / (source.degree + target.degree);
    target.vx -= dx * pull * bias;
    target.vy -= dy * pull * bias;
    source.vx += dx * pull * (1 - bias);
    source.vy += dy * pull * (1 - bias);
  }
  for (const node of nodes) {
    node.vx -= node.x * CENTER_STRENGTH * alpha;
    node.vy -= node.y * CENTER_STRENGTH * alpha;
    if (node.fixed) {
      node.x = node.fixed.x;
      node.y = node.fixed.y;
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx *= 1 - VELOCITY_DECAY;
    node.vy *= 1 - VELOCITY_DECAY;
    node.x += node.vx;
    node.y += node.vy;
  }
  layout.alpha += (0 - layout.alpha) * ALPHA_DECAY;
}

/** Steps until the layout rests or `maxTicks` runs out; returns the ticks taken. */
export function settleLayout(layout: Layout, maxTicks = 400): number {
  let ticks = 0;
  while (!isSettled(layout) && ticks < maxTicks) {
    stepLayout(layout);
    ticks++;
  }
  return ticks;
}

export function nodeRadius(kind: SecondBrainNodeKind, degree: number): number {
  return kind === "project" ? 9 : 3.5 + Math.min(7, Math.sqrt(degree) * 1.6);
}

/** The topmost node under a point in layout coordinates, within `slop` of its edge. */
export function nodeAt(
  layout: Layout,
  kinds: ReadonlyArray<SecondBrainNodeKind>,
  x: number,
  y: number,
  slop: number,
): number {
  for (let i = layout.nodes.length - 1; i >= 0; i--) {
    const node = layout.nodes[i]!;
    const reach = nodeRadius(kinds[i]!, node.degree) + slop;
    if ((node.x - x) ** 2 + (node.y - y) ** 2 <= reach * reach) return i;
  }
  return -1;
}

export function layoutBounds(layout: Layout) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const node of layout.nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  return layout.nodes.length === 0 ? null : { minX, minY, maxX, maxY };
}

/** The graph without the hidden kinds and their links. */
export function visibleGraph(
  graph: SecondBrainGraph,
  hidden: ReadonlySet<SecondBrainNodeKind>,
): SecondBrainGraph {
  const kept = new Set(graph.nodes.filter((node) => !hidden.has(node.kind)).map((node) => node.id));
  const edges = graph.edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  return { ...graph, nodes: graph.nodes.filter((node) => kept.has(node.id)), edges };
}

export function neighbors(graph: SecondBrainGraph, id: string): ReadonlySet<string> {
  const ids = new Set([id]);
  for (const edge of graph.edges) {
    if (edge.source === id) ids.add(edge.target);
    if (edge.target === id) ids.add(edge.source);
  }
  return ids;
}

export function matchingNodes(
  nodes: readonly SecondBrainGraphNode[],
  query: string,
): ReadonlySet<string> | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  return new Set(
    nodes.filter((node) => node.label.toLowerCase().includes(needle)).map((node) => node.id),
  );
}
