import type {
  ComputerAppAccess,
  ComputerUseSettings as ComputerUseConfig,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const fold = (app: string) =>
  app
    .trim()
    .toLowerCase()
    .replace(/\.app$/, "");

/**
 * Settings → Devices → Computer use: which of this Mac's apps agents may see and control. The Mac
 * shows a badge with Stop (⌃⌥⌘.) while an agent works, and in "ask" mode a card for each new app.
 */
export function ComputerUseSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const computerUse = useScopedSettings((settings) => settings.computerUse);
  const updateSettings = useUpdateScopedSettings();
  const save = (patch: Partial<ComputerUseConfig>) => updateSettings({ computerUse: patch });

  const accessLabel = (access: string) =>
    access === "ask" ? gt`Ask before a new app` : gt`All apps`;

  return (
    <SettingsSection
      id="computer-use"
      title={gt`Computer use`}
      description={gt`What agents may do on this Mac's screen. While one works, a badge in the corner names the chat and holds a Stop button; ⌃⌥⌘. stops it too.`}
    >
      <SettingsRow
        serverScoped
        settingKeys={["computerUse"]}
        {...searchableSetting("computer-use-access")}
        description={
          computerUse.appAccess === "ask"
            ? gt`The Mac asks you the first time a chat wants an app that isn't allowed below.`
            : gt`Agents may use any app except those blocked below.`
        }
        control={
          <Select
            value={computerUse.appAccess}
            onValueChange={(next) => {
              if (next === "all" || next === "ask") save({ appAccess: next as ComputerAppAccess });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Apps agents may use`}>
              <SelectValue>{(value: string) => accessLabel(value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="all">{accessLabel("all")}</SelectItem>
              <SelectItem value="ask">{accessLabel("ask")}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      {computerUse.appAccess === "ask" ? (
        <SettingsRow
          serverScoped
          settingKeys={["computerUse"]}
          {...searchableSetting("computer-use-allowed")}
          description={gt`Agents use these without asking. "Always allow" on the Mac adds to this list.`}
          control={
            <AppList
              apps={computerUse.allowedApps}
              label={gt`Allowed apps`}
              onChange={(allowedApps) => save({ allowedApps })}
            />
          }
        />
      ) : null}
      <SettingsRow
        serverScoped
        settingKeys={["computerUse"]}
        {...searchableSetting("computer-use-blocked")}
        description={gt`Agents never see or control these apps.`}
        control={
          <AppList
            apps={computerUse.blockedApps}
            label={gt`Blocked apps`}
            onChange={(blockedApps) => save({ blockedApps })}
          />
        }
      />
    </SettingsSection>
  );
}

function AppList({
  apps,
  label,
  onChange,
}: {
  readonly apps: readonly string[];
  readonly label: string;
  readonly onChange: (apps: string[]) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const name = draft.trim();
  const duplicate = apps.some((app) => fold(app) === fold(name));
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 sm:w-96">
      {apps.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={label}>
          {apps.map((app) => (
            <li
              key={app}
              className="inline-flex items-center gap-1 rounded-md border border-input bg-background py-0.5 ps-2 pe-0.5 text-xs"
            >
              {app}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove ${{ app }}`}
                onClick={() => onChange(apps.filter((other) => other !== app))}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name === "" || duplicate) return;
          onChange([...apps, name]);
          setDraft("");
        }}
      >
        <Input
          size="sm"
          className="min-w-0 flex-1"
          aria-label={label}
          placeholder={gt`App name, such as Safari`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" size="xs" disabled={name === "" || duplicate}>
          <T>Add</T>
        </Button>
      </form>
    </div>
  );
}
