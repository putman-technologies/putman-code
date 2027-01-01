import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  helpAuthor,
  helpAuthorName,
  helpPersonName,
  helpRole,
} from "@t3tools/client-runtime/state/help";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  HELP_BODY_MAX_LENGTH,
  type HelpPerson,
  type PersonId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { helpEnvironment, useOwnerName, useThreadHelp } from "../../state/help.ts";
import { useEnvironmentPeople } from "../../state/people.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

const MAX_NOTES_HEIGHT = 240;

interface ThreadPeopleProps {
  readonly threadRef: ScopedThreadRef;
  readonly createdByPersonId: PersonId | undefined;
}

/** True once saved; a failure shows its own alert. */
function savedOrAlert(title: string, result: AtomCommandResult<unknown, unknown>): boolean {
  if (result._tag === "Success") return true;
  if (!isAtomCommandInterrupted(result)) {
    alert(
      title,
      errorDisplayMessage(squashAtomCommandFailure(result), mNow) ?? mNow(msg("Try again.")),
    );
  }
  return false;
}

/**
 * apps/mobile's ThreadPeopleBar, unfolding in place: who a tag shared the thread with and the
 * newest note, then every note with the way to mark it solved or stop sharing.
 */
export function ThreadPeopleBar(props: ThreadPeopleProps) {
  const { environmentId, threadId } = props.threadRef;
  const theme = useTheme();
  const m = useMessages();
  const people = useEnvironmentPeople(environmentId);
  const ownerName = useOwnerName(environmentId);
  const { help, sharedWith } = useThreadHelp(environmentId, threadId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const role = helpRole(people, props.createdByPersonId);
  const shared = role === "requester" ? sharedWith : [];
  if (role === null || (help === null && shared.length === 0)) return null;
  const newest = help?.open ? (help.notes.at(-1) ?? help.request) : null;
  const label =
    newest !== null
      ? `${helpAuthorName(helpAuthor(newest, people, ownerName), m)}: ${newest.body}`
      : shared.length === 1
        ? m(msg`Shared with ${{ name: helpPersonName(shared[0], people, ownerName, m) }}`)
        : shared.length > 1
          ? m(msg`Shared with ${{ count: shared.length }} people`)
          : m(msg("Notes are marked solved"));
  const solve = async () => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      helpEnvironment.post,
      { environmentId, input: { kind: "solved", threadId } },
      { reportFailure: false },
    );
    setBusy(false);
    savedOrAlert(mNow(msg("Could not mark solved")), result);
  };
  const stopSharing = async (person: HelpPerson) => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      helpEnvironment.untag,
      { environmentId, input: { threadId, person } },
      { reportFailure: false },
    );
    setBusy(false);
    savedOrAlert(mNow(msg("Could not stop sharing")), result);
  };
  return (
    <View layout={{ gap: 6, paddingLeft: 4, paddingRight: 4, paddingBottom: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={newest === null ? "person.2" : "text.bubble"} size={12} color={theme.muted} />
        <Text
          fontSize={12}
          color={theme.muted}
          numberOfLines={1}
          iosRenderer="label"
          layout={{ flex: 1, minWidth: 0 }}
        >
          {label}
        </Text>
        <Button
          label={open ? m(msg("Hide")) : help === null ? m(msg("Manage")) : m(msg("View notes"))}
          tone="text"
          compact
          onPress={() => setOpen(!open)}
        />
      </View>
      {open ? (
        <View
          layout={{ padding: 12, gap: 10, borderWidth: 1, overflow: "hidden" }}
          style={{
            background: theme.cardAlt,
            borderColor: theme.borderSubtle,
            cornerRadius: 16,
          }}
        >
          {help === null ? null : (
            <ScrollView layout={{ flex: undefined, maxHeight: MAX_NOTES_HEIGHT }}>
              <ScrollViewContent>
                {[help.request, ...help.notes].map((entry) => (
                  <View key={entry.entryId} layout={{ gap: 2, paddingBottom: 10 }}>
                    <Text fontSize={12} color={theme.muted}>
                      {helpAuthorName(helpAuthor(entry, people, ownerName), m)}
                    </Text>
                    <Text fontSize={15} lineHeight={21} color={theme.foreground}>
                      {entry.body}
                    </Text>
                  </View>
                ))}
              </ScrollViewContent>
            </ScrollView>
          )}
          <Text fontSize={12} lineHeight={17} color={theme.muted}>
            {role === "requester"
              ? m(
                  msg(
                    "Your agent doesn't read these. To write back, tag someone in the message box.",
                  ),
                )
              : m(msg("The agent doesn't read these."))}
          </Text>
          {help?.open && role !== "reader" ? (
            <Button
              label={m(msg("Mark solved"))}
              icon="checkmark"
              compact
              disabled={busy}
              onPress={() => void solve()}
            />
          ) : null}
          {shared.map((person) => {
            const name = helpPersonName(person, people, ownerName, m);
            return (
              <Button
                key={person ?? "owner"}
                label={m(msg`Stop sharing with ${{ name }}`)}
                icon="person.fill.xmark"
                tone="secondary"
                compact
                disabled={busy}
                onPress={() => void stopSharing(person)}
              />
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/**
 * apps/mobile's SharedThreadReply: the message box of a thread a tag shared with the viewer. It
 * sends notes to the thread's people, never to the agent.
 */
export function SharedThreadReply(props: ThreadPeopleProps) {
  const { environmentId, threadId } = props.threadRef;
  const theme = useTheme();
  const m = useMessages();
  const people = useEnvironmentPeople(environmentId);
  const ownerName = useOwnerName(environmentId);
  const [body, setBody] = useState("");
  // The field keeps its own text, so a sent reply clears it by mounting a new one.
  const [fieldKey, setFieldKey] = useState(0);
  const [sending, setSending] = useState(false);
  const name = helpPersonName(props.createdByPersonId, people, ownerName, m);
  const trimmed = body.trim();
  const canSend = trimmed !== "" && trimmed.length <= HELP_BODY_MAX_LENGTH && !sending;
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      helpEnvironment.post,
      // `to` lets this open a new request or join the open one.
      { environmentId, input: { kind: "request", threadId, body: trimmed, to: [] } },
      { reportFailure: false },
    );
    setSending(false);
    if (!savedOrAlert(mNow(msg("Could not send your reply")), result)) return;
    setBody("");
    setFieldKey((key) => key + 1);
  };
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={12} color={theme.muted} layout={{ paddingLeft: 4, paddingRight: 4 }}>
        {m(msg`${{ name }} shared this thread with you. Replies go to people, not the agent.`)}
      </Text>
      <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        <TextInput
          key={fieldKey}
          multiline
          defaultValue=""
          placeholder={m(msg`Reply to ${{ name }}`)}
          onTextChanged={(change) => setBody(change.text)}
          onBeforeTextChange={(edit) => (sending ? edit.text : edit.proposedText)}
          layout={{
            flex: 1,
            height: undefined,
            minHeight: 44,
            maxHeight: 160,
            padding: 12,
            borderWidth: 1,
          }}
          style={{
            background: theme.inputBackground,
            cornerRadius: 16,
            borderColor: theme.inputBorder,
          }}
        />
        <Button
          label={m(msg({ context: "verb, button" })`Send`)}
          tone="primary"
          compact
          disabled={!canSend}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}
