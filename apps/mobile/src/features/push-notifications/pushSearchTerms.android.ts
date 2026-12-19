import { msg, type Msg } from "gt-react-native";

/** Words that find the Notifications section on the General settings page. */
export const PUSH_SEARCH_TERMS: readonly (string | Msg)[] = [
  msg({ context: "settings search keyword" })`notifications`,
  msg({ context: "settings search keyword" })`push`,
  msg({ context: "settings search keyword" })`alerts`,
];
