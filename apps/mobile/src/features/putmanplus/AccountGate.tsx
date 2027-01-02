import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom } from "../../state/preferences";
import { AccountSignIn } from "./PutmanPlusRouteScreen";
import { usePutmanPlusStatus } from "./putmanPlus";

/** Development builds and store screenshots run without a real account. */
const ACCOUNT_REQUIRED = !__DEV__ && process.env.EXPO_PUBLIC_SHOWCASE !== "1";

/**
 * Stoke opens only with a Stoke account. The session is read from this phone, so a signed-in
 * person gets in offline. A link that opened the app is handled once the app is behind it.
 */
export function AccountGate(props: { readonly children: ReactNode }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const status = usePutmanPlusStatus();
  // The session is only read after preferences are; without them the app still opens.
  const preferencesFailed = AsyncResult.isFailure(useAtomValue(mobilePreferencesAtom));
  const signedOut = status.state === "signedOut";
  const restoring = status.state === "signedOut" && status.restoring === true;
  // Signing in here can show a recovery key that is never shown again, so the page stays until
  // they continue.
  const [finishing, setFinishing] = useState(false);
  if (signedOut && !restoring && !finishing) setFinishing(true);

  if (!ACCOUNT_REQUIRED) return props.children;
  if (restoring) return preferencesFailed ? props.children : null;
  if (!signedOut && !finishing) return props.children;
  return (
    <View className="flex-1 bg-screen">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="w-full max-w-lg self-center gap-6 px-5"
        contentContainerStyle={{ paddingTop: insets.top + 48, paddingBottom: insets.bottom + 24 }}
      >
        <View className="gap-2">
          <Text className="text-2xl font-semibold text-foreground">{gt`Sign in to Stoke`}</Text>
          <Text className="text-sm text-foreground-muted">
            {gt`Stoke needs a free Stoke account. Your agents keep running on your computers while you're signed out.`}
          </Text>
        </View>
        <AccountSignIn onDone={() => setFinishing(false)} />
      </ScrollView>
    </View>
  );
}
