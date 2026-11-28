import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";

interface ResetEmployeePasswordResponse {
  employeeUsername: string;
  temporaryPassword: string;
}

const DIALOG_FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Owner-only panel on Choose Module for resetting the station Employee's password.
 * Holds any issued temporary password strictly in component memory and clears it on close.
 */
export function ResetEmployeePassword() {
  const [open, setOpen] = useState(false);
  const [ownerPassword, setOwnerPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertainResponse, setUncertainResponse] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [result, setResult] = useState<ResetEmployeePasswordResponse | null>(null);

  const openerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const doneButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  const resetLocalState = useCallback(() => {
    setOwnerPassword("");
    setBusy(false);
    setError(null);
    setUncertainResponse(false);
    setConfirmReplace(false);
    setResult(null);
  }, []);

  const closeModal = useCallback(() => {
    if (busy) return;
    setOpen(false);
    resetLocalState();
  }, [busy, resetLocalState]);

  const openModal = useCallback(() => {
    resetLocalState();
    setOpen(true);
  }, [resetLocalState]);

  useEffect(() => {
    const syncDialogFocus = () => {
      if (document.querySelector('[role="alertdialog"]')) return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (busy) {
        dialog.focus();
        return;
      }
      if (result) {
        (doneButtonRef.current ?? dialog).focus();
        return;
      }
      if (!dialog.contains(document.activeElement) || document.activeElement === dialog) {
        (passwordInputRef.current ?? dialog).focus();
      }
    };

    if (open) {
      wasOpenRef.current = true;
      syncDialogFocus();
      const rafId = window.requestAnimationFrame(syncDialogFocus);
      return () => window.cancelAnimationFrame(rafId);
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (!document.querySelector('[role="alertdialog"]')) {
        openerRef.current?.focus();
      }
    }
    return undefined;
  }, [open, result, busy]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="alertdialog"]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
      ).filter((el) => el.getClientRects().length > 0);
      if (focusables.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement as HTMLElement | null;

      if (!active || !dialogRef.current.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && (active === first || active === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, closeModal]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!ownerPassword || busy) return;
    if (uncertainResponse && !confirmReplace) return;

    setBusy(true);
    setError(null);
    try {
      const data = await api<ResetEmployeePasswordResponse>("/api/auth/employee-password-reset", {
        method: "POST",
        body: { ownerPassword },
      });
      setOwnerPassword("");
      setUncertainResponse(false);
      setConfirmReplace(false);
      setResult(data);
    } catch (err) {
      setOwnerPassword("");
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        setUncertainResponse(true);
        setConfirmReplace(false);
        setError(
          `${err.message} The reset may already have been saved, so it was not retried automatically. Only confirm a fresh reset if you never received the temporary password.`,
        );
      } else {
        setError(
          err instanceof ApiError
            ? err.message
            : "Could not reset the Employee password. Please try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="home-owner-action" aria-label="Employee password recovery">
        <div className="home-owner-action__text">
          <h2 className="home-owner-action__title">Employee account recovery</h2>
          <p className="home-owner-action__desc">
            If the station Employee forgets their password, verify yours to generate a one-time temporary password.
          </p>
        </div>
        <button ref={openerRef} type="button" className="button button--ghost" onClick={openModal}>
          Reset Employee password
        </button>
      </section>

      {open && (
        <div
          className="modal-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeModal();
          }}
        >
          <div
            ref={dialogRef}
            tabIndex={-1}
            className="auth-card auth-card--wide owner-reset-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-employee-title"
          >
            <div className="owner-reset-modal__header">
              <h2 id="reset-employee-title">Reset Employee password</h2>
              <button
                type="button"
                className="button button--ghost button--sm"
                disabled={busy}
                onClick={closeModal}
              >
                Close
              </button>
            </div>

            {result ? (
              <div className="owner-reset-modal__result">
                <p className="muted">
                  The password for <strong>{result.employeeUsername}</strong> has been reset and their active
                  sessions were signed out. Share this temporary password privately—it disappears as soon as you
                  close this window, and the Employee must replace it at next sign-in.
                </p>
                <div className="recovery-code-box">
                  <span className="recovery-code-box__label">Temporary password (shown once)</span>
                  <code className="recovery-code-box__value" data-testid="employee-temp-password">
                    {result.temporaryPassword}
                  </code>
                </div>
                <button
                  ref={doneButtonRef}
                  type="button"
                  className="button button--primary button--block"
                  onClick={closeModal}
                >
                  Done
                </button>
              </div>
            ) : (
              <form className="owner-reset-modal__form" onSubmit={(e) => void handleSubmit(e)} noValidate>
                <p className="muted">
                  Re-enter your Owner password to end the Employee’s active sessions and issue a single-use
                  temporary password.
                </p>
                {error && (
                  <p className="alert alert--error" role="alert">
                    {error}
                  </p>
                )}
                <label className="field">
                  <span>Owner password</span>
                  <input
                    ref={passwordInputRef}
                    type="password"
                    autoComplete="current-password"
                    value={ownerPassword}
                    disabled={busy}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                  />
                </label>

                {uncertainResponse && (
                  <label className="owner-reset-confirm-check">
                    <input
                      type="checkbox"
                      checked={confirmReplace}
                      disabled={busy}
                      onChange={(e) => setConfirmReplace(e.target.checked)}
                    />
                    <span>
                      I did not receive a temporary password and want to replace it with a fresh one.
                    </span>
                  </label>
                )}

                <div className="owner-reset-modal__actions">
                  <button
                    type="submit"
                    className="button button--primary"
                    disabled={busy || !ownerPassword || (uncertainResponse && !confirmReplace)}
                  >
                    {busy
                      ? "Resetting…"
                      : uncertainResponse
                        ? "Confirm fresh reset"
                        : "Reset Employee password"}
                  </button>
                  <button type="button" className="button button--ghost" disabled={busy} onClick={closeModal}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
