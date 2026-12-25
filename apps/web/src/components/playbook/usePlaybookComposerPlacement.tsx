import { T } from "gt-react";
import { useState } from "react";

import {
  composerDraftHasUserContent,
  composerTargetKey,
  type ComposerThreadTarget,
  resolveComposerDraftKey,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { discardComposerDraftContent } from "~/lib/discardComposerDraft";

import { countPreparingComposerImages } from "../chat/preparingComposerImages";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { appendToComposerText } from "./playbook.logic";

type Choice = "replace" | "append" | "cancel";

function draftHasContent(target: ComposerThreadTarget): boolean {
  const store = useComposerDraftStore.getState();
  // Same keys discardComposerDraftContent cancels: the composer may key them by the draft id.
  const draftKey = resolveComposerDraftKey(store, target);
  const preparing =
    countPreparingComposerImages(composerTargetKey(target)) +
    (draftKey === null ? 0 : countPreparingComposerImages(draftKey));
  return composerDraftHasUserContent(store.getComposerDraft(target)) || preparing > 0;
}

/**
 * Puts a playbook prompt in a composer without ever overwriting a draft silently: a composer
 * holding text or attachments asks Replace, Append or Cancel. Nothing is sent.
 */
export function usePlaybookComposerPlacement() {
  const [pending, setPending] = useState<{ readonly resolve: (choice: Choice) => void } | null>(
    null,
  );

  /** Resolves true once the text is in the composer, false when the person cancelled. */
  const place = async (target: ComposerThreadTarget, text: string): Promise<boolean> => {
    let choice: Choice = "replace";
    if (draftHasContent(target)) {
      choice = await new Promise<Choice>((resolve) => setPending({ resolve }));
      setPending(null);
      if (choice === "cancel") return false;
      // Replace drops attachments and any half-written text only after the person chose it.
      if (choice === "replace") discardComposerDraftContent(target);
    }
    const store = useComposerDraftStore.getState();
    store.setPrompt(
      target,
      choice === "append"
        ? appendToComposerText(store.getComposerDraft(target)?.prompt ?? "", text)
        : text,
    );
    return true;
  };

  const dialog = (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) pending?.resolve("cancel");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>This thread already has a draft</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Replace the draft with the playbook prompt, or add the prompt after what is already
              there. Replacing removes the draft's text and attachments.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => pending?.resolve("cancel")}>
            <T>Cancel</T>
          </Button>
          <Button variant="outline" onClick={() => pending?.resolve("append")}>
            <T>Append</T>
          </Button>
          <Button onClick={() => pending?.resolve("replace")}>
            <T>Replace draft</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  return { place, dialog };
}
