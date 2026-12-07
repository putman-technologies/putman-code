import type {
  SecondBrainGraph,
  SecondBrainGraphNode,
  SecondBrainNodeKind,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FocusIcon, SearchIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "../ui/button";
import { observeResize } from "~/lib/observeResize";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  createLayout,
  isSettled,
  layoutBounds,
  matchingNodes,
  neighbors,
  nodeAt,
  nodeRadius,
  reheat,
  settleLayout,
  stepLayout,
  visibleGraph,
  type Layout,
} from "./BrainGraph.logic";

const KINDS = [
  "note",
  "chat",
  "file",
  "tag",
  "project",
] as const satisfies readonly SecondBrainNodeKind[];
const KIND_COLOR: Record<SecondBrainNodeKind, string> = {
  note: "var(--primary)",
  chat: "var(--muted-foreground)",
  file: "var(--warning)",
  tag: "var(--success)",
  project: "var(--foreground)",
};

/** Obsidian-style map. The layout only animates while it is settling or a node is dragged. */
export function BrainGraph({
  graph,
  onOpen,
}: {
  readonly graph: SecondBrainGraph;
  readonly onOpen: (node: SecondBrainGraphNode) => void;
}) {
  const gt = useGT();
  const [hidden, setHidden] = useState<readonly SecondBrainNodeKind[]>([]);
  const [query, setQuery] = useState("");
  const visible = visibleGraph(graph, new Set(hidden));
  const highlighted = matchingNodes(visible.nodes, query);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<GraphView | null>(null);
  const open = useEffectEvent((node: SecondBrainGraphNode) => onOpen(node));
  const untitled = gt("Untitled chat");
  const label = useEffectEvent((node: SecondBrainGraphNode) =>
    node.kind === "tag" ? "#" + node.label : node.label || untitled,
  );
  const labels: Record<SecondBrainNodeKind, string> = {
    note: gt("Notes"),
    chat: gt("Chats"),
    file: gt("Files"),
    tag: gt("Tags"),
    project: gt("Project"),
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the canvas, its observers and its frame loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = createGraphView(canvas, open, label);
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the visible graph to the canvas layout
  useEffect(() => viewRef.current?.setGraph(visible), [visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repaints the canvas for a new search
  useEffect(() => viewRef.current?.setHighlight(highlighted), [highlighted]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <ToggleGroup
          aria-label={gt("Show on map")}
          variant="segmented"
          multiple
          value={KINDS.filter((kind) => !hidden.includes(kind))}
          onValueChange={(shown) => setHidden(KINDS.filter((kind) => !shown.includes(kind)))}
        >
          {KINDS.map((kind) => (
            <Toggle key={kind} value={kind}>
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{ background: KIND_COLOR[kind] }}
              />
              {labels[kind]}
            </Toggle>
          ))}
        </ToggleGroup>
        <InputGroup className="ms-auto w-full max-w-56">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            size="sm"
            type="search"
            aria-label={gt("Highlight on map")}
            placeholder={gt("Highlight…")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt("Fit map to view")}
          onClick={() => viewRef.current?.fit()}
        >
          <FocusIcon />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={gt("Map of {count} notes, chats, files and tags", {
            count: visible.nodes.length,
          })}
          className="absolute inset-0 size-full touch-none select-none"
        />
        {highlighted !== null && highlighted.size === 0 ? (
          <p className="pointer-events-none absolute start-3 top-3 text-xs text-muted-foreground">
            {gt("Nothing on the map matches.")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

interface GraphView {
  setGraph(graph: SecondBrainGraph): void;
  setHighlight(ids: ReadonlySet<string> | null): void;
  fit(): void;
  destroy(): void;
}

interface Palette {
  readonly kinds: Record<SecondBrainNodeKind, string>;
  readonly edge: string;
  readonly label: string;
  readonly background: string;
}

function readPalette(host: HTMLElement): Palette {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.append(probe);
  const color = (value: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const palette = {
    kinds: Object.fromEntries(KINDS.map((kind) => [kind, color(KIND_COLOR[kind])])) as Record<
      SecondBrainNodeKind,
      string
    >,
    edge: color("var(--muted-foreground)"),
    label: color("var(--foreground)"),
    background: color("var(--background)"),
  };
  probe.remove();
  return palette;
}

function createGraphView(
  canvas: HTMLCanvasElement,
  open: (node: SecondBrainGraphNode) => void,
  label: (node: SecondBrainGraphNode) => string,
): GraphView {
  const context = canvas.getContext("2d");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let graph: SecondBrainGraph = { enabled: true, truncated: false, nodes: [], edges: [] };
  let shape = "";
  let layout: Layout = createLayout([], []);
  let kinds: SecondBrainNodeKind[] = [];
  let highlight: ReadonlySet<string> | null = null;
  let hover = -1;
  let hoverNeighbors: ReadonlySet<string> | null = null;
  let palette = readPalette(canvas.parentElement ?? document.body);
  const view = { x: 0, y: 0, k: 1 };
  let width = 0;
  let height = 0;
  let frame = 0;
  let fitPending = false;
  let pointer: {
    id: number;
    startX: number;
    startY: number;
    node: number;
    moved: boolean;
    viewX: number;
    viewY: number;
  } | null = null;

  const toLayout = (clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - width / 2 - view.x) / view.k,
      y: (clientY - rect.top - height / 2 - view.y) / view.k,
    };
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(tick);
  };
  const tick = () => {
    frame = 0;
    if (!isSettled(layout)) {
      const steps = layout.nodes.length > 400 ? 1 : layout.nodes.length > 150 ? 2 : 4;
      for (let step = 0; step < steps && !isSettled(layout); step++) stepLayout(layout);
    }
    draw();
    // Idle maps schedule nothing: frames run only while the layout is still moving.
    if (!isSettled(layout)) schedule();
  };

  const draw = () => {
    if (!context || width === 0 || height === 0) return;
    const ratio = window.devicePixelRatio || 1;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const focus = hoverNeighbors ?? highlight;
    const isFocused = (id: string) => focus === null || focus.has(id);
    const screen = (index: number) => {
      const node = layout.nodes[index]!;
      return {
        x: width / 2 + view.x + node.x * view.k,
        y: height / 2 + view.y + node.y * view.k,
      };
    };
    context.lineWidth = 1;
    for (const link of layout.links) {
      const source = layout.nodes[link.source]!;
      const target = layout.nodes[link.target]!;
      const active = hover >= 0 && (link.source === hover || link.target === hover);
      context.globalAlpha = active
        ? 0.9
        : focus !== null && !(isFocused(source.id) && isFocused(target.id))
          ? 0.06
          : 0.28;
      context.strokeStyle = active ? palette.kinds[kinds[hover]!] : palette.edge;
      const a = screen(link.source);
      const b = screen(link.target);
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.stroke();
    }
    const showAllLabels = view.k >= 0.9 && layout.nodes.length <= 250;
    context.font = "11px system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "top";
    layout.nodes.forEach((node, index) => {
      const data = graph.nodes[index]!;
      const kind = kinds[index]!;
      const { x, y } = screen(index);
      const radius = nodeRadius(kind, node.degree) * Math.max(0.6, Math.min(view.k, 1.6));
      if (
        x < -radius - 80 ||
        y < -radius - 20 ||
        x > width + radius + 80 ||
        y > height + radius + 40
      )
        return;
      const focused = isFocused(node.id);
      context.globalAlpha = focused ? 1 : 0.18;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      if (data.missing) {
        context.fillStyle = palette.background;
        context.fill();
        context.setLineDash([2, 2]);
        context.strokeStyle = palette.kinds[kind];
        context.stroke();
        context.setLineDash([]);
      } else {
        context.fillStyle = palette.kinds[kind];
        context.fill();
      }
      if (index === hover) {
        context.lineWidth = 2;
        context.strokeStyle = palette.label;
        context.stroke();
        context.lineWidth = 1;
      }
      const labelled =
        index === hover ||
        (focus !== null && focus.has(node.id)) ||
        kind === "project" ||
        (showAllLabels && (kind !== "chat" || layout.nodes.length <= 60)) ||
        node.degree >= 6;
      if (!labelled) return;
      const text = label(data);
      context.globalAlpha = focused ? (index === hover ? 1 : 0.85) : 0.2;
      context.fillStyle = palette.label;
      context.fillText(text.length > 36 ? text.slice(0, 35) + "…" : text, x, y + radius + 3);
    });
    context.globalAlpha = 1;
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    if (fitPending) fit();
    draw();
  };
  const stopObservingSize = observeResize(canvas, resize);
  resize();
  const repaint = () => {
    palette = readPalette(canvas.parentElement ?? document.body);
    draw();
  };
  const themeObserver = new MutationObserver(repaint);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });
  const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
  colorScheme.addEventListener("change", repaint);

  const setHover = (index: number) => {
    if (index === hover) return;
    hover = index;
    hoverNeighbors = index < 0 ? null : neighbors(graph, layout.nodes[index]!.id);
    canvas.style.cursor = index < 0 ? "" : "pointer";
    schedule();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const point = toLayout(event.clientX, event.clientY);
    canvas.setPointerCapture(event.pointerId);
    pointer = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      node: nodeAt(layout, kinds, point.x, point.y, 4 / view.k),
      moved: false,
      viewX: view.x,
      viewY: view.y,
    };
  };
  const onPointerMove = (event: PointerEvent) => {
    const point = toLayout(event.clientX, event.clientY);
    if (!pointer || pointer.id !== event.pointerId) {
      setHover(nodeAt(layout, kinds, point.x, point.y, 4 / view.k));
      return;
    }
    const dx = event.clientX - pointer.startX;
    const dy = event.clientY - pointer.startY;
    if (!pointer.moved && dx * dx + dy * dy < 16) return;
    pointer.moved = true;
    if (pointer.node >= 0) {
      layout.nodes[pointer.node]!.fixed = point;
      reheat(layout);
    } else {
      view.x = pointer.viewX + dx;
      view.y = pointer.viewY + dy;
    }
    schedule();
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId) return;
    const { node, moved } = pointer;
    pointer = null;
    if (node >= 0) layout.nodes[node]!.fixed = null;
    if (!moved && node >= 0) open(graph.nodes[node]!);
    schedule();
  };
  const onPointerLeave = () => {
    if (!pointer) setHover(-1);
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const cx = event.clientX - rect.left - width / 2;
    const cy = event.clientY - rect.top - height / 2;
    const k = Math.min(4, Math.max(0.1, view.k * Math.exp(-event.deltaY * 0.0015)));
    view.x = cx - ((cx - view.x) * k) / view.k;
    view.y = cy - ((cy - view.y) * k) / view.k;
    view.k = k;
    schedule();
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  function fit() {
    const bounds = layoutBounds(layout);
    fitPending = width === 0;
    if (!bounds || fitPending) return;
    const spanX = Math.max(bounds.maxX - bounds.minX, 1);
    const spanY = Math.max(bounds.maxY - bounds.minY, 1);
    view.k = Math.min(2, Math.max(0.1, Math.min((width - 80) / spanX, (height - 80) / spanY)));
    view.x = -((bounds.minX + bounds.maxX) / 2) * view.k;
    view.y = -((bounds.minY + bounds.maxY) / 2) * view.k;
    schedule();
  }

  return {
    setGraph(next) {
      const nextShape = shapeOf(next);
      if (nextShape === shape) {
        // A refetch with the same nodes and links keeps the layout still.
        graph = next;
        schedule();
        return;
      }
      shape = nextShape;
      const firstGraph = layout.nodes.length === 0;
      const previous = new Map(layout.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
      graph = next;
      kinds = next.nodes.map((node) => node.kind);
      layout = createLayout(
        next.nodes.map((node) => node.id),
        next.edges,
        previous,
      );
      hover = -1;
      hoverNeighbors = null;
      if (reducedMotion.matches) settleLayout(layout);
      else if (firstGraph) {
        // Lay most of it out before the first paint so the map opens framed, not drifting.
        const count = Math.max(1, layout.nodes.length);
        settleLayout(layout, Math.floor(3e7 / (count * count)));
      }
      if (firstGraph) fit();
      schedule();
    },
    setHighlight(ids) {
      highlight = ids;
      schedule();
    },
    fit,
    destroy() {
      if (frame !== 0) cancelAnimationFrame(frame);
      stopObservingSize();
      themeObserver.disconnect();
      colorScheme.removeEventListener("change", repaint);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
}

function shapeOf(graph: SecondBrainGraph): string {
  return JSON.stringify([
    graph.nodes.map((node) => node.id),
    graph.edges.map((edge) => [edge.source, edge.target]),
  ]);
}
