import {
  type CloudComputerSettings as CloudComputerConfig,
  type EnvironmentId,
  isSecretReference,
  type SecretReference,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { Button, InlineButton } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const IDLE_MINUTES = [5, 10, 15, 30] as const;
const INSTABOX_DASHBOARD_URL = "https://dashboard.instabox.sh";

/**
 * Settings → Devices → Cloud computer: the InstaBox account behind the Linux desktop agents use
 * with `computer: cloud`, and how soon it pauses when no agent is using it.
 */
export function CloudComputerSettings() {
  const gt = useGT();
  const { target } = useSettingsScope();
  return (
    <SettingsSection
      id="cloud-computer"
      title={gt`Cloud computer`}
      description={gt`A Linux desktop with a browser that agents can use instead of your Mac, so your screen stays yours. It runs on InstaBox and is billed to your InstaBox account.`}
    >
      {target === null ? null : (
        <CloudComputerRows key={target.environmentId} environmentId={target.environmentId} />
      )}
    </SettingsSection>
  );
}

function CloudComputerRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const cloud = useScopedSettings((settings) => settings.cloudComputer);
  const updateSettings = useUpdateScopedSettings();
  const sources = useSecretSources(environmentId);
  const [draft, setDraft] = useState<string | SecretReference | null>(null);
  const saved = cloud.instaboxApiKey;
  const isSaved = typeof saved === "string" ? saved.length > 0 : true;
  const value = draft ?? (isSecretReference(saved) ? saved : "");
  const submission = typeof value === "string" ? value.trim() : value;

  const save = (patch: Partial<CloudComputerConfig>) =>
    updateSettings({ cloudComputer: patch }, { onFailed: () => setDraft(null) });

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["cloudComputer"]}
        {...searchableSetting("cloud-computer-key")}
        description={
          <>
            {isSaved
              ? gt`Agents can use the cloud computer. It starts on first use.`
              : gt`Add an InstaBox API key to turn the cloud computer on.`}{" "}
            <InlineButton
              render={<a href={INSTABOX_DASHBOARD_URL} target="_blank" rel="noreferrer noopener" />}
            >
              <T>Get a key</T>
              <ExternalLinkIcon aria-hidden className="size-3" />
            </InlineButton>
          </>
        }
        control={
          <form
            className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-96"
            onSubmit={(event) => {
              event.preventDefault();
              if (submission === "") return;
              save({ instaboxApiKey: submission });
              setDraft(null);
            }}
          >
            <SecretSourceInput
              size="sm"
              className="min-w-0 flex-1"
              aria-label={gt`InstaBox API key`}
              environmentId={environmentId}
              configured={isSaved && !isSecretReference(saved)}
              value={value}
              sources={sources}
              onChange={(event) => setDraft(event.target.value)}
              onSecretChange={(secret) => setDraft(secret ?? "")}
            />
            {isSaved ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  save({ instaboxApiKey: "" });
                  setDraft(null);
                }}
              >
                <T>Remove</T>
              </Button>
            ) : null}
            <Button type="submit" size="xs" disabled={submission === "" || draft === null}>
              <T>Save</T>
            </Button>
          </form>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["cloudComputer"]}
        {...searchableSetting("cloud-computer-idle")}
        description={gt`InstaBox pauses the cloud computer when no agent has used it for this long, and wakes it on the next use. It costs nothing while paused.`}
        control={
          <Select
            value={String(cloud.idleMinutes)}
            onValueChange={(next) => {
              const minutes = Number(next);
              if (IDLE_MINUTES.some((choice) => choice === minutes)) save({ idleMinutes: minutes });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Pause when idle for`}>
              <SelectValue>{(minutes: string) => gt`${{ minutes }} minutes`}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {IDLE_MINUTES.map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>
                  {gt`${{ minutes }} minutes`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}
