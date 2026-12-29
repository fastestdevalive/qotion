import { assignableInviteRoles } from "@tn/core/domain";
import type { ReactElement } from "react";
import { useIsMobile } from "../../../common/layout/useIsMobile.ts";
import { changeServerInPhoneApp } from "../../../common/phone-app/index.ts";
import { Link } from "../../../common/routing/index.ts";
import { IconPlus, IconSettings, MenuSeparator } from "../../../common/ui/index.ts";
import { useAccountStore } from "../useStore.ts";

interface WorkspaceShortcutsProps {
  /** `/u/:n/w/:slug` of the current workspace. */
  base: string;
  onNavigate: () => void;
}

/** Settings, Invite members and (in the phone app) Change server rows at the top of the workspace menu. */
export function WorkspaceShortcuts({ base, onNavigate }: WorkspaceShortcutsProps): ReactElement {
  // The Members tab's rule for showing its invite button.
  const canInvite = useAccountStore((s) => {
    const ws = s.workspace?.workspace;
    return ws?.kind === "shared" && assignableInviteRoles(ws.role).length > 0;
  });
  // Phones land on the section list.
  const settings = useIsMobile() ? `${base}/settings` : `${base}/settings/appearance`;
  const changeServer = changeServerInPhoneApp();
  return (
    <>
      <div className="account-switcher__actions">
        <Link to={settings} className="account-switcher__action" onClick={onNavigate}>
          <IconSettings size={14} />
          <span>Settings</span>
        </Link>
        {canInvite && (
          <Link to={`${base}/settings/members?invite=1`} className="account-switcher__action" onClick={onNavigate}>
            <IconPlus size={14} />
            <span>Invite members</span>
          </Link>
        )}
        {changeServer !== null && (
          <button type="button" className="account-switcher__action" onClick={changeServer}>
            <span>Change server</span>
          </button>
        )}
      </div>
      <MenuSeparator />
    </>
  );
}
