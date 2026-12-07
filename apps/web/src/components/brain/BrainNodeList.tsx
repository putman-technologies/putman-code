import type { SecondBrainGraphNode, SecondBrainNodeKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  BrainIcon,
  FileTextIcon,
  HashIcon,
  MessageSquareIcon,
  PaperclipIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";

const BRAIN_KIND_ICON: Record<SecondBrainNodeKind, LucideIcon> = {
  project: BrainIcon,
  note: FileTextIcon,
  chat: MessageSquareIcon,
  file: PaperclipIcon,
  tag: HashIcon,
};

export function useBrainNodeLabel() {
  const gt = useGT();
  return (node: SecondBrainGraphNode) =>
    node.kind === "tag"
      ? "#" + node.label
      : node.label || (node.kind === "chat" ? gt("Untitled chat") : node.ref);
}

export function BrainNodeButton({
  node,
  selected = false,
  detail,
  onOpen,
}: {
  readonly node: SecondBrainGraphNode;
  readonly selected?: boolean;
  readonly detail?: string | undefined;
  readonly onOpen: (node: SecondBrainGraphNode) => void;
}) {
  const label = useBrainNodeLabel();
  const Icon = BRAIN_KIND_ICON[node.kind];
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-start text-sm hover:bg-accent",
        selected && "bg-accent font-medium",
        node.missing && "text-muted-foreground italic",
      )}
      onClick={() => onOpen(node)}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label(node)}</span>
      {detail ? <span className="shrink-0 text-xs text-muted-foreground">{detail}</span> : null}
    </button>
  );
}

export function BrainNodeList({
  title,
  nodes,
  onOpen,
}: {
  readonly title: string;
  readonly nodes: readonly SecondBrainGraphNode[];
  readonly onOpen: (node: SecondBrainGraphNode) => void;
}) {
  return (
    <section className="grid gap-1">
      <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
      <ul className="grid gap-0.5">
        {nodes.map((node) => (
          <li key={node.id}>
            <BrainNodeButton node={node} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </section>
  );
}
