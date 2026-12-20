import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronsUpDownIcon, UserRoundIcon } from "lucide-react";
import { usePutmanPlusStatus } from "../../account/putmanPlus";
import { cn } from "../../lib/utils";
import { useSidebarMobile } from "../ui/sidebar";

function initialsOf(email: string): string {
  const name = email.split("@")[0] ?? "";
  const parts = name.split(/[._+-]+/).filter((part) => part.length > 0);
  const letters =
    parts.length > 1
      ? `${parts[0]![0]}${parts[1]![0]}`
      : name.replace(/[^a-z0-9]/gi, "").slice(0, 2);
  return letters.toUpperCase();
}

/** PutmanCode: who is signed in to PutmanPlus, at the foot of the sidebar. It opens the account. */
export function SidebarAccountCard() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const status = usePutmanPlusStatus();
  const signedIn = status.state !== "signedOut";
  const detail = !signedIn
    ? gt`Sign in`
    : status.state === "syncing"
      ? gt`Syncing…`
      : status.state === "offline"
        ? gt`Offline`
        : status.state === "error" || status.keys === "locked"
          ? gt`Needs attention`
          : gt`Synced`;
  const needsAttention = signedIn && (status.state === "error" || status.keys === "locked");
  return (
    <button
      type="button"
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({ to: "/settings/general", hash: "putmanplus" });
      }}
      className="group/account flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-(--control-radius) border-t border-sidebar-border px-1.5 pt-2.5 pb-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-data-[collapsible=icon]:hidden"
    >
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold tracking-wide text-primary ring-1 ring-inset ring-primary/20"
      >
        {signedIn ? initialsOf(status.email) : <UserRoundIcon className="size-4" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-sidebar-foreground">
          {signedIn ? status.email : gt`Account`}
        </span>
        <span
          className={cn(
            "truncate text-xs text-sidebar-muted-foreground",
            needsAttention && "text-warning",
          )}
        >
          {detail}
        </span>
      </span>
      <ChevronsUpDownIcon
        aria-hidden
        className="size-4 shrink-0 text-sidebar-muted-foreground group-hover/account:text-sidebar-foreground"
      />
    </button>
  );
}
