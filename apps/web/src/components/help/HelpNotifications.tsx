import type { AnyRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, HelpEntry } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { HandIcon } from "lucide-react";

import { getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { environmentThreadShells } from "~/state/threads";
import { helpByEnvironmentAtom } from "~/state/help";
import { environmentPeopleAtom } from "~/state/people";
import { environmentPresentations } from "~/state/presentation";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  threadNotificationTag,
} from "~/threadNotifications";
import { toastManager } from "../ui/toast";
import { helpAuthor } from "@t3tools/client-runtime/state/help";
import { helpEntriesToAnnounce } from "./help.logic";

// Entries made before the app started were sent to the phone; only later ones are announced here.
const STARTUP_SKEW_MS = 5_000;

/**
 * Tells everyone in a shared thread when another of them asks for help, tags them or adds a note. A toast while the app has focus, a desktop notification otherwise. App-lifetime.
 */
export function startHelpNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const startedAt = Date.now() - STARTUP_SKEW_MS;
  const announced = new Set<string>();
  const isNew = (entry: HelpEntry) =>
    !announced.has(entry.entryId) && Date.parse(entry.createdAt) > startedAt;

  const announce = (environmentId: EnvironmentId, entry: HelpEntry) => {
    const people = registry.get(environmentPeopleAtom(environmentId));
    const ownerName =
      registry
        .get(environmentPresentations.serverConfigsAtom)
        .get(environmentId)
        ?.settings.ownerName.trim() ?? "";
    const author = helpAuthor(entry, people, ownerName);
    const threadTitle =
      registry.get(
        environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, entry.threadId)),
      )?.title ?? "";
    const name = author.kind === "you" ? "" : author.name;
    const title =
      author.kind === "owner"
        ? entry.kind === "solved"
          ? name === ""
            ? m(msg("The owner marked your request solved"))
            : m(msg`${{ name }} marked your request solved`)
          : entry.kind === "request"
            ? name === ""
              ? m(msg("The owner tagged you"))
              : m(msg`${{ name }} tagged you`)
            : name === ""
              ? m(msg("The owner replied"))
              : m(msg`${{ name }} replied`)
        : entry.kind === "solved"
          ? m(msg`${{ name }} marked your request solved`)
          : entry.kind === "request"
            ? author.kind === "person" && author.agent
              ? m(msg`${{ name }}'s agent needs help`)
              : m(msg`${{ name }} needs help`)
            : m(msg`${{ name }} added a note`);
    const body = entry.kind === "solved" ? threadTitle : entry.body;
    const open = () => {
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: entry.threadId },
      });
    };
    const mode = getClientSettings().notificationMode;
    if (hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const looking = document.visibilityState === "visible" && document.hasFocus();
    if (looking) {
      const toastId = toastManager.add({
        type: "info",
        title,
        description: threadTitle === "" || body === threadTitle ? body : `${threadTitle}: ${body}`,
        data: {
          hideCopyButton: true,
          leadingIcon: <HandIcon aria-hidden className="size-4 text-warning-foreground" />,
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            open();
          },
        },
      });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body,
        // Its own tag each time: Windows closes a toast that reuses a tag as soon as it shows.
        tag: `${threadNotificationTag(environmentId, entry.threadId)}-help-${entry.entryId.slice(0, 8)}`,
        silent: true,
      });
      notification.addEventListener("click", () => {
        notification.close();
        open();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  return registry.subscribe(
    helpByEnvironmentAtom,
    (byEnvironment) => {
      for (const [environmentId, entries] of byEnvironment) {
        const people = registry.get(environmentPeopleAtom(environmentId));
        for (const entry of helpEntriesToAnnounce(entries, isNew, people)) {
          announced.add(entry.entryId);
          announce(environmentId, entry);
        }
      }
    },
    { immediate: true },
  );
}
