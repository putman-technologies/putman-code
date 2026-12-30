import { useAtomValue } from "@effect/atom-react";
import { initialsOf } from "@t3tools/client-runtime/account-initials";
import { activePeople, offersPeople } from "@t3tools/client-runtime/state/people";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { PlusIcon, UsersRoundIcon, type LucideIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ComponentProps, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { peopleByEnvironmentAtom } from "../../state/people";
import { environmentPresentations } from "../../state/presentation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { ApprovalsInboxButton } from "./ApprovalsInbox";

const MAX_TEAMMATE_INITIALS = 3;

function NavRow({
  icon: Icon,
  label,
  active = false,
  hint,
  trailing,
  ...rest
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  hint?: string | null | undefined;
  trailing?: ReactNode;
} & Omit<ComponentProps<typeof SidebarMenuButton>, "children" | "isActive">) {
  return (
    <SidebarMenuButton {...rest} aria-current={active ? "page" : undefined} isActive={active}>
      <Icon strokeWidth={1.7} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? (
        // The shortcut is a visual hint; the row's name stays its label, as the old button's was.
        <span
          aria-hidden
          className="shrink-0 text-xs font-normal tabular-nums text-sidebar-muted-foreground/70"
        >
          {hint}
        </span>
      ) : null}
      {trailing}
    </SidebarMenuButton>
  );
}

/**
 * What the People row needs: whether the viewer is a teammate on every server that lists people
 * (a teammate cannot manage people), and up to three teammates' initials, one per name.
 */
function usePeopleRow(): {
  readonly teammateEverywhere: boolean;
  readonly initials: ReadonlyArray<{ readonly name: string; readonly initials: string }>;
} {
  const peopleByEnvironment = useAtomValue(peopleByEnvironmentAtom);
  const names = new Set<string>();
  let teammateEverywhere = peopleByEnvironment.size > 0;
  for (const people of peopleByEnvironment.values()) {
    if (people.selfPersonId === undefined) teammateEverywhere = false;
    for (const person of activePeople(people)) {
      if (person.personId !== people.selfPersonId) names.add(person.name);
    }
  }
  return {
    teammateEverywhere,
    initials: [...names]
      .slice(0, MAX_TEAMMATE_INITIALS)
      .map((name) => ({ name, initials: initialsOf(name, "") })),
  };
}

/**
 * Stoke's labeled sidebar navigation: a new chat, what waits on the user, and the people they
 * share with. Usage and the Engineering Playbook sit in the footer; Server Status lives in the
 * workspace card's menu at the top.
 */
export function SidebarNavRows({
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadTooltip,
}: {
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadTooltip: ReactNode | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const path = useLocation({ select: (loc) => loc.pathname });
  // Older servers have no people; the row shows once any connected environment does.
  const peopleOffered = useAtomValue(environmentPresentations.serverConfigsAtom, (configs) =>
    [...configs.values()].some((config) => offersPeople(config)),
  );
  const peopleRow = usePeopleRow();
  const teammateInitials = peopleRow.initials;
  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const newThreadRow = (
    <NavRow
      icon={PlusIcon}
      variant="outline"
      label={gt`New chat`}
      hint={newThreadShortcutLabel}
      disabled={newThreadDisabled}
      onClick={onNewThread}
    />
  );
  return (
    <nav aria-label={gt`Workspace navigation`}>
      <SidebarMenu>
        <SidebarMenuItem>
          {newThreadTooltip ? (
            <SharedTooltipTrigger render={newThreadRow} label={newThreadTooltip} side="right" />
          ) : (
            newThreadRow
          )}
        </SidebarMenuItem>
        <SidebarMenuItem>
          <ApprovalsInboxButton variant="row" onNavigate={closeOnMobile} />
        </SidebarMenuItem>
        {peopleOffered && !peopleRow.teammateEverywhere ? (
          <SidebarMenuItem>
            <NavRow
              icon={UsersRoundIcon}
              label={gt`People`}
              active={path === "/settings/access"}
              onClick={() => {
                closeOnMobile();
                void navigate({ to: "/settings/access", hash: "people" });
              }}
              trailing={
                teammateInitials.length > 0 ? (
                  <span aria-hidden className="flex shrink-0 -space-x-1">
                    {teammateInitials.map((teammate) => (
                      <span
                        key={teammate.name}
                        className="inline-flex size-4 items-center justify-center rounded-full bg-muted text-4xs leading-none font-medium text-muted-foreground ring-2 ring-sidebar"
                      >
                        {teammate.initials}
                      </span>
                    ))}
                  </span>
                ) : null
              }
            />
          </SidebarMenuItem>
        ) : null}
      </SidebarMenu>
    </nav>
  );
}
