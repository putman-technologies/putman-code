import type { Msg } from "gt-react-native";

/** Phone notifications are Android only, so other platforms' settings search has nothing to find. */
export const PUSH_SEARCH_TERMS: readonly (string | Msg)[] = [];
