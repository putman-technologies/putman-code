import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createRemoteJWKSet, jwtVerify } from "jose";

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}

/** Accepts only access tokens minted for the PutmanCode app client of this pool. */
export function makeTokenVerifier(region: string, userPoolId: string, clientId: string) {
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  return (token: string) =>
    Effect.tryPromise({
      try: () => jwtVerify(token, keys, { issuer, algorithms: ["RS256"] }),
      catch: () => new Unauthorized(),
    }).pipe(
      Effect.flatMap(({ payload }) =>
        payload.token_use === "access" &&
        payload.client_id === clientId &&
        payload.sub &&
        payload.iat !== undefined
          ? Effect.succeed({ sub: payload.sub, issuedAt: payload.iat })
          : Effect.fail(new Unauthorized()),
      ),
    );
}

export const bearer = (header: string | undefined) => {
  const match = header && /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
  return match ? match[1] : undefined;
};
