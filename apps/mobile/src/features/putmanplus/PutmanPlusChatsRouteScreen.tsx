import type { ChatBackup, ChatBackupEntry } from "@t3tools/shared/putmanPlusChats";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  deleteChatBackup,
  loadChatBackup,
  useChatBackups,
  type ChatBackupListItem,
} from "./putmanPlus";

type Gt = ReturnType<typeof useGT>;

function roleLabel(gt: Gt, role: ChatBackupEntry["role"]) {
  switch (role) {
    case "user":
      return gt("You");
    case "assistant":
      return gt("Assistant");
    case "plan":
      return gt("Plan");
    case "command":
      return gt("Command");
    case "files":
      return gt("File changed");
    case "error":
      return gt("Error");
  }
}

function Transcript(props: { readonly backup: ChatBackup }) {
  const gt = useGT();
  return (
    <View className="gap-4">
      {props.backup.entries.map((entry) => (
        <View key={entry.id} className="gap-1">
          <Text className="text-xs font-medium text-foreground-muted">
            {roleLabel(gt, entry.role)}
            {entry.at ? ` · ${new Date(entry.at).toLocaleString()}` : ""}
          </Text>
          <Text
            selectable
            className={
              entry.role === "command" || entry.role === "files"
                ? "font-mono text-xs text-foreground"
                : "text-sm text-foreground"
            }
          >
            {entry.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Opened(props: { readonly chat: ChatBackupListItem; readonly onClose: () => void }) {
  const gt = useGT();
  const [backup, setBackup] = useState<ChatBackup | null>(null);
  const [failed, setFailed] = useState(false);
  const { id, blobId } = props.chat;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the transcript downloads and decrypts when a backup opens.
  useEffect(() => {
    let live = true;
    loadChatBackup(id, blobId).then(
      (loaded) => {
        if (live) setBackup(loaded);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [id, blobId]);
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text className="text-lg font-semibold text-foreground">{props.chat.title}</Text>
        <Text className="text-sm text-foreground-muted">
          {[props.chat.projectTitle, props.chat.environmentLabel].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={gt("Back to all backups")}
          tone="secondary"
          size="compact"
          onPress={props.onClose}
        />
        <Button
          label={gt("Delete backup")}
          tone="danger"
          size="compact"
          onPress={() =>
            Dialog.confirm({
              title: gt("Delete this backup?"),
              message: gt("The chat stays on the computer that ran it."),
              confirmText: gt("Delete backup"),
              destructive: true,
              onConfirm: () =>
                void deleteChatBackup(props.chat.id, props.chat.blobId).then(props.onClose, () =>
                  Dialog.alert(gt("Could not delete this backup. Try again.")),
                ),
            })
          }
        />
      </View>
      {failed ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {gt("Could not open this backup. Check your connection and try again.")}
        </Text>
      ) : backup ? (
        <Transcript backup={backup} />
      ) : (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {gt("Decrypting…")}
        </Text>
      )}
    </View>
  );
}

/** Chat backups from every device, readable even when the computer that ran them is off. */
export function PutmanPlusChatsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const chats = useChatBackups();
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = chats.find((chat) => chat.id === openId);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? chats.filter((chat) =>
        [chat.title, chat.projectTitle ?? "", chat.environmentLabel].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
    : chats;
  return (
    <SettingsScreen title={gt("Chat backups")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {opened ? (
          <Opened key={opened.id} chat={opened} onClose={() => setOpenId(null)} />
        ) : (
          <>
            <TextInput
              accessibilityLabel={gt("Search chat backups")}
              placeholder={gt("Search chat backups")}
              className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
              placeholderTextColorClassName="accent-foreground-muted"
              autoCorrect={false}
              value={query}
              onChangeText={setQuery}
            />
            {shown.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                {chats.length === 0
                  ? gt("No chat backups yet. Chats back up after each finished turn.")
                  : gt("No backups match your search.")}
              </Text>
            ) : (
              <SettingsSection>
                {shown.map((chat) => (
                  <SettingsRow
                    key={chat.id}
                    icon="bubble.left.and.bubble.right"
                    label={chat.title}
                    value={[
                      chat.projectTitle,
                      chat.environmentLabel,
                      new Date(chat.updatedAt).toLocaleDateString(),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    valuePosition="below"
                    onPress={() => setOpenId(chat.id)}
                  />
                ))}
              </SettingsSection>
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
