import { useGT } from "gt-react";
import { useState } from "react";
import { updateClientSettings } from "../../hooks/useSettings";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";

/** The name the sidebar's account card shows in place of the email. Client settings sync, so it follows the account. */
export function PutmanPlusDisplayName({ saved }: { readonly saved: string }) {
  const gt = useGT();
  const [draft, setDraft] = useState(saved);
  const save = () => {
    const next = draft.trim();
    setDraft(next);
    if (next !== saved) void updateClientSettings({ accountDisplayName: next });
  };
  return (
    <SettingsRow
      title={gt`Your name`}
      description={gt`Shown in the sidebar instead of your email, on every device you sign in to.`}
      control={
        <form
          className="w-full @min-[32rem]/settings-row:w-56"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input
            aria-label={gt`Your name`}
            autoComplete="name"
            maxLength={80}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onBlur={save}
          />
        </form>
      }
    />
  );
}
