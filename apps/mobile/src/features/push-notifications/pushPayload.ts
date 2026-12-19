import { PUSH_DATA_KIND_KEY } from "@t3tools/contracts";

type DataRecord = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): DataRecord | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return asRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as DataRecord)
    : null;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

function carriesAlertData(data: DataRecord): boolean {
  return (
    typeof data[PUSH_DATA_KIND_KEY] === "string" ||
    typeof data.deepLink === "string" ||
    (typeof data.environmentId === "string" && typeof data.threadId === "string")
  );
}

/**
 * The FCM `data` map of a notification as expo-notifications hands it over. Android delivers it
 * flat under `content.data` in the foreground, but a tap on a notification the system drew can
 * bring it stringified, nested under `data` or `body`, or only on the trigger's remote message.
 */
export function pushDataFromNotification(notification: unknown): DataRecord | null {
  const request = field(notification, "request");
  const content = field(request, "content");
  const data = asRecord(field(content, "data"));
  const candidates = [
    data,
    asRecord(field(data, "data")),
    asRecord(field(data, "body")),
    asRecord(field(data, "dataString")),
    asRecord(field(content, "dataString")),
    asRecord(field(field(field(request, "trigger"), "remoteMessage"), "data")),
  ];
  for (const candidate of candidates) {
    if (candidate !== null && carriesAlertData(candidate)) return candidate;
  }
  return data;
}

function encodeThreadDeepLink(environmentId: string, threadId: string): string | null {
  if (environmentId.length === 0 || threadId.length === 0) return null;
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

/** `/threads/<environmentId>/<threadId>` with each part encoded one way, or null. */
function normalizeThreadDeepLink(value: string): string | null {
  if (value.trim() !== value || value.startsWith("//")) return null;
  const parts = value.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "threads") return null;
  if (/[?#]/.test(value)) return null;
  try {
    return encodeThreadDeepLink(decodeURIComponent(parts[2]!), decodeURIComponent(parts[3]!));
  } catch {
    return null;
  }
}

/** The chat a notification opens, as an in-app path, or null when it names none. */
export function pushDeepLinkFromNotification(notification: unknown): string | null {
  const data = pushDataFromNotification(notification);
  if (data === null) return null;
  if (typeof data.deepLink === "string") {
    const deepLink = normalizeThreadDeepLink(data.deepLink);
    if (deepLink !== null) return deepLink;
  }
  return typeof data.environmentId === "string" && typeof data.threadId === "string"
    ? encodeThreadDeepLink(data.environmentId, data.threadId)
    : null;
}

/** The chat open at `pathname`, in the same form as a notification's deep link. */
export function threadDeepLinkOnScreen(pathname: string): string | null {
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  const match = /^\/threads\/([^/]+)\/([^/]+)\/?$/.exec(path);
  if (!match) return null;
  return normalizeThreadDeepLink(`/threads/${match[1]}/${match[2]}`);
}

function responseIdentifier(response: unknown): string | null {
  const identifier = field(field(field(response, "notification"), "request"), "identifier");
  return typeof identifier === "string" && identifier.length > 0 ? identifier : null;
}

/**
 * Opens the chat a tapped notification names. The listener and the cold-start read can both
 * report one tap, so each notification opens once.
 */
export function routePushResponseOnce(input: {
  readonly handledResponseIds: Set<string>;
  readonly response: unknown;
  readonly navigate: (deepLink: string) => void;
}): void {
  const responseId = responseIdentifier(input.response);
  if (responseId !== null) {
    if (input.handledResponseIds.has(responseId)) return;
    input.handledResponseIds.add(responseId);
  }
  const deepLink = pushDeepLinkFromNotification(field(input.response, "notification"));
  if (deepLink !== null) input.navigate(deepLink);
}
