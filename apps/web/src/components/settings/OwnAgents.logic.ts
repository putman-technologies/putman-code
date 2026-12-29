import type {
  OwnAgentDriver,
  PersonId,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts";

/** One of each: its sign-in lives in the teammate's own folder (people.ts, OwnAgentDriver). */
export const OWN_AGENT_DRIVERS: ReadonlyArray<OwnAgentDriver> = ["claudeAgent", "codex"];

export const ownAgentLabel = (driver: OwnAgentDriver) =>
  driver === "claudeAgent" ? "Claude" : "ChatGPT";

/** The teammate's own Claude and ChatGPT among the instances, and which of the two is missing. */
export function ownAgentsOf(
  instances: Readonly<Record<string, ProviderInstanceConfig>> | undefined,
  selfPersonId: PersonId | undefined,
): {
  readonly own: ReadonlyMap<OwnAgentDriver, ProviderInstanceId>;
  readonly missing: ReadonlyArray<OwnAgentDriver>;
} {
  const own = new Map<OwnAgentDriver, ProviderInstanceId>();
  if (selfPersonId !== undefined) {
    for (const [instanceId, instance] of Object.entries(instances ?? {})) {
      const driver = OWN_AGENT_DRIVERS.find((candidate) => candidate === instance.driver);
      if (driver !== undefined && instance.personId === selfPersonId && !own.has(driver)) {
        own.set(driver, instanceId as ProviderInstanceId);
      }
    }
  }
  return { own, missing: OWN_AGENT_DRIVERS.filter((driver) => !own.has(driver)) };
}
