import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { UserRoundIcon } from "lucide-react";
import { usePutmanPlusStatus } from "../../account/putmanPlus";
import { useClientSettings } from "../../hooks/useSettings";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { initialsOf } from "@t3tools/client-runtime/account-initials";

/**
 * PutmanCode: who is signed in to Stoke account, as an avatar at the left of the sidebar footer. It opens
 * the account; the tooltip and label carry the name and sync state the old card spelled out.
 */
export function SidebarAccountButton() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const status = usePutmanPlusStatus();
  const displayName = useClientSettings((settings) => settings.accountDisplayName.trim());
  const signedIn = status.state !== "signedOut";
  const needsAttention = signedIn && (status.state === "error" || status.keys === "locked");
  const name = signedIn ? displayName || status.email : null;
  const detail = !signedIn
    ? gt`Sign in`
    : status.state === "syncing"
      ? gt`Syncing…`
      : status.state === "offline"
        ? gt`Offline`
        : needsAttention
          ? gt`Needs attention`
          : gt`Synced`;
  const label =
    name === null ? gt`Account: ${{ detail }}` : gt`Account: ${{ name }}, ${{ detail }}`;
  return (
    <SharedTooltipTrigger
      side="top"
      label={label}
      render={
        <button
          type="button"
          aria-label={label}
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            void navigate({ to: "/settings/general", hash: "putmanplus" });
          }}
          className="group/account relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        />
      }
    >
      <span
        aria-hidden
        className="flex size-7 items-center justify-center rounded-full bg-primary/12 text-2xs font-semibold tracking-wide text-primary ring-1 ring-primary/20 ring-inset group-hover/account:bg-primary/18"
      >
        {status.state === "signedOut" ? (
          <UserRoundIcon className="size-3.5" />
        ) : (
          initialsOf(displayName, status.email)
        )}
      </span>
      {needsAttention ? (
        <span
          aria-hidden
          className="absolute end-0.5 top-0.5 size-2 rounded-full bg-warning ring-2 ring-sidebar"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}
