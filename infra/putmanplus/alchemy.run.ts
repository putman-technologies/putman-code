import * as Alchemy from "alchemy";
import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";

import Api from "./src/Api.ts";
import { EmailIdentity, SocketStage, Users, UsersClient } from "./src/resources.ts";

export default Alchemy.Stack(
  "PutmanPlus",
  {
    providers: AWS.providers(),
    state: AWS.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    const pool = yield* Users;
    const client = yield* UsersClient;
    const stage = yield* SocketStage;
    const identity = yield* EmailIdentity;
    return {
      // Everything below except dkimTokens goes into the apps' PutmanPlus cloud config.
      userPoolId: pool.userPoolId,
      clientId: client.clientId,
      apiUrl: api.functionUrl,
      socketUrl: stage.invokeUrl,
      dkimTokens: identity.dkimTokens,
      dkimStatus: identity.dkimStatus,
    };
  }),
);
