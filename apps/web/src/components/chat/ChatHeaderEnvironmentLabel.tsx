import { useAtomValue } from "@effect/atom-react";
import { environmentPresentationLabel } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, Var } from "gt-react";

import { environmentCatalog } from "../../connection/catalog";
import { useEnvironmentPresentation } from "../../state/presentation";

/**
 * "on putman-01" after the thread title. Shown only while more than one environment is turned
 * on, counting ones that are reconnecting, so the label does not flicker with a connection.
 */
export function ChatHeaderEnvironmentLabel({ environmentId }: { environmentId: EnvironmentId }) {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const { presentation } = useEnvironmentPresentation(environmentId);
  const enabledCount = [...catalog.entries.values()].filter((entry) => entry.enabled).length;
  if (presentation === null || enabledCount < 2) return null;
  return (
    <span
      data-breadcrumb-environment
      className="ms-1.5 max-w-40 shrink-0 truncate font-normal text-muted-foreground"
    >
      <T>
        on <Var>{environmentPresentationLabel(presentation)}</Var>
      </T>
    </span>
  );
}
