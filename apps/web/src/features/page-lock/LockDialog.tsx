import { useId, useState, type FormEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import { DialogSheet, useSheetDialog } from "../../common/ui/index.ts";
import { lockMessage } from "./messages.ts";
import "./PageLock.css";

export interface LockDialogProps {
  title: string;
  confirmLabel: string;
  busyLabel: string;
  danger?: boolean;
  /** Why the form cannot be sent; shown once it was tried */
  invalid: string | null;
  /** Shown instead of the form: there is nothing to fill in */
  blocked?: string | null;
  /** Still finding out whether the form can be sent at all */
  waiting?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  onSubmit: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}

export function LockDialog(props: LockDialogProps): ReactElement {
  const { title, invalid, blocked = null, waiting = false, onClose } = props;
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismiss = (): true | void => (busy ? true : onClose());
  const { mobile, dialogRef } = useSheetDialog(dismiss, props.initialFocus);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy || waiting || blocked !== null) return;
    if (invalid !== null) return setError(invalid);
    setBusy(true);
    setError(null);
    props.onSubmit().then(onClose, (err: unknown) => {
      setBusy(false);
      setError(lockMessage(err));
    });
  };

  const message = blocked ?? error;
  const form = (
    <form className="lock-dialog__form" onSubmit={submit}>
      <h2 className="lock-dialog__title" id={titleId}>
        {title}
      </h2>
      {blocked === null && props.children}
      {message !== null && (
        <p className="lock-dialog__error" role="alert">
          {message}
        </p>
      )}
      <div className="lock-dialog__actions dialog-sheet__actions">
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          {blocked === null ? "Cancel" : "Close"}
        </button>
        {blocked === null && (
          <button type="submit" className={props.danger === true ? "confirm-dialog__danger" : "lock-dialog__confirm"} disabled={busy || waiting}>
            {busy ? props.busyLabel : props.confirmLabel}
          </button>
        )}
      </div>
    </form>
  );
  if (mobile) {
    return (
      <DialogSheet dialogRef={dialogRef} labelledBy={titleId} onDismiss={dismiss}>
        {form}
      </DialogSheet>
    );
  }
  return (
    <div className="confirm-dialog__backdrop" onMouseDown={(event) => event.target === event.currentTarget && dismiss()}>
      <div ref={dialogRef} className="lock-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {form}
      </div>
    </div>
  );
}
