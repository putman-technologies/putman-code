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
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  HELP_BODY_MAX_LENGTH,
  type HelpEntry,
  type HelpPerson,
  type PersonId,
  type ThreadId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { m } from "../../i18n/messages";
import { helpEnvironment, useOwnerName, useThreadHelp } from "../../state/help";
import { useEnvironmentPeople } from "../../state/people";
import { useAtomCommand } from "../../state/use-atom-command";

interface ThreadPeopleProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly createdByPersonId: PersonId | undefined;
}

/** True once saved; a failure shows its own alert. */
function savedOrAlert(title: string, result: AtomCommandResult<unknown, unknown>): boolean {
  if (result._tag === "Success") return true;
  if (!isAtomCommandInterrupted(result)) {
    Dialog.alert(
      title,
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
    );
  }
  return false;
}

/**
 * Above the message box while a thread is shared by a tag or help was asked for in it: who it is
 * shared with and the newest note, opening all of them.
 */
export function ThreadPeopleBar(props: ThreadPeopleProps) {
  const gt = useGT();
  const messages = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const { help, sharedWith } = useThreadHelp(props.environmentId, props.threadId);
  const [open, setOpen] = useState(false);
  const role = helpRole(people, props.createdByPersonId);
  const shared = role === "requester" ? sharedWith : [];
  if (role === null || (help === null && shared.length === 0)) return null;
  const newest = help?.open ? (help.notes.at(-1) ?? help.request) : null;
  const label =
    newest !== null
      ? `${helpAuthorName(helpAuthor(newest, people, ownerName), messages)}: ${newest.body}`
      : shared.length === 1
        ? gt`Shared with ${{ name: helpPersonName(shared[0], people, ownerName, messages) }}`
        : shared.length > 1
          ? gt`Shared with ${{ count: shared.length }} people`
          : gt`Notes are marked solved`;
  return (
    <View className="flex-row items-center gap-2 px-4 pb-2">
      <SymbolView
        name={newest === null ? "person.2" : "text.bubble"}
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        {label}
      </Text>
      <Button
        label={help === null ? gt`Manage` : gt`View notes`}
        tone="text"
        onPress={() => setOpen(true)}
      />
      {open ? (
        <ThreadPeopleSheet {...props} sharedWith={shared} onClose={() => setOpen(false)} />
      ) : null}
    </View>
  );
}

function ThreadPeopleSheet(
  props: ThreadPeopleProps & {
    readonly sharedWith: ReadonlyArray<HelpPerson>;
    readonly onClose: () => void;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, threadId } = props;
  const people = useEnvironmentPeople(environmentId);
  const ownerName = useOwnerName(environmentId);
  const { help } = useThreadHelp(environmentId, threadId);
  const post = useAtomCommand(helpEnvironment.post, "mark help solved");
  const untag = useAtomCommand(helpEnvironment.untag, "stop sharing a thread");
  const [busy, setBusy] = useState(false);
  const role = helpRole(people, props.createdByPersonId);
  const run = async (
    title: string,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    setBusy(true);
    savedOrAlert(title, await command());
    setBusy(false);
  };
  const entries: ReadonlyArray<HelpEntry> = help === null ? [] : [help.request, ...help.notes];
  return (
    <Sheet title={gt`People in this thread`} onClose={props.onClose}>
      <SheetScrollView
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 24,
          gap: 20,
        }}
      >
        {help === null ? null : (
          <ListSection
            title={help.open ? gt`Notes` : gt`Notes, marked solved`}
            footer={
              role === "requester"
                ? gt`Your agent doesn't read these. To write back, tag someone in the message box.`
                : gt`The agent doesn't read these.`
            }
          >
            {entries.map((entry) => (
              <View key={entry.entryId} className="gap-1 px-4 py-3">
                <View className="flex-row items-baseline gap-2">
                  <Text className="min-w-0 shrink text-sm font-t3-medium text-foreground">
                    {helpAuthorName(helpAuthor(entry, people, ownerName), messages)}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    <RelativeTime timestamp={entry.createdAt} />
                  </Text>
                </View>
                <Text selectable textRole="body" className="text-foreground">
                  {entry.body}
                </Text>
              </View>
            ))}
          </ListSection>
        )}
        {help?.open && role !== "reader" ? (
          <ListSection>
            <ListActionRow
              icon="checkmark"
              label={gt`Mark solved`}
              disabled={busy}
              onPress={() =>
                void run(gt`Could not mark solved`, () =>
                  post({ environmentId, input: { kind: "solved", threadId } }),
                )
              }
            />
          </ListSection>
        ) : null}
        {props.sharedWith.length === 0 ? null : (
          <ListSection
            title={gt`Shared with`}
            footer={gt`They can read this whole thread and leave notes. They can't message your agent.`}
          >
            {props.sharedWith.map((person) => {
              const name = helpPersonName(person, people, ownerName, messages);
              return (
                <ListActionRow
                  key={person ?? "owner"}
                  icon="person.fill.xmark"
                  tone="danger"
                  label={gt`Stop sharing with ${{ name }}`}
                  disabled={busy}
                  onPress={() =>
                    void run(gt`Could not stop sharing`, () =>
                      untag({ environmentId, input: { threadId, person } }),
                    )
                  }
                />
              );
            })}
          </ListSection>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

/**
 * Takes the message box's place in a thread someone else started and tagged the viewer in. What
 * they write reaches the thread's people as a note, never the agent, which is its starter's.
 */
export function SharedThreadReply(
  props: ThreadPeopleProps & { readonly onFocusChange: (focused: boolean) => void },
) {
  const gt = useGT();
  const messages = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const post = useAtomCommand(helpEnvironment.post, "reply in a shared thread");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const name = helpPersonName(props.createdByPersonId, people, ownerName, messages);
  const trimmed = body.trim();
  const send = async () => {
    if (trimmed === "" || sending) return;
    setSending(true);
    const result = await post({
      environmentId: props.environmentId,
      // `to` lets this open a new request or join the open one.
      input: { kind: "request", threadId: props.threadId, body: trimmed, to: [] },
    });
    setSending(false);
    if (savedOrAlert(gt`Could not send your reply`, result)) setBody("");
  };
  return (
    <View className="gap-2">
      <Text className="px-1 text-xs text-foreground-muted">
        {gt`${{ name }} shared this thread with you. Replies go to people, not the agent.`}
      </Text>
      <View className="flex-row items-end gap-2">
        <TextInput
          className="max-h-40 flex-1"
          value={body}
          onChangeText={setBody}
          onFocus={() => props.onFocusChange(true)}
          onBlur={() => props.onFocusChange(false)}
          multiline
          maxLength={HELP_BODY_MAX_LENGTH}
          editable={!sending}
          placeholder={gt`Reply to ${{ name }}`}
          accessibilityLabel={gt`Reply to ${{ name }}`}
        />
        <Button
          label={gt({ context: "verb, button" })`Send`}
          tone="primary"
          loading={sending}
          disabled={trimmed === ""}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}
