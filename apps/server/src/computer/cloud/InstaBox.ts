import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";

/**
 * The parts of InstaBox's REST API (https://instabox.sh/docs) the cloud computer uses. Mutating
 * calls carry an Idempotency-Key, as the API requires; exec is not idempotent and carries none.
 */

const INSTABOX_API = "https://api.instabox.sh";
const REQUEST_TIMEOUT: Duration.Input = "90 seconds";

export class InstaBoxError extends Schema.TaggedError<InstaBoxError>()("InstaBoxError", {
  /** InstaBox's error code, such as `no_capacity`, or `http_<status>` / `unreachable`. */
  code: Schema.String,
  status: Schema.optional(Schema.Int),
  message: Schema.String,
  retryable: Schema.Boolean,
}) {}
const isInstaBoxError = Schema.is(InstaBoxError);

const ErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.optional(Schema.String),
    retryable: Schema.optional(Schema.Boolean),
  }),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

export const MachineState = Schema.Literals([
  "creating",
  "starting",
  "running",
  "stopping",
  "stopped",
  "suspending",
  "suspended",
  "resuming",
  "deleting",
  "deleted",
  "error",
]);
export type MachineState = typeof MachineState.Type;

export const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: MachineState,
  autoSuspendAfterSeconds: Schema.optional(Schema.Int),
  runtime: Schema.optional(Schema.Struct({ ready: Schema.optional(Schema.Boolean) })),
});
export type Machine = typeof Machine.Type;

export const Operation = Schema.Struct({
  id: Schema.String,
  machineId: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.Literals(["queued", "running", "succeeded", "failed"]),
  error: Schema.optional(Schema.NullOr(Schema.Unknown)),
});
export type Operation = typeof Operation.Type;

export const Desktop = Schema.Struct({
  installed: Schema.Boolean,
  installing: Schema.optional(Schema.Boolean),
  running: Schema.Boolean,
  failed: Schema.optional(Schema.Boolean),
});
export type Desktop = typeof Desktop.Type;

export const ExecResult = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.Int,
  timedOut: Schema.optional(Schema.Boolean),
  truncated: Schema.optional(Schema.Boolean),
});
export type ExecResult = typeof ExecResult.Type;

export const DesktopStream = Schema.Struct({ url: Schema.String, expiresAt: Schema.String });
export type DesktopStream = typeof DesktopStream.Type;

const idempotencyKey = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const parts = yield* Effect.all([
    Random.nextIntBetween(0, 0x7fffffff),
    Random.nextIntBetween(0, 0x7fffffff),
  ]);
  return `t3-${now.toString(36)}-${parts.map((part) => part.toString(36)).join("-")}`;
});

/** InstaBox's own error, or one named by the HTTP status when its body says nothing. */
const responseError = (status: number, body: Option.Option<unknown>) =>
  Option.match(Option.flatMap(body, decodeErrorBody), {
    onNone: () =>
      new InstaBoxError({
        code: `http_${status}`,
        status,
        message: `InstaBox answered HTTP ${status}.`,
        retryable: status >= 500,
      }),
    onSome: ({ error }) =>
      new InstaBoxError({
        code: error.code,
        status,
        message: error.message ?? `InstaBox answered ${error.code}.`,
        retryable: error.retryable ?? status >= 500,
      }),
  });

/** A client bound to one API key. */
export const makeClient = Effect.fn("InstaBox.makeClient")(function* (apiKey: string) {
  const http = yield* HttpClient.HttpClient;

  const send = <S extends Schema.Top>(
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
    options: { readonly idempotent?: boolean; readonly timeout?: Duration.Input } = {},
  ): Effect.Effect<S["Type"], InstaBoxError, S["DecodingServices"]> =>
    Effect.gen(function* () {
      const keyed = options.idempotent
        ? HttpClientRequest.setHeader(request, "idempotency-key", yield* idempotencyKey)
        : request;
      const response = yield* http.execute(
        keyed.pipe(
          HttpClientRequest.setHeader("x-api-key", apiKey),
          HttpClientRequest.setHeader("accept", "application/json"),
        ),
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* responseError(response.status, yield* response.json.pipe(Effect.option));
      }
      const json = yield* response.json;
      return yield* Schema.decodeEffect(schema)(json);
    }).pipe(
      Effect.scoped,
      Effect.timeout(options.timeout ?? REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        isInstaBoxError(cause)
          ? cause
          : new InstaBoxError({
              code: Cause.isTimeoutError(cause)
                ? "timeout"
                : HttpClientError.isHttpClientError(cause)
                  ? "unreachable"
                  : "unreadable",
              message: Cause.isTimeoutError(cause)
                ? "InstaBox did not answer in time."
                : HttpClientError.isHttpClientError(cause)
                  ? "Could not reach InstaBox."
                  : "InstaBox sent an answer PutmanCode could not read.",
              retryable: true,
            }),
      ),
    ) as Effect.Effect<S["Type"], InstaBoxError, S["DecodingServices"]>;

  const url = (path: string) => `${INSTABOX_API}${path}`;
  const machinePath = (machine: string) => `/v1/machines/${encodeURIComponent(machine)}`;
  const post = (path: string, body: Readonly<Record<string, unknown>>) =>
    HttpClientRequest.post(url(path)).pipe(HttpClientRequest.bodyJsonUnsafe(body));

  return {
    /** The machine by id or name, or none when there is no such machine. */
    getMachine: (machine: string) =>
      send(HttpClientRequest.get(url(machinePath(machine))), Machine).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.status === 404,
          () => Effect.succeed(Option.none<Machine>()),
        ),
      ),
    createMachine: (body: Readonly<Record<string, unknown>>) =>
      send(post("/v1/machines", body), Operation, { idempotent: true }),
    updateMachine: (machine: string, body: Readonly<Record<string, unknown>>) =>
      send(
        HttpClientRequest.patch(url(machinePath(machine))).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
        Machine,
        { idempotent: true },
      ),
    /** Resumes a paused machine, or starts a stopped one. */
    startMachine: (machine: string) =>
      send(post(`${machinePath(machine)}/start`, {}), Operation, { idempotent: true }),
    /** Long-polls an operation for up to 25 seconds. */
    operation: (id: string) =>
      send(
        HttpClientRequest.get(url(`/v1/operations/${encodeURIComponent(id)}?wait=25s`)),
        Operation,
        { timeout: "40 seconds" },
      ),
    desktop: (machine: string, body: Readonly<Record<string, unknown>>) =>
      send(post(`${machinePath(machine)}/desktop`, body), Desktop, { idempotent: true }),
    exec: (
      machine: string,
      command: {
        readonly script: string;
        readonly stdin?: string;
        readonly timeoutSeconds: number;
      },
    ) =>
      send(
        post(`${machinePath(machine)}/exec`, {
          cmd: command.script,
          timeoutSeconds: command.timeoutSeconds,
          ...(command.stdin === undefined ? {} : { stdin: command.stdin }),
        }),
        ExecResult,
        { timeout: `${command.timeoutSeconds + 30} seconds` },
      ),
    /** A view-only link to watch the desktop in a browser, without an InstaBox account. */
    watchLink: (machine: string, ttlSeconds: number) =>
      send(
        post(`${machinePath(machine)}/desktop/stream`, { viewOnly: true, ttlSeconds }),
        DesktopStream,
        { idempotent: true },
      ),
  };
});

export type InstaBoxClient = Effect.Success<ReturnType<typeof makeClient>>;
