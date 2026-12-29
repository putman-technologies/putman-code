import {
  type OwnAgentDriver,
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
] as const satisfies ReadonlyArray<{ readonly driver: OwnAgentDriver; readonly prefix: string }>;

const baseInstanceId = (personId: PersonId, prefix: string) => `${prefix}-${personId.slice(0, 8)}`;

const createMutation = (
  instanceId: string,
  driver: OwnAgentDriver,
  personId: PersonId,
): ProviderInstanceMutation => ({
  operation: "create",
  instanceId: ProviderInstanceId.make(instanceId),
  instance: { driver: ProviderDriverKind.make(driver), personId },
});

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
    const instanceId = baseInstanceId(personId, prefix);
    return Object.hasOwn(settings.providerInstances, instanceId)
      ? []
      : [createMutation(instanceId, driver, personId)];
  });

/** Whether the member already has an instance of this driver bound to them. */
export const hasOwnAgent = (
  personId: PersonId,
  driver: OwnAgentDriver,
  settings: Pick<ServerSettings, "providerInstances">,
): boolean =>
  Object.values(settings.providerInstances).some(
    (instance) => instance.personId === personId && instance.driver === driver,
  );

/**
 * The instance a member adds for themselves: the id a new member would get, or the first free one
 * after it when the owner kept that id for something else.
 */
export const ownAgentInstance = (
  personId: PersonId,
  driver: OwnAgentDriver,
  settings: Pick<ServerSettings, "providerInstances">,
): ProviderInstanceMutation => {
  const prefix = PERSON_DRIVERS.find((entry) => entry.driver === driver)?.prefix ?? driver;
  const base = baseInstanceId(personId, prefix);
  let instanceId = base;
  for (let n = 2; Object.hasOwn(settings.providerInstances, instanceId); n += 1) {
    instanceId = `${base}-${n}`;
  }
  return createMutation(instanceId, driver, personId);
};
