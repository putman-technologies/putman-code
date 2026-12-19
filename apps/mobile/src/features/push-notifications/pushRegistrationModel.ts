export type PushPermissionStatus = "granted" | "denied" | "undetermined";

export interface PushPermission {
  readonly status: PushPermissionStatus;
  readonly canAskAgain: boolean;
}

/** What an environment said the last time this phone registered with it. */
export type EnvironmentPushStatus =
  | { readonly state: "registering" }
  | { readonly state: "registered"; readonly pushAvailable: boolean }
  /** The server predates phone notifications and does not know the methods. */
  | { readonly state: "unsupported" }
  | { readonly state: "failed"; readonly message: string };

/** The connection session and token a registration (or unregistration) was last sent for. */
export interface PushSessionMark {
  readonly generation: number;
  readonly token: string;
}

function unsent<Id extends string>(
  sessions: ReadonlyMap<Id, number>,
  sent: ReadonlyMap<Id, PushSessionMark>,
  token: string,
): Id[] {
  return [...sessions].flatMap(([environmentId, generation]) => {
    const mark = sent.get(environmentId);
    return mark?.generation === generation && mark.token === token ? [] : [environmentId];
  });
}

/**
 * Which connected environments to tell about this phone now. Each one hears once per connection
 * session and token: a reconnect starts a new session, and Firebase can replace the token.
 * Turned off, environments that connect are told to forget the phone instead, so a server that
 * was offline when the switch went off stops sending too.
 */
export function planPushSync<Id extends string>(input: {
  readonly enabled: boolean;
  readonly permission: PushPermission | null;
  readonly token: string | null;
  /** Connected environments, each with its connection session count. */
  readonly sessions: ReadonlyMap<Id, number>;
  readonly registered: ReadonlyMap<Id, PushSessionMark>;
  readonly unregistered: ReadonlyMap<Id, PushSessionMark>;
}): { readonly register: readonly Id[]; readonly unregister: readonly Id[] } {
  if (input.token === null) return { register: [], unregister: [] };
  if (!input.enabled) {
    return { register: [], unregister: unsent(input.sessions, input.unregistered, input.token) };
  }
  if (input.permission?.status !== "granted") return { register: [], unregister: [] };
  return { register: unsent(input.sessions, input.registered, input.token), unregister: [] };
}

/**
 * Whether to show Android's notification permission prompt without the user asking: once, the
 * first time the app is connected to a server with notifications on.
 */
export function shouldAskForPushPermission(input: {
  readonly enabled: boolean;
  readonly permission: PushPermission | null;
  readonly alreadyAsked: boolean;
  readonly connectedEnvironments: number;
}): boolean {
  return (
    input.enabled &&
    input.permission !== null &&
    input.permission.status !== "granted" &&
    input.permission.canAskAgain &&
    !input.alreadyAsked &&
    input.connectedEnvironments > 0
  );
}

export type PushStatusSummary = "off" | "permission-denied" | "server-unavailable" | "on";

export function pushStatusSummary(input: {
  readonly enabled: boolean;
  readonly permission: PushPermission | null;
  readonly connectedEnvironmentIds: readonly string[];
  readonly statuses: ReadonlyMap<string, EnvironmentPushStatus>;
}): PushStatusSummary {
  if (!input.enabled) return "off";
  const permission = input.permission;
  if (
    permission !== null &&
    (permission.status === "denied" ||
      (permission.status === "undetermined" && !permission.canAskAgain))
  ) {
    return "permission-denied";
  }
  const cannotSend = (environmentId: string) => {
    const status = input.statuses.get(environmentId);
    return (
      status?.state === "unsupported" || (status?.state === "registered" && !status.pushAvailable)
    );
  };
  return input.connectedEnvironmentIds.length > 0 && input.connectedEnvironmentIds.every(cannotSend)
    ? "server-unavailable"
    : "on";
}

/** An older server answers methods it does not know with this defect. */
export function isUnknownMethodFailure(message: string): boolean {
  return /unknown request tag/i.test(message);
}
