import { DISPLAY_NAME_MAX, type DeviceAccount } from "@tn/core/contracts";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import { toastStore } from "../../../common/ui/index.ts";
import { accountActions, useAccountStore } from "../../account/index.ts";
import { SettingRow, SettingsGroup } from "../SettingRow.tsx";
import { Avatar } from "./Avatar.tsx";
import { PasskeysGroup } from "./passkeys/PasskeysGroup.tsx";
import { EmailVerificationRow } from "./security/EmailVerificationRow.tsx";
import { PasswordGroup } from "./security/PasswordGroup.tsx";
import { SessionsGroup } from "./security/SessionsGroup.tsx";
import { TwoFactorGroup } from "./security/TwoFactorGroup.tsx";
import "./Account.css";
import "./security/Security.css";

function validate(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Name can't be empty.";
  if (trimmed.length > DISPLAY_NAME_MAX) return `Name can be at most ${DISPLAY_NAME_MAX} characters.`;
  return null;
}

function SecuritySections(props: {
  pin: { account: number; userId: DeviceAccount["userId"] };
  twoFactorEnabled: boolean;
  emailPassword: boolean;
  twoFactor: boolean;
  onTwoFactorChanged(next: boolean): void;
}): ReactElement {
  const { pin, twoFactorEnabled, emailPassword, twoFactor, onTwoFactorChanged } = props;
  return (
    <>
      {emailPassword ? <PasswordGroup pin={pin} /> : null}
      {twoFactor ? (
        <TwoFactorGroup
          key={`2fa-${pin.userId}`}
          pin={pin}
          enabled={twoFactorEnabled}
          onChanged={onTwoFactorChanged}
        />
      ) : null}
      {emailPassword || twoFactor ? <SessionsGroup pin={pin} /> : null}
    </>
  );
}

function resolveTwoFactorEnabled(override: { userId: DeviceAccount["userId"]; enabled: boolean } | null, user: DeviceAccount): boolean {
  return override?.userId === user.userId ? override.enabled : user.twoFactorEnabled === true;
}

/** Settings, My account: the profile, passkeys, password, 2FA, and active sessions */
export function AccountTab(): ReactElement {
  const current = useAccountStore((s) => s.current);
  const meta = useAccountStore((s) => s.meta);
  const [twoFactorOverride, setTwoFactorOverride] = useState<{ userId: DeviceAccount["userId"]; enabled: boolean } | null>(null);
  const account = current?.index;
  const userId = current?.user.userId;
  const pin = useMemo(() => (account !== undefined && userId !== undefined ? { account, userId } : null), [account, userId]);

  useEffect(() => {
    accountActions.loadMeta().catch(() => undefined);
  }, []);

  if (current === null || pin === null) return <p className="my-account__hint">Sign in to manage your account.</p>;
  const { user } = current;
  const caps = meta?.capabilities;

  return (
    <>
      <ProfileForm key={user.userId} user={user} pin={pin} showEmailVerification={caps?.emailVerification === true} />
      {caps?.passkey === true ? <PasskeysGroup account={pin.account} userId={pin.userId} /> : null}
      <SecuritySections
        pin={pin}
        twoFactorEnabled={resolveTwoFactorEnabled(twoFactorOverride, user)}
        emailPassword={caps?.emailPassword === true}
        twoFactor={caps?.twoFactor === true}
        onTwoFactorChanged={(next) => {
          setTwoFactorOverride({ userId: user.userId, enabled: next });
          void accountActions.refreshAccounts();
        }}
      />
    </>
  );
}

function ProfileForm({ user, pin, showEmailVerification }: { user: DeviceAccount; pin: { account: number; userId: DeviceAccount["userId"] }; showEmailVerification: boolean }): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const value = draft ?? user.name;
  const invalid = validate(value);
  const dirty = value.trim() !== user.name;
  const showInvalid = draft !== null && invalid !== null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (invalid !== null || !dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      await accountActions.rename(value.trim());
      setDraft(null);
      // Save unmounts once clean; keep focus in the dialog.
      inputRef.current?.focus();
      toastStore.show({ message: "Saved" });
    } catch {
      setError("Could not save your name. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="my-account" onSubmit={(event) => void handleSubmit(event)} aria-label="My account">
      <SettingsGroup title="Profile">
        <div className="my-account__profile">
          <Avatar name={user.name} image={user.image} />
          <SettingRow label="Preferred name" htmlFor="my-account-name" description="How you appear to others">
            <input
              ref={inputRef}
              id="my-account-name"
              className="settings-input"
              type="text"
              value={value}
              maxLength={DISPLAY_NAME_MAX + 20}
              aria-invalid={showInvalid}
              aria-describedby="my-account-msg"
              onChange={(event) => setDraft(event.target.value)}
            />
            {dirty && (
              <button type="submit" className="settings-btn settings-btn--primary my-account__save" disabled={saving || invalid !== null}>
                {saving ? "Saving…" : "Save"}
              </button>
            )}
          </SettingRow>
        </div>
        <div id="my-account-msg" aria-live="polite">
          {showInvalid ? <p className="my-account__error">{invalid}</p> : null}
          {error !== null ? (
            <p className="my-account__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </SettingsGroup>
      <SettingsGroup title="Sign-in">
        <SettingRow
          label="Email"
          description={
            <span className="my-account__email">{user.email === "" ? "Not available offline" : user.email}</span>
          }
        />
        {showEmailVerification ? <EmailVerificationRow pin={pin} verified={user.emailVerified === true} /> : null}
      </SettingsGroup>
    </form>
  );
}
