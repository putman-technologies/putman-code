import { useAtomValue } from "@effect/atom-react";
import { secondBrainErrorMessage } from "@t3tools/client-runtime/state/second-brain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { ensureLocalApi } from "~/localApi";
import { secondBrain } from "~/state/secondBrain";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

/** The Second Brain switch for one checkout; turning it off offers to delete what it saved. */
export function SecondBrainSetting({
  environmentId,
  projectId,
  projectTitle,
  enabled,
  editable,
  supportsClear,
  description,
  onToggle,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly enabled: boolean;
  readonly editable: boolean;
  /** Older servers cannot clear, so turning off just turns off there. */
  readonly supportsClear: boolean;
  readonly description: ReactNode;
  readonly onToggle: (enabled: boolean) => Promise<AtomCommandResult<void, unknown>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const clearBrain = useAtomCommand(secondBrain.clear, { reportFailure: false });
  const canClear = useAtomValue(secondBrain.clear.permissionAtom(environmentId));

  const clear = async () => {
    const result = await clearBrain({ environmentId, input: { projectId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not clear Second Brain"),
          description: secondBrainErrorMessage(squashAtomCommandFailure(result), m),
        }),
      );
  };
  const turnOff = async (andClear: boolean) => {
    setAsking(false);
    setBusy(true);
    const result = await onToggle(false);
    if (result._tag === "Success" && andClear) await clear();
    setBusy(false);
  };
  const confirmClear = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt("Clear Second Brain for {project}?", { project: projectTitle }),
        gt(
          "This deletes its saved chats, copied files and notes. Chats in the project do not change.",
        ),
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    await clear();
    setBusy(false);
  };

  return (
    <>
      <SettingsRow
        title={gt("Save this project to Second Brain")}
        description={description}
        control={
          <div className="flex items-center gap-2">
            {supportsClear ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !canClear}
                onClick={() => void confirmClear()}
              >
                {gt("Clear saved data")}
              </Button>
            ) : null}
            <Switch
              checked={enabled}
              disabled={busy || !editable}
              aria-label={gt("Save this project to Second Brain")}
              onCheckedChange={(checked) => {
                if (checked || !supportsClear) void onToggle(checked);
                else setAsking(true);
              }}
            />
          </div>
        }
      />
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt("Turn off Second Brain for {project}?", { project: projectTitle })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt(
                "New chats stop being saved. You can keep what is already saved, or delete its saved chats, copied files and notes now.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {gt("Cancel")}
            </AlertDialogClose>
            <Button variant="outline" onClick={() => void turnOff(false)}>
              {gt("Keep saved data")}
            </Button>
            <Button variant="destructive" disabled={!canClear} onClick={() => void turnOff(true)}>
              {gt("Turn off and clear")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
