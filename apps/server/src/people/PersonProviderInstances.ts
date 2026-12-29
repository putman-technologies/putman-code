import {
  type PersonId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerSettings,
} from "@t3tools/contracts";

/** The drivers a member can be bound to (PersonEnvironment.unboundDriverReason). */
const PERSON_DRIVERS = [
  { driver: "claudeAgent", prefix: "claude" },
  { driver: "codex", prefix: "codex" },
] as const;

/**
 * A new member's own Claude and ChatGPT (Codex) instances, so Welcome can sign them in as
 * themselves. Ids carry the start of the person id, so two members never share one, and an id
 * already in settings is left as the owner set it.
 */
export const personProviderInstances = (
  personId: PersonId,
  settings: Pick<ServerSettings, "providerInstances">,
): ReadonlyArray<ProviderInstanceMutation> =>
  PERSON_DRIVERS.flatMap(({ driver, prefix }) => {
    const instanceId = ProviderInstanceId.make(`${prefix}-${personId.slice(0, 8)}`);
    return Object.hasOwn(settings.providerInstances, instanceId)
      ? []
      : [
          {
            operation: "create" as const,
            instanceId,
            instance: { driver: ProviderDriverKind.make(driver), personId },
          },
        ];
  });
