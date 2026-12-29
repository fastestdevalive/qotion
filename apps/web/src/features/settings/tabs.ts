import { createElement, type ComponentType, type ReactNode } from "react";
import {
  IconBell,
  IconKey,
  IconPeople,
  IconPlug,
  IconSettings,
  IconSliders,
  IconTeamspace,
} from "../../common/ui/index.ts";
import { AccountTab } from "./account/index.ts";
import { ApiTokensAction, ApiTokensTab } from "./api-tokens/index.ts";
import { AppearanceTab } from "./AppearanceTab.tsx";
import { ConnectionsTab } from "./connections/index.ts";
import { McpGate } from "./McpGate.tsx";
import { MembersAction, MembersTab } from "./members/index.ts";
import { NotificationsTab } from "./notifications/index.ts";
import { TeamsAction, TeamsTab } from "./teams/index.ts";
import { UsersTab } from "./users/UsersTab.tsx";
import { WorkspaceTab } from "./workspace/index.ts";

export type SettingsGroupId = "account" | "workspace" | "integrations";
export type SettingsTab = {
  id: string;
  /** Nav label and section title. */
  label: string;
  group: SettingsGroupId;
  /** Nav icon; the account section shows the user's avatar instead. */
  icon?: ComponentType<{ size?: number }>;
  subtitle: string;
  /** The section's primary action, right of its title. */
  action?: () => ReactNode;
  render: () => ReactNode;
};

/** Nav groups in display order. */
export const settingsGroups: ReadonlyArray<{ id: SettingsGroupId; label: string }> = [
  { id: "account", label: "Account" },
  { id: "workspace", label: "Workspace" },
  { id: "integrations", label: "Integrations" },
];

/** Section registry for the settings screen, listed group by group. */
export const settingsTabs: SettingsTab[] = [
  {
    id: "account",
    label: "My account",
    group: "account",
    subtitle: "Your profile and how you sign in.",
    render: () => createElement(AccountTab),
  },
  {
    id: "appearance",
    label: "Appearance",
    group: "account",
    icon: IconSliders,
    subtitle: "Choose how Qotion looks for you.",
    render: () => createElement(AppearanceTab),
  },
  {
    id: "notifications",
    label: "Notifications",
    group: "account",
    icon: IconBell,
    subtitle: "Choose what reaches you, and where.",
    render: () => createElement(NotificationsTab),
  },
  {
    id: "users",
    label: "Users",
    group: "account",
    icon: IconPeople,
    subtitle: "Manage instance user accounts, roles, bans, and registration.",
    render: () => createElement(UsersTab),
  },
  {
    id: "workspace",
    label: "General",
    group: "workspace",
    icon: IconSettings,
    subtitle: "This workspace's name and icon.",
    render: () => createElement(WorkspaceTab),
  },
  {
    id: "members",
    label: "Members",
    group: "workspace",
    icon: IconPeople,
    subtitle: "People in this workspace and their roles.",
    action: () => createElement(MembersAction),
    render: () => createElement(MembersTab),
  },
  {
    id: "teams",
    label: "Teamspaces",
    group: "workspace",
    icon: IconTeamspace,
    subtitle: "Teamspaces group pages for a team.",
    action: () => createElement(TeamsAction),
    render: () => createElement(TeamsTab),
  },
  {
    id: "connections",
    label: "Connections",
    group: "integrations",
    icon: IconPlug,
    subtitle: "Apps connected to Qotion through MCP.",
    render: () => createElement(McpGate, { feature: "Connections", children: createElement(ConnectionsTab) }),
  },
  {
    id: "api-tokens",
    label: "API tokens",
    group: "integrations",
    icon: IconKey,
    subtitle: "Tokens let scripts and agents use the API as you.",
    action: () => createElement(McpGate, { children: createElement(ApiTokensAction) }),
    render: () => createElement(McpGate, { feature: "API tokens", children: createElement(ApiTokensTab) }),
  },
];
