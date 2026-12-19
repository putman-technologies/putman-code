import type { EnvironmentId, SecretProviderConfig, SecretProviderId } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SecretInput } from "./SecretInput";
import {
  draftFromSecretProvider,
  emptySecretProviderDraft,
  type OnePasswordSignIn,
  secretProviderFromDraft,
  type SecretProviderDraft,
} from "./SecretProviderDialog.logic";

/** Mounted per open, so each open starts from a fresh draft. */
export function SecretProviderDialog({
  onClose,
  environmentId,
  environmentLabel,
  existingIds,
  existing,
}: {
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly existingIds: ReadonlySet<string>;
  readonly existing?: { readonly id: SecretProviderId; readonly config: SecretProviderConfig };
}) {
  const messages = useMessages();
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [draft, setDraft] = useState<SecretProviderDraft>(
    existing ? draftFromSecretProvider(existing.config) : emptySecretProviderDraft,
  );
  const [submitted, setSubmitted] = useState(false);
  const result = secretProviderFromDraft(
    draft,
    existingIds,
    existing ? { mode: "edit", id: existing.id } : { mode: "add" },
    messages,
  );
  const issues = Result.isFailure(result) ? result.failure : {};
  const nameError = submitted ? issues.name : undefined;
  const accountError = submitted ? issues.account : undefined;
  const tokenError = submitted ? issues.token : undefined;
  const serviceAccount = draft.signIn === "service_account";

  const update = (patch: Partial<SecretProviderDraft>) => setDraft({ ...draft, ...patch });
  const save = () => {
    setSubmitted(true);
    if (Result.isFailure(result)) return;
    updateSettings({ secretProviders: { [result.success.id]: result.success.config } });
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {existing ? gt`Edit ${{ label: existing.config.label }}` : gt`Add a 1Password provider`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Keys and tokens on <Var>{environmentLabel}</Var> can read values from it by name, and
              chats there can look up and save passwords. PutmanCode uses the op CLI on that
              machine.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="secret-provider-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="secret-provider-name">
                <T>Name</T>
              </Label>
              <Input
                id="secret-provider-name"
                placeholder={gt`Personal`}
                value={draft.name}
                onChange={(event) => update({ name: event.target.value })}
                maxLength={64}
                aria-invalid={nameError !== undefined}
                aria-describedby={
                  nameError !== undefined ? "secret-provider-name-error" : undefined
                }
                autoFocus
              />
              {nameError !== undefined ? (
                <p
                  id="secret-provider-name-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {nameError}
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label id="secret-provider-sign-in-label">
                <T>Sign in with</T>
              </Label>
              <RadioGroup
                aria-labelledby="secret-provider-sign-in-label"
                value={draft.signIn}
                onValueChange={(value) => update({ signIn: value as OnePasswordSignIn })}
              >
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm">
                  <Radio value="app" className="mt-0.5" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">
                      <T>1Password app</T>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        On a Mac or PC with 1Password. Sees every vault and can ask for Touch ID.
                      </T>
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm">
                  <Radio value="service_account" className="mt-0.5" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">
                      <T>Service account</T>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        On a server. Sees only the vaults you shared with it, never Personal or
                        Private.
                      </T>
                    </span>
                  </span>
                </label>
              </RadioGroup>
            </div>
            {serviceAccount ? (
              <div className="grid gap-1.5">
                <Label htmlFor="secret-provider-token">
                  <T>Service account token</T>
                </Label>
                <SecretInput
                  id="secret-provider-token"
                  configured={draft.storedToken !== undefined}
                  placeholder="ops_…"
                  value={draft.token}
                  onChange={(event) => update({ token: event.target.value })}
                  aria-invalid={tokenError !== undefined}
                  aria-describedby={
                    tokenError !== undefined ? "secret-provider-token-error" : undefined
                  }
                />
                {tokenError !== undefined ? (
                  <p
                    id="secret-provider-token-error"
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {tokenError}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  <T>
                    Create one on 1Password.com under Developer → Service Accounts. PutmanCode keeps
                    it in an owner-only file on the server and never shows it again.
                  </T>
                </p>
              </div>
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor="secret-provider-account">
                  <T>Account</T>
                </Label>
                <Input
                  id="secret-provider-account"
                  placeholder="my.1password.com"
                  value={draft.account}
                  onChange={(event) => update({ account: event.target.value })}
                  maxLength={253}
                  spellCheck={false}
                  aria-invalid={accountError !== undefined}
                  aria-describedby={
                    accountError !== undefined ? "secret-provider-account-error" : undefined
                  }
                />
                {accountError !== undefined ? (
                  <p
                    id="secret-provider-account-error"
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {accountError}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  <T>
                    The account shorthand, sign-in address without https://, or ID that op account
                    list shows. Turn on Settings → Developer → Integrate with 1Password CLI in the
                    1Password app.
                  </T>
                </p>
              </div>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form="secret-provider-form"
            disabled={submitted && Result.isFailure(result)}
          >
            {existing ? gt`Save changes` : gt`Add provider`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
