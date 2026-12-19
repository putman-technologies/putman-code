import { msg } from "gt-react-native";

/** Words that find the Notifications section on the General settings page. */
export const PUSH_SEARCH_TERMS: readonly string[] = [
  msg("notifications", { $context: "settings search keyword" }),
  msg("push", { $context: "settings search keyword" }),
  msg("alerts", { $context: "settings search keyword" }),
];
