import {
  addLiveActivityStartListener,
  addPushToStartTokenListener,
  type LiveActivity,
} from "expo-widgets";

import AgentActivity, { type AgentActivityProps } from "../../widgets/AgentActivity";
import type { NativeLiveActivities, NativeLiveActivity } from "./nativeLiveActivityTypes";

function wrap(activity: LiveActivity<AgentActivityProps>): NativeLiveActivity {
  return {
    id: activity.getId(),
    readUrl: () => {
      try {
        return activity.getUrl();
      } catch {
        return undefined;
      }
    },
    getPushToken: () => activity.getPushToken(),
    onPushToken: (listener) => activity.addPushTokenListener(() => listener()),
    end: () => activity.end("immediate"),
  };
}

// Importing the layout registers it with the widget extension, which renders cards a server
// starts while the app is closed; it must load at launch.
export const nativeLiveActivities: NativeLiveActivities = {
  available: true,
  dismissEnded: () => AgentActivity.dismissEnded(),
  list: () => AgentActivity.getInstances().map(wrap),
  start: (props, url, staleDate) => {
    AgentActivity.start(props, url, staleDate);
  },
  onPushToStartToken: (listener) =>
    addPushToStartTokenListener((event) => {
      const token = event.activityPushToStartToken.trim();
      if (token) listener(token);
    }),
  onStart: (listener) => addLiveActivityStartListener(() => listener()),
};
