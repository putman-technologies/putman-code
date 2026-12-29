import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { type FormEvent, useState } from "react";

import { connectPairing as connectPairingAtom } from "~/connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  parsePairingUrlFields,
  parseRemotePairingFields,
} from "../settings/ConnectionsSettings.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/**
 * Joins a teammate's server from the invite link its owner sent: the whole link carries both the
 * server's address and the one-time code, so there is nothing else to fill in.
 */
export function WelcomeJoin({
  disabled,
  onJoined,
}: {
  readonly disabled: boolean;
  readonly onJoined: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const [link, setLink] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async (event: FormEvent) => {
    event.preventDefault();
    if (joining) return;
    const fields = parsePairingUrlFields(link);
    if (fields === null) {
      setError(gt`That isn't an invite link. Paste the whole link from your invite.`);
      return;
    }
    setError(null);
    setJoining(true);
    let input: ReturnType<typeof parseRemotePairingFields>;
    try {
      input = parseRemotePairingFields(fields);
    } catch (thrown) {
      setError(
        thrown instanceof Error
          ? (thrownErrorMessage(thrown, m) ?? thrown.message)
          : gt`Could not join.`,
      );
      setJoining(false);
      return;
    }
    const result = await connectPairing(input);
    setJoining(false);
    if (result._tag === "Success") {
      onJoined(result.value);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (thrownErrorMessage(failure, m) ?? failure.message)
        : gt`Could not join. The link may have expired or been used already. Ask for a new one.`,
    );
  };

  return (
    <section aria-labelledby="welcome-join" className="rounded-lg border bg-card p-4">
      <h2 id="welcome-join" className="text-sm font-semibold">
        {gt`Paste your invite link`}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {gt`The server's owner sent it to you. It looks like https://…/pair#token=…, and it works once.`}
      </p>
      <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => void join(event)}>
        <Input
          aria-label={gt`Invite link`}
          className="min-w-0 flex-1"
          placeholder={gt`Invite link`}
          value={link}
          disabled={disabled || joining}
          autoFocus
          onChange={(event) => {
            setLink(event.target.value);
            setError(null);
          }}
        />
        <Button type="submit" disabled={disabled || joining || link.trim().length === 0}>
          {joining ? gt`Joining…` : gt`Join`}
        </Button>
      </form>
      {error === null ? null : (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
