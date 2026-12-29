import { useAtomValue } from "@effect/atom-react";
import { offersOwnAgents } from "@t3tools/client-runtime/state/people";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OwnAgentDriver } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { peopleEnvironment, useEnvironmentPeople } from "~/state/people";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { OWN_AGENT_DRIVERS, ownAgentLabel as agentLabel, ownAgentsOf } from "./OwnAgents.logic";
import { reportPeopleFailure } from "./PeopleSettings";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

/**
 * A teammate's own Claude and ChatGPT on one environment, and adding or removing them. Off for the
 * owner and on servers that predate it, which leave adding agents to the owner.
 */
function useOwnAgents(environmentId: EnvironmentId) {
  const gt = useGT();
  const selfPersonId = useEnvironmentPeople(environmentId)?.selfPersonId;
  const offered = useAtomValue(serverEnvironment.configValueAtom(environmentId), offersOwnAgents);
  // A member's settings carry only the instances bound to them.
  const instances = useEnvironmentSettings(environmentId, (settings) => settings.providerInstances);
  const ownAgent = useAtomCommand(peopleEnvironment.ownAgent, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const enabled = offered && selfPersonId !== undefined;
  const { own, missing } = ownAgentsOf(instances, selfPersonId);

  const run = async (
    input: Parameters<typeof ownAgent>[0]["input"],
    failureTitle: string,
  ): Promise<void> => {
    // A command reports its failure in the result; it never throws.
    setBusy(true);
    const result = await ownAgent({ environmentId, input });
    setBusy(false);
    reportPeopleFailure(result, failureTitle);
    if (result._tag === "Success") void refreshProviders({ environmentId, input: {} });
  };
  const add = (driver: OwnAgentDriver) =>
    run({ operation: "add", driver }, gt`Could not add your ${{ agent: agentLabel(driver) }}`);
  const remove = async (driver: OwnAgentDriver) => {
    const instanceId = own.get(driver);
    if (instanceId === undefined) return;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        gt`Remove your ${{ agent: agentLabel(driver) }} from this server? You can add it again later and sign in once more.`,
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) return;
    await run(
      { operation: "remove", instanceId },
      gt`Could not remove your ${{ agent: agentLabel(driver) }}`,
    );
  };
  return { enabled, own, missing, busy, add, remove };
}

/** Settings → Providers for a teammate: their own Claude and ChatGPT, added or removed here. */
export function OwnAgentsGroup({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const agents = useOwnAgents(environmentId);
  if (!agents.enabled) return null;
  return (
    <SettingsGroup divided={false} className="overflow-hidden" data-testid="own-agents">
      <SettingsRow
        title={gt`Your agents`}
        description={gt`Your agents run on your own accounts. Add your Claude or ChatGPT here, then sign in to it below. To add anything else, ask the owner of ${{ server: environmentLabel }}.`}
        control={
          <div className="flex flex-wrap justify-end gap-2">
            {OWN_AGENT_DRIVERS.map((driver) =>
              agents.own.has(driver) ? (
                <Button
                  key={driver}
                  size="xs"
                  variant="outline"
                  disabled={agents.busy}
                  onClick={() => void agents.remove(driver)}
                >
                  {gt`Remove ${{ agent: agentLabel(driver) }}`}
                </Button>
              ) : (
                <Button
                  key={driver}
                  size="xs"
                  disabled={agents.busy}
                  onClick={() => void agents.add(driver)}
                >
                  <PlusIcon />
                  {gt`Add ${{ agent: agentLabel(driver) }}`}
                </Button>
              ),
            )}
          </div>
        }
      />
    </SettingsGroup>
  );
}

/** Welcome for a teammate: add whichever of their own Claude and ChatGPT is missing. */
export function OwnAgentAddButtons({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const agents = useOwnAgents(environmentId);
  if (!agents.enabled || agents.missing.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pl-8" data-testid="own-agent-add">
      {agents.missing.map((driver) => (
        <Button
          key={driver}
          size="xs"
          variant="outline"
          disabled={agents.busy}
          onClick={() => void agents.add(driver)}
        >
          <PlusIcon />
          {gt`Add your ${{ agent: agentLabel(driver) }}`}
        </Button>
      ))}
    </div>
  );
}
