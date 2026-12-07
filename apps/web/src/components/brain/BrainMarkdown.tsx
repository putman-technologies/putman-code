import { parseSecondBrainText, type SecondBrainLink } from "@t3tools/shared/secondBrainLinks";
import { createContext, use, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "~/lib/utils";

const LINK_HREF = /^#brain-link-(\d+)$/;

interface BrainLinks {
  readonly links: readonly SecondBrainLink[];
  readonly exists: (link: SecondBrainLink) => boolean;
  readonly open: (link: SecondBrainLink) => void;
}
const BrainLinksContext = createContext<BrainLinks>({
  links: [],
  exists: () => false,
  open: () => {},
});

function BrainAnchor({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  const { links, exists, open } = use(BrainLinksContext);
  const link = links[Number(LINK_HREF.exec(href ?? "")?.[1] ?? -1)];
  if (link)
    return (
      <button
        type="button"
        className={cn(
          "cursor-pointer rounded-sm font-medium underline-offset-2 hover:underline",
          link.kind === "tag" ? "text-success-foreground" : "text-primary",
          !exists(link) && "underline decoration-dashed opacity-70",
        )}
        onClick={() => open(link)}
      >
        {children}
      </button>
    );
  return /^https?:\/\//i.test(href ?? "") ? (
    <a className="text-primary underline" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

const components: Components = { img: () => null, a: BrainAnchor };

/** Markdown preview where wikilinks and #tags are buttons that open their target. */
export function BrainMarkdown({
  body,
  linkLabel,
  linkExists,
  onOpenLink,
}: {
  readonly body: string;
  readonly linkLabel: (link: SecondBrainLink, alias: string | null) => string;
  readonly linkExists: (link: SecondBrainLink) => boolean;
  readonly onOpenLink: (link: SecondBrainLink) => void;
}) {
  const links: SecondBrainLink[] = [];
  const markdown = parseSecondBrainText(body)
    .map((segment) => {
      if (segment.type === "text") return segment.text;
      links.push(segment.link);
      const label = linkLabel(segment.link, segment.alias).replace(/[[\]\\]/g, "\\$&");
      return `[${label}](#brain-link-${links.length - 1})`;
    })
    .join("");
  return (
    <BrainLinksContext value={{ links, exists: linkExists, open: onOpenLink }}>
      <div className="text-sm leading-6 [&_blockquote]:border-l-2 [&_blockquote]:ps-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:mt-4 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:ps-5 [&_p]:my-2 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_table]:my-2 [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_ul]:list-disc [&_ul]:ps-5">
        <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={components}>
          {markdown}
        </ReactMarkdown>
      </div>
    </BrainLinksContext>
  );
}
