import type { Passkey, UserId } from "@tn/core/contracts";
import { useEffect, useState, type ReactElement } from "react";
import { ConfirmDialog, toastStore } from "../../../../common/ui/index.ts";
import { SettingRow, SettingsBanner, SettingsGroup, SettingsList } from "../../SettingRow.tsx";
import { AddPasskeyDialog } from "./AddPasskeyDialog.tsx";
import { PasskeyRow } from "./PasskeyRow.tsx";
import { SignInAgain } from "./SignInAgain.tsx";
import { mustConfirm, passkeysStore } from "./store.ts";
import { usePasskeysStore } from "./useStore.ts";
import "./Passkeys.css";

export function PasskeysGroup({ account, userId }: { account: number; userId: UserId }): ReactElement {
  const items = usePasskeysStore((s) => s.items);
  const busy = usePasskeysStore((s) => s.busy);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [adding, setAdding] = useState(false);
  const { actions } = passkeysStore;

  useEffect(() => {
    void actions.load({ account, userId });
  }, [actions, account, userId]);

  async function add(): Promise<void> {
    if (mustConfirm(items)) {
      actions.clearAdd();
      setAdding(true);
      return;
    }
    if (await actions.add()) toastStore.show({ message: "Passkey added" });
  }

  return (
    <div className="passkeys">
      <SettingsGroup title="Passkeys">
        <SettingRow
          label="Sign in with a passkey"
          description="Use your fingerprint, face or device PIN. Add one on a second device, so losing the first doesn't lock you out."
        >
          <button type="button" className="settings-btn" disabled={items === null || busy !== null} onClick={() => void add()}>
            {busy === "add" ? "Waiting for your passkey…" : "Add passkey"}
          </button>
        </SettingRow>
        <PasskeysProblem quiet={adding} onRetry={() => void actions.load({ account, userId })} />
        {items !== null && items.length > 0 ? (
          <SettingsList>
            {items.map((passkey) => (
              <PasskeyRow
                key={passkey.id}
                passkey={passkey}
                disabled={busy !== null}
                onRename={(name) => actions.rename(passkey.id, name)}
                onRemove={() => setRemoving(passkey)}
              />
            ))}
          </SettingsList>
        ) : null}
      </SettingsGroup>
      {adding ? <AddPasskeyDialog onClose={() => setAdding(false)} /> : null}
      {removing !== null ? (
        <ConfirmDialog
          title="Remove passkey?"
          description={`${removalText(removing)}${mustConfirm(items) ? " Your browser will ask for a passkey first, to make sure it's you." : ""}`}
          confirmLabel="Remove"
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            void actions.remove(removing.id);
          }}
        />
      ) : null}
    </div>
  );
}

interface PasskeysProblemProps {
  /** An open dialog shows the error itself */
  quiet: boolean;
  onRetry: () => void;
}

function PasskeysProblem({ quiet, onRetry }: PasskeysProblemProps): ReactElement | null {
  const loaded = usePasskeysStore((s) => s.items !== null);
  const error = usePasskeysStore((s) => s.error);
  const signInAgain = usePasskeysStore((s) => s.signInAgain);
  if (signInAgain) return <SignInAgain />;
  if (error === null || quiet) return null;
  if (!loaded) return <SettingsBanner onRetry={onRetry}>{error}</SettingsBanner>;
  return (
    <p className="passkeys__error" role="alert">
      {error}
    </p>
  );
}

function removalText({ name, host, usable }: Passkey): string {
  if (usable) return `"${name}" will no longer sign you in. Devices that are signed in now stay signed in.`;
  return `"${name}" works only at ${host}, so nothing changes here. If this server moves back there, the passkey will no longer sign you in.`;
}
