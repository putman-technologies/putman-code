import { useGT } from "gt-react";
import { ListFilterIcon } from "lucide-react";

import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import type { SidebarShelfToggle } from "./SidebarProjectScopeMenu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

/** Chat mode's menu for the chats the sidebar hides, which the project menu holds in Code mode. */
export function SidebarShelfMenu({
  snoozedToggle,
  settledToggle,
  factoryToggle,
  othersToggle,
}: {
  readonly snoozedToggle: SidebarShelfToggle;
  readonly settledToggle: SidebarShelfToggle;
  readonly factoryToggle: SidebarShelfToggle;
  readonly othersToggle?: SidebarShelfToggle;
}) {
  const gt = useGT();
  const rows = [
    { label: gt`Show snoozed chats`, toggle: snoozedToggle },
    { label: gt`Show settled chats`, toggle: settledToggle },
    { label: gt`Show factory chats`, toggle: factoryToggle },
    ...(othersToggle ? [{ label: gt`Show everyone's chats`, toggle: othersToggle }] : []),
  ];
  return (
    <Menu>
      <MenuTrigger render={<SidebarHeaderIconButton label={gt`Hidden chats`} />}>
        <ListFilterIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="start">
        {rows.map(({ label, toggle }) => (
          <MenuCheckboxItem
            key={label}
            checked={toggle.expanded}
            onCheckedChange={() => toggle.onToggle()}
          >
            <span className="flex items-center gap-4">
              <span className="flex-1">{label}</span>
              <span className="tabular-nums text-muted-foreground">{toggle.count}</span>
            </span>
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
