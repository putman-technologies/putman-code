import {
  AuthSettingsWriteScope,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import { useId, useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { persistClientSettingsUpdate, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

interface RenameEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  /** The name the server reports, which every device shows. */
  readonly label: string;
  /** Null while this device is not connected to the environment. */
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
}

// The popup unmounts when closed, so each open starts from the current name.
function RenameEnvironmentForm({
  target,
  onSaveStart,
}: {
  readonly target: RenameEnvironmentTarget;
  readonly onSaveStart: () => () => void;
}) {
  const gt = useGT();
  const { environmentId, serverConfig } = target;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const blocked =
    serverConfig === null
      ? gt`Connect to this environment to rename it.`
      : serverConfig.environment.capabilities.environmentName !== true
        ? gt`Update PutmanCode on this environment to rename it.`
        : !canWriteSettings
          ? gt`Your session on this environment cannot change its settings.`
          : null;
  // Follows the live name until edited, so a rename from another device is not undone here.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? target.label;
  const [saving, setSaving] = useState(false);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const trimmed = name.trim();
  const canSave =
    !saving &&
    blocked === null &&
    trimmed !== target.label &&
    trimmed.length <= ENVIRONMENT_NAME_MAX_LENGTH;

  const save = async () => {
    if (!canSave) return;
    const onDone = onSaveStart();
    setSaving(true);
    // An empty name gives the environment its machine's name. A failure shows its own toast.
    const saved = await new Promise<boolean>((resolve) =>
      updateSettings(
        { environmentName: trimmed },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    setSaving(false);
    if (saved) onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Rename environment</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="environment-label">
            <T>Name</T>
          </Label>
          <Input
            id="environment-label"
            dir="auto"
            value={name}
            onChange={(event) =>
              setDraft(event.target.value === target.label ? null : event.target.value)
            }
            placeholder={gt`Machine name`}
            maxLength={ENVIRONMENT_NAME_MAX_LENGTH}
            disabled={saving || blocked !== null}
            autoFocus
          />
          {blocked !== null ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Renames an environment on its server, so every device shows the new name. */
export function RenameEnvironmentDialog({
  open,
  onOpenChange,
  target,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: RenameEnvironmentTarget;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <RenameEnvironmentForm
          target={target}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) handleOpenChange(false);
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

/**
 * PutmanCode: a name only this device shows, kept in client settings. Upstream's server rename
 * above changes the name on every device; this one leaves the server alone.
 */
export function RenameEnvironmentOnDeviceDialog({
  environmentId,
  hostLabel,
  displayName,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string;
  readonly displayName?: string | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [draft, setDraft] = useState(displayName ?? hostLabel);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const name = draft.trim();
  const override = name && name !== hostLabel ? name : undefined;

  function save() {
    if (saving || override === displayName) return;
    setSaving(true);
    setError(false);
    void persistClientSettingsUpdate((current) => {
      const environmentDisplayNames = { ...current.environmentDisplayNames };
      if (override) environmentDisplayNames[environmentId] = override;
      else delete environmentDisplayNames[environmentId];
      return { ...current, environmentDisplayNames };
    }).then(onClose, () => {
      setSaving(false);
      setError(true);
    });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Rename environment</T>
          </DialogTitle>
          <DialogDescription>
            {gt`Choose a name for this device. Leave it blank to use ${{ name: hostLabel }}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Input
              aria-label={gt`Display name`}
              placeholder={hostLabel}
              value={draft}
              maxLength={80}
              disabled={saving}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            {error && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                <T>Could not save the environment name. Try again.</T>
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={saving || override === displayName}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
