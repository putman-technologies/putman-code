import type { Notification, NotificationBehavior } from "expo-notifications";

import { pushDeepLinkFromNotification } from "./pushPayload";

const SHOW: NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

const SUPPRESS: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

/**
 * How an alert that arrives while the app is open is shown: a banner with sound, unless it is
 * about the chat already on screen.
 */
export function foregroundPushBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
): NotificationBehavior {
  const target = pushDeepLinkFromNotification(notification);
  return target !== null && target === deepLinkOnScreen ? SUPPRESS : SHOW;
}
