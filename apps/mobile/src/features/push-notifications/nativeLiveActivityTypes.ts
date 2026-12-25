import type { AgentActivityProps } from "../../widgets/AgentActivity";

export interface Subscription {
  readonly remove: () => void;
}

/** One card on the phone. */
export interface NativeLiveActivity {
  readonly id: string;
  /** The card's link; `undefined` when this app binary cannot read it. */
  readonly readUrl: () => string | null | undefined;
  readonly getPushToken: () => Promise<string | null>;
  /** Called when iOS hands over or replaces the card's update token. */
  readonly onPushToken: (listener: () => void) => Subscription;
  readonly end: () => Promise<void>;
}

/** ActivityKit through expo-widgets on iPhone; nothing elsewhere. */
export interface NativeLiveActivities {
  readonly available: boolean;
  /** Clears cards iOS ended but still shows frozen on the Lock Screen. */
  readonly dismissEnded: () => void;
  readonly list: () => ReadonlyArray<NativeLiveActivity>;
  readonly start: (props: AgentActivityProps, url: string, staleDate: Date) => void;
  /** iOS 17.2+: the token that lets a server start a card while the app is closed. */
  readonly onPushToStartToken: (listener: (token: string) => void) => Subscription;
  /** A card started while the app runs, such as one a server's push-to-start began. */
  readonly onStart: (listener: () => void) => Subscription;
}
