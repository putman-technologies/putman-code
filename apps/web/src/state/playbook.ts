import { useAtomValue } from "@effect/atom-react";
import { createPlaybookAtoms } from "@t3tools/client-runtime/state/playbook";
import {
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PlaybookWorkflowId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments, usePrimaryEnvironmentId } from "./environments";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentsWithScope } from "./session";

/**
 * The Engineering Playbook on each environment. Prompts are read from the server on demand and
 * never stored on this device.
 */
export const playbook = createPlaybookAtoms(connectionAtomRuntime);

type WorkflowDetailResult =
  ReturnType<typeof playbook.workflow> extends Atom.Atom<infer Result> ? Result : never;

const workflowDetailsFamily = Atom.family((key: string) => {
  const { environmentId, workflowIds } = JSON.parse(key) as {
    readonly environmentId: EnvironmentId;
    readonly workflowIds: ReadonlyArray<PlaybookWorkflowId>;
  };
  return Atom.make((get): ReadonlyArray<WorkflowDetailResult> =>
    workflowIds.map((workflowId) =>
      get(playbook.workflow({ environmentId, input: { workflowId } })),
    ),
  ).pipe(Atom.withLabel(`playbook:workflow-details:${key}`));
});

const NO_WORKFLOW_DETAILS = Atom.make<ReadonlyArray<WorkflowDetailResult>>([]).pipe(
  Atom.withLabel("playbook:workflow-details:none"),
);

/** Every listed workflow's file, read together for an assessment's parameters. */
export function usePlaybookWorkflowDetails(
  environmentId: EnvironmentId | null,
  workflowIds: ReadonlyArray<PlaybookWorkflowId>,
) {
  const results = useAtomValue(
    environmentId === null || workflowIds.length === 0
      ? NO_WORKFLOW_DETAILS
      : workflowDetailsFamily(JSON.stringify({ environmentId, workflowIds })),
  );
  return {
    pending: results.some((result) => result._tag === "Initial"),
    failure: results.find((result) => result._tag === "Failure") ?? null,
    details: results.flatMap((result) => (AsyncResult.isSuccess(result) ? [result.value] : [])),
  };
}

/** The library on one environment, or nothing while there is no environment to ask. */
export function usePlaybookLibrary(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : playbook.library({ environmentId, input: {} }),
  );
}

/**
 * Whether the primary environment offers this device a playbook. `unavailable` reads the same
 * with or without a library there, so the entry points stay hidden alike in both cases.
 */
export function usePrimaryPlaybookOffered(): boolean {
  const library = usePlaybookLibrary(usePrimaryEnvironmentId());
  return library.data !== null && library.data.state !== "unavailable";
}

/** Environments where this device may configure the playbook: settings and access writes. */
export function usePlaybookAdminEnvironmentIds(): ReadonlySet<EnvironmentId> {
  const { environments } = useEnvironments();
  const settings = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const access = useEnvironmentsWithScope(environments, AuthAccessWriteScope);
  return new Set([...settings].filter((environmentId) => access.has(environmentId)));
}
