import { MIN_PASSWORD_LENGTH, type AdminUserSummary, type UserRole } from "@tn/core/contracts";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactElement } from "react";
import { copyText } from "../../../common/clipboard/copyText.ts";
import { ConfirmDialog, toastStore } from "../../../common/ui/index.ts";
import { accountActions, useAccountStore } from "../../account/index.ts";
import { SettingRow, SettingsGroup } from "../SettingRow.tsx";
import { adminUsersApi, type Pin } from "./api.ts";
import "./Users.css";

function generateTempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length] ?? "x").join("");
}

function RegistrationSection({ pin }: { pin: Pin }): ReactElement {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    adminUsersApi.getRegistrationSettings(pin).then(
      (res) => { if (active) setAllowed(res.allowPublicSignup); },
      (err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Could not load registration setting."); },
    );
    return () => { active = false; };
  }, [pin]);

  async function toggle(next: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await adminUsersApi.updateRegistrationSettings(pin, next);
      setAllowed(res.allowPublicSignup);
      toastStore.show({ message: res.allowPublicSignup ? "Public registrations enabled" : "Public registrations disabled" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update registration setting.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Registration">
      <SettingRow
        label="Allow new registrations"
        htmlFor="admin-allow-signup"
        description={
          allowed === true
            ? "Anyone can create an account on the sign-in page."
            : "Only admins and invited users can create accounts."
        }
      >
        <input
          id="admin-allow-signup"
          type="checkbox"
          checked={allowed === true}
          disabled={busy || allowed === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
      </SettingRow>
      {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
    </SettingsGroup>
  );
}

function CreateUserForm({ pin, onCreated }: { pin: Pin; onCreated(): Promise<void> }): ReactElement {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!name.trim() || !email.trim() || password.length < MIN_PASSWORD_LENGTH) {
      setError(`Provide name, email, and a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await adminUsersApi.create(pin, { name: name.trim(), email: email.trim(), password, role });
      setName("");
      setEmail("");
      setPassword("");
      setRole("user");
      toastStore.show({ message: "User created" });
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create user.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Add user">
      <form className="admin-users__form" onSubmit={(e) => void submit(e)}>
        <div className="admin-users__inline">
          <input className="settings-input" aria-label="Full name" placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="settings-input" aria-label="Email" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select className="settings-input" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value === "admin" ? "admin" : "user")}>
            <option value="user">User</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="admin-users__inline">
          <input
            className="settings-input"
            aria-label="Temporary password"
            type="text"
            placeholder={`Temporary password (${MIN_PASSWORD_LENGTH}+ chars)`}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className="settings-btn"
            onClick={() => {
              const generated = generateTempPassword();
              setPassword(generated);
              void copyText(generated).then(() => toastStore.show({ message: "Generated password copied" }));
            }}
          >
            Generate
          </button>
          <button type="submit" className="settings-btn settings-btn--primary" disabled={busy}>
            {busy ? "Creating…" : "Create user"}
          </button>
        </div>
        {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
      </form>
    </SettingsGroup>
  );
}

function UserRow(props: {
  u: AdminUserSummary;
  pin: Pin;
  isSelf: boolean;
  isLastAdmin: boolean;
  busy: boolean;
  onAction(fn: () => Promise<unknown>, okMessage: string, selfAffected?: boolean): void;
  onRequestDelete(): void;
}): ReactElement {
  const { u, pin, isSelf, isLastAdmin, busy, onAction, onRequestDelete } = props;
  const nextRole: UserRole = u.role === "admin" ? "user" : "admin";
  return (
    <div className="admin-users__row">
      <div className="admin-users__meta">
        <span className="admin-users__name">
          <span>{u.name}</span>
          <span className="admin-users__badge">{u.role}</span>
          {u.twoFactorEnabled ? <span className="admin-users__badge">2FA</span> : null}
          {u.banned ? <span className="admin-users__badge admin-users__badge--danger">Banned</span> : null}
        </span>
        <span className="admin-users__sub">
          {u.email} · Joined {new Date(u.createdAt).toLocaleDateString()}
        </span>
      </div>
      <div className="admin-users__inline">
        <button type="button" className="settings-btn" disabled={busy || (isLastAdmin && nextRole !== "admin")} onClick={() => onAction(() => adminUsersApi.setRole(pin, u.id, nextRole), `Role updated to ${nextRole}`, isSelf && nextRole !== "admin")}>
          Make {nextRole}
        </button>
        <button type="button" className="settings-btn" disabled={busy || (!u.banned && isLastAdmin)} onClick={() => onAction(() => (u.banned ? adminUsersApi.unban(pin, u.id) : adminUsersApi.ban(pin, u.id)), u.banned ? "User unbanned" : "User banned", isSelf && !u.banned)}>
          {u.banned ? "Unban" : "Ban"}
        </button>
        <button type="button" className="settings-btn" disabled={busy} onClick={() => onAction(() => adminUsersApi.revokeSessions(pin, u.id), "Sessions revoked", isSelf)}>
          Revoke sessions
        </button>
        <button type="button" className="settings-btn" disabled={busy || isSelf || isLastAdmin} onClick={onRequestDelete}>
          Delete
        </button>
      </div>
    </div>
  );
}

function DeleteUserConfirm(props: {
  user: AdminUserSummary;
  onCancel(): void;
  onConfirm(): void;
}): ReactElement {
  const { user, onCancel, onConfirm } = props;
  return (
    <ConfirmDialog
      title={`Delete ${user.name}?`}
      description={`This will permanently delete "${user.email}", their personal workspace, and their private notes in shared workspaces. This cannot be undone.`}
      confirmLabel="Delete user"
      danger
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export function UsersTab(): ReactElement {
  const current = useAccountStore((s) => s.current);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(null);

  const account = current?.index;
  const userId = current?.user.userId;
  const isAdmin = current?.user.role === "admin";
  const pin = useMemo<Pin | null>(() => (account !== undefined && userId !== undefined ? { account, userId } : null), [account, userId]);

  const load = useCallback(async () => {
    if (!pin || !isAdmin) return;
    try {
      const res = await adminUsersApi.list(pin);
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load users.");
    }
  }, [pin, isAdmin]);

  useEffect(() => {
    if (!pin || !isAdmin) return;
    let active = true;
    adminUsersApi.list(pin).then(
      (res) => { if (active) setUsers(res.users); },
      (err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Could not load users."); },
    );
    return () => { active = false; };
  }, [pin, isAdmin]);

  if (!current || !pin || !isAdmin) {
    return <p className="admin-users__hint">Admin access is required to manage users.</p>;
  }

  const activeAdminCount = users.filter((u) => u.role === "admin" && !u.banned).length;

  async function runAction(fn: () => Promise<unknown>, okMessage: string, selfAffected = false): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toastStore.show({ message: okMessage });
      if (selfAffected) await accountActions.refreshAccounts();
      else await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-users">
      <RegistrationSection pin={pin} />
      <CreateUserForm pin={pin} onCreated={load} />
      <SettingsGroup title={`Users (${users.length})`}>
        <div className="admin-users__list">
          {users.map((u) => (
            <UserRow
              key={u.id}
              u={u}
              pin={pin}
              isSelf={u.id === current.user.userId}
              isLastAdmin={u.role === "admin" && !u.banned && activeAdminCount <= 1}
              busy={busy}
              onAction={(fn, msg, selfAffected) => void runAction(fn, msg, selfAffected)}
              onRequestDelete={() => setDeleteTarget(u)}
            />
          ))}
          {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
        </div>
      </SettingsGroup>
      {deleteTarget !== null ? (
        <DeleteUserConfirm
          user={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            const target = deleteTarget;
            setDeleteTarget(null);
            void runAction(() => adminUsersApi.remove(pin, target.id), "User deleted");
          }}
        />
      ) : null}
    </div>
  );
}
