import type { ReactNode } from "react";

import { HostSwitcher } from "@/components/host-switcher";
import { BackHeader } from "./back-header";
import { MenuHeader } from "./menu-header";

export function HostHeader({
  serverId,
  title,
  rightContent,
  showHome,
}: {
  serverId?: string;
  title: string;
  rightContent?: ReactNode;
  showHome?: boolean;
}) {
  const titleAccessory = <HostSwitcher title={title} serverId={serverId} />;
  return serverId ? (
    <MenuHeader titleAccessory={titleAccessory} rightContent={rightContent} showHome={showHome} />
  ) : (
    <BackHeader titleAccessory={titleAccessory} rightContent={rightContent} />
  );
}
