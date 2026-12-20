import { ClipboardPasteButton } from "expo-clipboard";
import { useState } from "react";
import { View } from "react-native";

import { flattenThemeColor } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { AppTextInput } from "./AppText";
import { SecretRevealButton } from "./SecretRevealButton";
import type { SecretTextInputProps } from "./SecretTextInput.types";

// UIPasteControl refuses to paste when it is drawn smaller than Apple's minimum.
const PASTE_BUTTON_SIZE = 36;

/** Masked field for a value that must stay out of password managers and suggestions. */
export function SecretTextInput({ onMount, secret = true, ...props }: SecretTextInputProps) {
  const theme = useUniwindTheme();
  const surface = theme["--color-input"];
  const [revealed, setRevealed] = useState(false);
  const returnKeyType = props.returnKeyType ?? "done";
  return (
    <View className="justify-center">
      <AppTextInput
        ref={onMount}
        className={secret ? "pr-24" : "pr-12"}
        accessibilityLabel={props.accessibilityLabel}
        placeholder={props.placeholder}
        value={props.value}
        onChangeText={props.onChangeText}
        editable={props.editable}
        secureTextEntry={secret && !revealed}
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="off"
        textContentType="none"
        importantForAutofill="no"
        spellCheck={false}
        returnKeyType={returnKeyType}
        submitBehavior={returnKeyType === "next" ? "submit" : "blurAndSubmit"}
        onSubmitEditing={(event) => props.onSubmitEditing(event.nativeEvent.text)}
      />
      <View className="absolute right-1.5 flex-row items-center gap-1">
        {/*
          The system Paste button reads the clipboard without the "Allow Paste" prompt, and it
          works where the long-press menu doesn't show, such as inside the chat feed.
        */}
        {props.editable ? (
          <ClipboardPasteButton
            acceptedContentTypes={["plain-text"]}
            displayMode="iconOnly"
            cornerStyle="capsule"
            backgroundColor={flattenThemeColor(theme["--color-primary"], surface)}
            foregroundColor={flattenThemeColor(theme["--color-primary-foreground"], surface)}
            style={{ width: PASTE_BUTTON_SIZE, height: PASTE_BUTTON_SIZE }}
            onPress={(data) => {
              if (data.type === "text") props.onChangeText(data.text);
            }}
          />
        ) : null}
        {secret ? (
          <SecretRevealButton revealed={revealed} onPress={() => setRevealed(!revealed)} />
        ) : null}
      </View>
    </View>
  );
}
