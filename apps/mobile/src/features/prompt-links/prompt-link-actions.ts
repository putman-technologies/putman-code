import * as Dialog from "../../components/ui/Dialog";
import { buildNewThreadLink, type LinkedPrompt } from "@t3tools/shared/promptLinks";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  getComposerDraftSnapshot,
  replaceComposerDraftAttachments,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { linkedThreadDraftAction } from "./prompt-link-model";

export function showPromptLinkNotice(notice: string): void {
  Dialog.alert(m(msg("Prompt from a link")), notice);
}

function replaceDraftWithPrompt(draftKey: string, text: string): void {
  replaceComposerDraftAttachments(draftKey, []);
  setComposerDraftText(draftKey, text);
}

export async function applyLinkedPromptToThreadDraft(
  draftKey: string,
  prompt: LinkedPrompt,
  notice: string,
): Promise<void> {
  try {
    await waitForComposerDraftsLoaded();
  } catch {
    Dialog.alert(
      m(msg("Could not open link")),
      m(msg("Drafts could not be loaded, so the prompt was not added.")),
    );
    return;
  }
  const draft = getComposerDraftSnapshot(draftKey);
  const action = linkedThreadDraftAction(draft.text, prompt.text, draft.attachments.length > 0);
  if (action !== "ask") {
    if (action === "fill") replaceDraftWithPrompt(draftKey, prompt.text);
    showPromptLinkNotice(notice);
    return;
  }
  Dialog.alert(m(msg("Linked prompt ready. Replace draft?")), notice, [
    { text: m(msg("Keep mine")), style: "cancel" },
    {
      text: m(msg({ context: "verb, replaces the draft" })`Replace`),
      onPress: () => replaceDraftWithPrompt(draftKey, prompt.text),
    },
  ]);
}

/**
 * The hosted web app a prompt link opens on, or null. Stoke ships none, so its builds offer no
 * prompt links rather than links to another product's site.
 */
export const PROMPT_LINK_HOSTED_APP_URL = process.env.EXPO_PUBLIC_HOSTED_APP_URL?.trim() || null;

export async function copyPromptLink(prompt: string): Promise<void> {
  if (PROMPT_LINK_HOSTED_APP_URL === null) return;
  const link = buildNewThreadLink({ prompt, origin: PROMPT_LINK_HOSTED_APP_URL });
  if (!(await tryCopyTextWithHaptic(link, { target: "prompt link" }))) {
    Dialog.alert(m(msg("Could not copy")), m(msg("Try again.")));
  }
}
