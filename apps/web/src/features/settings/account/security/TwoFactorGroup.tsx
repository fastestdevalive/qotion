import QRCode from "qrcode";
import { useState, type ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { SettingsGroup } from "../../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export interface TwoFactorGroupProps {
  pin: Pin;
  enabled: boolean;
  onChanged(nextEnabled: boolean): void;
}

function QrSetupPanel(props: {
  qrDataUrl: string;
  totpUri: string | null;
  code: string;
  busy: boolean;
  onCodeChange(v: string): void;
  onVerify(): void;
}): ReactElement {
  return (
    <div className="security__form">
      <p className="security__hint">Scan this QR code locally in your authenticator app, then enter the 6-digit code:</p>
      <img className="security__qr" src={props.qrDataUrl} alt="TOTP QR code" />
      {props.totpUri !== null ? <span className="security__uri">{props.totpUri}</span> : null}
      <div className="security__inline">
        <input className="settings-input" aria-label="Verification code" type="text" inputMode="numeric" placeholder="123456" value={props.code} onChange={(e) => props.onCodeChange(e.target.value)} />
        <button type="button" className="settings-btn settings-btn--primary" disabled={props.busy || props.code.trim().length < 6} onClick={props.onVerify}>
          Verify &amp; enable
        </button>
      </div>
    </div>
  );
}

function BackupCodesPanel({ codes }: { codes: string[] }): ReactElement {
  return (
    <div className="security__form">
      <p className="security__hint">Save these single-use backup codes in a safe place:</p>
      <div className="security__codes">
        {codes.map((c) => <code key={c}>{c}</code>)}
      </div>
    </div>
  );
}

export function TwoFactorGroup({ pin, enabled, onChanged }: TwoFactorGroupProps): ReactElement {
  const [password, setPassword] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : fallback); } finally { setBusy(false); }
  }

  const startEnable = () => run(async () => {
    const res = await securityApi.enableTwoFactor(pin, password || undefined);
    setTotpUri(res.totpURI);
    setQrDataUrl(await QRCode.toDataURL(res.totpURI, { width: 192, margin: 1 }));
    setBackupCodes(res.backupCodes);
    setPassword("");
  }, "Could not start 2FA setup.");

  const verifySetup = () => run(async () => {
    await securityApi.verifyTwoFactorSetup(pin, code.trim());
    setCode(""); setQrDataUrl(null); setTotpUri(null); onChanged(true);
    toastStore.show({ message: "Two-factor authentication enabled" });
  }, "Invalid verification code.");

  const regenerateCodes = () => run(async () => {
    const res = await securityApi.regenerateBackupCodes(pin, password || undefined);
    setBackupCodes(res.backupCodes); setPassword("");
    toastStore.show({ message: "Backup codes regenerated" });
  }, "Could not regenerate backup codes.");

  const disable = () => run(async () => {
    await securityApi.disableTwoFactor(pin, password || undefined);
    setPassword(""); setBackupCodes(null); onChanged(false);
    toastStore.show({ message: "Two-factor authentication disabled" });
  }, "Could not disable 2FA.");

  return (
    <SettingsGroup title="Two-factor authentication (TOTP)">
      <div className="security__form">
        <div className="security__inline">
          <span className="security__badge">{enabled ? "Enabled" : "Disabled"}</span>
          <input className="settings-input" aria-label="2FA password" type="password" placeholder="Current password (if set)" value={password} onChange={(e) => setPassword(e.target.value)} />
          {!enabled ? (
            <button type="button" className="settings-btn settings-btn--primary" disabled={busy || qrDataUrl !== null} onClick={() => void startEnable()}>Enable 2FA</button>
          ) : (
            <>
              <button type="button" className="settings-btn" disabled={busy} onClick={() => void regenerateCodes()}>Regenerate backup codes</button>
              <button type="button" className="settings-btn" disabled={busy} onClick={() => void disable()}>Disable 2FA</button>
            </>
          )}
        </div>
        {qrDataUrl !== null ? <QrSetupPanel qrDataUrl={qrDataUrl} totpUri={totpUri} code={code} busy={busy} onCodeChange={setCode} onVerify={() => void verifySetup()} /> : null}
        {backupCodes !== null && backupCodes.length > 0 ? <BackupCodesPanel codes={backupCodes} /> : null}
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </div>
    </SettingsGroup>
  );
}
