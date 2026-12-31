import { useGT } from "gt-react-native";
import { View } from "react-native";
import { SegmentedControl } from "../../components/ui/SegmentedControl";

export function HomeModeSwitch({
  mode,
  onProjectChange,
}: {
  mode: { chatKey: string | null; isChat: boolean };
  onProjectChange: (key: string | null) => void;
}) {
  const gt = useGT();
  return mode.chatKey !== null ? (
    <View className="self-center w-48 py-2">
      <SegmentedControl
        size="compact"
        options={[
          { value: "chat", label: gt`Chat` },
          { value: "code", label: gt`Code` },
        ]}
        selected={mode.isChat ? "chat" : "code"}
        onSelect={(value) => {
          if ((value === "chat") !== mode.isChat)
            onProjectChange(value === "chat" ? mode.chatKey : null);
        }}
      />
    </View>
  ) : null;
}
