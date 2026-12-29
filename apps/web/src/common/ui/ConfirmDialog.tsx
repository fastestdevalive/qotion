import { useId, useLayoutEffect, useRef } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { useIsMobile } from "../layout/useIsMobile.ts";
import { Sheet } from "./Sheet.tsx";
import { useFocusTrap } from "./useFocusTrap.ts";
import "./ConfirmDialog.css";

export interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export interface DialogSheetProps {
  dialogRef: RefObject<HTMLDivElement | null>;
  labelledBy: string;
  /** Scrim tap and Back. */
  onDismiss: () => void;
  children: ReactNode;
}

/** A dialog's mobile form: its content in a bottom sheet. The caller keeps its own focus trap on `dialogRef`. */
export function DialogSheet({ dialogRef, labelledBy, onDismiss, children }: DialogSheetProps): ReactElement {
  // The sheet is the one modal: name it after the dialog's title instead of its generic "Menu" label.
  useLayoutEffect(() => {
    const modal = dialogRef.current?.closest(".sheet-root");
    modal?.setAttribute("aria-labelledby", labelledBy);
    return () => modal?.removeAttribute("aria-labelledby");
  }, [dialogRef, labelledBy]);
  return (
    <Sheet open variant="bottom" onClose={onDismiss}>
      <div ref={dialogRef} className="dialog-sheet" role="group" aria-labelledby={labelledBy} tabIndex={-1}>
        {children}
      </div>
    </Sheet>
  );
}

/** Accessible modal confirmation dialog for destructive actions. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps): ReactElement {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, { onEscape: onCancel, initialFocus: cancelRef });
  const mobile = useIsMobile();

  const content = (
    <>
      <h2 className="confirm-dialog__title" id={titleId}>
        {title}
      </h2>
      <p className="confirm-dialog__text">{description}</p>
      <div className="confirm-dialog__actions dialog-sheet__actions">
        <button ref={cancelRef} type="button" className="btn-ghost" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" className={danger ? "confirm-dialog__danger" : "btn-primary"} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </>
  );
  if (mobile) {
    return (
      <DialogSheet dialogRef={dialogRef} labelledBy={titleId} onDismiss={onCancel}>
        {content}
      </DialogSheet>
    );
  }

  return (
    <div
      className="confirm-dialog__backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div ref={dialogRef} className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {content}
      </div>
    </div>
  );
}
