import { useGT } from "gt-react";
import { useState } from "react";
import { updateClientSettings } from "../../hooks/useSettings";
import { Input } from "../ui/input";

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
    <form
      className="grid gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <label htmlFor="putmanplus-display-name" className="text-sm font-medium">
        {gt`Your name`}
      </label>
      <Input
        id="putmanplus-display-name"
        autoComplete="name"
        maxLength={80}
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={save}
        className="max-w-sm"
      />
      <p className="text-xs text-muted-foreground">
        {gt`Shown in the sidebar instead of your email, on every device you sign in to.`}
      </p>
    </form>
  );
}
