import type { NativeLiveActivities } from "./nativeLiveActivityTypes";

const noSubscription = { remove: () => {} };

export const nativeLiveActivities: NativeLiveActivities = {
  available: false,
  dismissEnded: () => {},
  list: () => [],
  start: () => {},
  onPushToStartToken: () => noSubscription,
  onStart: () => noSubscription,
};
