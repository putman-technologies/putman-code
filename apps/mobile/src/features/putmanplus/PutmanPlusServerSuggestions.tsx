import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { environmentCatalog } from "../../connection/catalog";
import { SettingsRow } from "../settings/components/SettingsRow";
import { useServerSuggestions } from "./putmanPlus";

/** Servers saved on your other devices that this phone hasn't paired with yet. */
export function PutmanPlusServerSuggestions(props: { readonly select: (url: string) => void }) {
  const gt = useGT();
  // Pairing one here removes it from the list.
  useAtomValue(environmentCatalog.catalogValueAtom);
  const urls = useServerSuggestions();
  return urls.map((url) => (
    <View key={url}>
      <SettingsRow
        icon="server.rack"
        label={url}
        value={gt("From your other devices")}
        valuePosition="below"
        onPress={() => props.select(url)}
      />
      <View className="ml-4 border-t border-border-subtle" />
    </View>
  ));
}
