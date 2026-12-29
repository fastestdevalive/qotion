import type { ReactElement } from "react";
import { useAccountStore } from "../account/index.ts";
import { settingsGroups, settingsTabs, type SettingsTab } from "./tabs.ts";
import { WorkspaceIdentity } from "./WorkspaceIdentity.tsx";

/** The section links under their group labels, shared by the desktop nav and the mobile list. */
export function SettingsNavGroups({ link }: { link: (entry: SettingsTab) => ReactElement }): ReactElement {
  const workspaceName = useAccountStore((s) => s.workspace?.workspace.name ?? null);
  const isAdmin = useAccountStore((s) => s.current?.user.role === "admin");
  return (
    <>
      {settingsGroups.map((group) => {
        // The Workspace group is headed by the workspace itself; its accessible name says both.
        const named = group.id === "workspace" && workspaceName !== null;
        return (
          <div
            key={group.id}
            className="settings__group"
            role="group"
            aria-label={named ? `${group.label}: ${workspaceName}` : group.label}
          >
            <div className="settings__group-label">{named ? <WorkspaceIdentity place="nav" /> : group.label}</div>
            {settingsTabs.filter((entry) => entry.group === group.id && (entry.id !== "users" || isAdmin)).map(link)}
          </div>
        );
      })}
    </>
  );
}
