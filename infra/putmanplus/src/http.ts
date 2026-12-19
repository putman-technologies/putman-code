import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class HttpFailure extends Schema.TaggedError<HttpFailure>()("HttpFailure", {
  status: Schema.Number,
  message: Schema.String,
}) {}

export const failure = (status: number, message: string) =>
  Effect.fail(new HttpFailure({ status, message }));

const invalidBody = () => new HttpFailure({ status: 400, message: "Invalid request body." });

export const decode = <A>(schema: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(invalidBody));

/** A body that isn't JSON is the client's mistake, so it's a 400 like a schema failure. */
export const jsonBody = <E, R>(json: Effect.Effect<unknown, E, R>) =>
  json.pipe(Effect.mapError(invalidBody));
