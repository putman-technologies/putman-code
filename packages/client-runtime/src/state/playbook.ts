import {
  WS_METHODS,
  type PlaybookErrorReason,
  type PlaybookSyncErrorCode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

const SYNC_POLL_MS = 2_000;

/**
 * Engineering Playbook reads and actions for one environment. Every action bumps that
 * environment's revision, so the library, history and assessments there refetch once. Nothing
 * here is persisted on the device: private prompts stay on the server.
 */
export function createPlaybookAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const revision = Atom.family((_environmentId: string) => Atom.make(0).pipe(Atom.keepAlive));
  const refreshTrigger = ({ environmentId }: { readonly environmentId: string }) =>
    revision(environmentId);
  const query = <Tag extends Parameters<typeof createEnvironmentRpcQueryAtomFamily>[1]["tag"]>(
    tag: Tag,
    label: string,
  ) => createEnvironmentRpcQueryAtomFamily(runtime, { tag, label, staleTimeMs: 0, refreshTrigger });
  const scheduler = createAtomCommandScheduler();
  const command = <
    Tag extends
      | typeof WS_METHODS.playbookSetFavorite
      | typeof WS_METHODS.playbookRecordInsert
      | typeof WS_METHODS.playbookSync
      | typeof WS_METHODS.playbookStartAssessment
      | typeof WS_METHODS.playbookCancelAssessment
      | typeof WS_METHODS.playbookContinueAssessment
      | typeof WS_METHODS.playbookConfigure
      | typeof WS_METHODS.playbookProposeChange,
  >(
    tag: Tag,
    label: string,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      tag,
      label,
      scheduler,
      concurrency: {
        mode: "serial" as const,
        key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
      },
      onSettled: (target, registry) =>
        Effect.sync(() => registry.update(revision(target.environmentId), (value) => value + 1)),
    });
  return {
    // A sync started elsewhere (saving settings, the background schedule) finishes on its own, so
    // these look again until it does.
    library: createEnvironmentRpcQueryAtomFamily(runtime, {
      tag: WS_METHODS.playbookLibrary,
      label: "playbook:library",
      staleTimeMs: 0,
      refreshTrigger,
      refreshIntervalMs: SYNC_POLL_MS,
      isFinal: (result) => result.state !== "ready" || !result.sync.running,
    }),
    workflow: query(WS_METHODS.playbookWorkflow, "playbook:workflow"),
    history: query(WS_METHODS.playbookHistory, "playbook:history"),
    findings: query(WS_METHODS.playbookFindings, "playbook:findings"),
    // A running assessment moves on its own, so its views look again until it stops.
    assessments: createEnvironmentRpcQueryAtomFamily(runtime, {
      tag: WS_METHODS.playbookAssessments,
      label: "playbook:assessments",
      staleTimeMs: 0,
      refreshTrigger,
      refreshIntervalMs: 10_000,
      isFinal: (result) => result.assessments.every((item) => item.status !== "running"),
    }),
    assessment: createEnvironmentRpcQueryAtomFamily(runtime, {
      tag: WS_METHODS.playbookAssessment,
      label: "playbook:assessment",
      staleTimeMs: 0,
      refreshTrigger,
      refreshIntervalMs: 5_000,
      isFinal: (detail) => detail.assessment.status !== "running",
    }),
    adminOverview: createEnvironmentRpcQueryAtomFamily(runtime, {
      tag: WS_METHODS.playbookAdminOverview,
      label: "playbook:admin-overview",
      staleTimeMs: 0,
      refreshTrigger,
      refreshIntervalMs: SYNC_POLL_MS,
      isFinal: (overview) => !overview.sync.running,
    }),
    setFavorite: command(WS_METHODS.playbookSetFavorite, "playbook:set-favorite"),
    recordInsert: command(WS_METHODS.playbookRecordInsert, "playbook:record-insert"),
    sync: command(WS_METHODS.playbookSync, "playbook:sync"),
    startAssessment: command(WS_METHODS.playbookStartAssessment, "playbook:start-assessment"),
    cancelAssessment: command(WS_METHODS.playbookCancelAssessment, "playbook:cancel-assessment"),
    continueAssessment: command(
      WS_METHODS.playbookContinueAssessment,
      "playbook:continue-assessment",
    ),
    configure: command(WS_METHODS.playbookConfigure, "playbook:configure"),
    proposeChange: command(WS_METHODS.playbookProposeChange, "playbook:propose-change"),
  };
}

const errorMessages = {
  unavailable: msg("The Engineering Playbook isn't available to this device."),
  forbidden: msg("Only a playbook administrator can do that."),
  "not-found": msg("That workflow is no longer in the playbook."),
  "not-synced": msg("The playbook hasn't been synced yet."),
  "stale-revision": msg("The playbook changed since you opened this. Review it again."),
  "draft-not-allowed": msg("Workflows still in review can't be run from this device."),
  retired: msg("Retired and rejected workflows can't be run."),
  "invalid-input": msg("Some of these values aren't valid."),
  "sync-failed": msg("The playbook couldn't be synced."),
  "proposal-failed": msg("The change couldn't be opened as a pull request."),
  "launch-failed": msg("The assessment couldn't start its threads."),
} satisfies Record<PlaybookErrorReason, string>;

/** The sentence for a playbook failure, with the server's detail when it sent one. */
export function playbookErrorMessage(error: unknown, resolve: M = mFallback): string {
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  return resolve(
    typeof reason === "string" && Object.hasOwn(errorMessages, reason)
      ? errorMessages[reason as PlaybookErrorReason]
      : errorMessages.unavailable,
  );
}

const syncErrorMessages = {
  "not-configured": msg("No playbook repository is set up."),
  "unsupported-host": msg("This server can't read playbooks from that host."),
  "not-found": msg(
    "The repository or branch wasn't found, or this server's GitHub account can't see it.",
  ),
  unauthorized: msg("GitHub refused this server's credential. Check Settings → Source control."),
  "rate-limited": msg("GitHub is rate limiting this server. Try again later."),
  "invalid-catalog": msg("catalog.json didn't pass validation, so the last good version is kept."),
  "too-large": msg("The playbook is larger than this server reads."),
  network: msg("GitHub couldn't be reached."),
  failed: msg("The sync failed."),
} satisfies Record<PlaybookSyncErrorCode, string>;

export function playbookSyncErrorMessage(code: PlaybookSyncErrorCode, resolve: M = mFallback) {
  return resolve(syncErrorMessages[code]);
}
