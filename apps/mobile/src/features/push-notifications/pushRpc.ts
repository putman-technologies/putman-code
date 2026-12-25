import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

// Shorter than a user would wait on the test button; a live connection that never answers
// must not hold up the next registration.
const RPC_TIMEOUT_MS = 20_000;

export type RpcOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

export function failureText(error: unknown): string {
  if (typeof error === "string") return error;
  return errorDisplayMessage(error, m) ?? (error instanceof Error ? error.message : String(error));
}

/** Every call tolerates an older server that does not know these methods: it never throws. */
export async function runPushRpc<A>(
  run: () => Promise<AtomCommandResult<A, unknown>>,
): Promise<RpcOutcome<A>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RpcOutcome<A>>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, message: m(msg("The server did not answer.")) }),
      RPC_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([
      run().then(
        (result): RpcOutcome<A> =>
          result._tag === "Success"
            ? { ok: true, value: result.value }
            : { ok: false, message: failureText(squashAtomCommandFailure(result)) },
        (error: unknown): RpcOutcome<A> => ({ ok: false, message: failureText(error) }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
