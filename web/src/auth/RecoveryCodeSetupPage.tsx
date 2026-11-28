import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import { LogoutErrorBanner, type RecoveryCodePayload, useAuth, useSignedInUser } from "./AuthContext";

/**
 * Displays the Owner's one-time recovery code in page memory only and keeps
 * module access locked until the Owner confirms they saved it privately.
 */
export function RecoveryCodeSetupPage() {
  const { issueRecoveryCode, confirmRecoveryCode, refreshSession, logout, loggingOut } = useAuth();
  const user = useSignedInUser();
  const [setup, setSetup] = useState<RecoveryCodePayload | null>(null);
  const [issuing, setIssuing] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [staleSetup, setStaleSetup] = useState(false);
  const [canCheckStatus, setCanCheckStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeIssueRef = useRef<Promise<RecoveryCodePayload> | null>(null);
  const hasIssuedInitialRef = useRef(false);

  const loadCode = useCallback(async () => {
    setIssuing(true);
    setError(null);
    setStaleSetup(false);
    setCanCheckStatus(false);

    let promise = activeIssueRef.current;
    if (!promise) {
      promise = issueRecoveryCode();
      activeIssueRef.current = promise;
    }

    try {
      const next = await promise;
      if (!mountedRef.current) return;
      setSetup(next);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.code === "RECOVERY_CODE_ALREADY_ACTIVE") {
        await refreshSession().catch(() => undefined);
        return;
      }
      setError(err instanceof ApiError ? err.message : "Could not generate a recovery code. Please try again.");
    } finally {
      if (activeIssueRef.current === promise) {
        activeIssueRef.current = null;
      }
      if (mountedRef.current) {
        setIssuing(false);
      }
    }
  }, [issueRecoveryCode, refreshSession]);

  useEffect(() => {
    mountedRef.current = true;
    if (!hasIssuedInitialRef.current || activeIssueRef.current !== null) {
      hasIssuedInitialRef.current = true;
      void loadCode();
    }
    return () => {
      mountedRef.current = false;
    };
  }, [loadCode]);

  async function handleConfirm() {
    if (!setup) return;
    setConfirming(true);
    setError(null);
    try {
      await confirmRecoveryCode(setup.setupId);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.code === "RECOVERY_CODE_ALREADY_ACTIVE") {
        await refreshSession().catch(() => undefined);
        return;
      }
      if (err instanceof ApiError && err.code === "STALE_RECOVERY_SETUP") {
        setSetup(null);
        setStaleSetup(true);
        setError(err.message);
        return;
      }
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        setCanCheckStatus(true);
        setError(`${err.message} If you already tapped confirm, check status or try confirming again.`);
        return;
      }
      setError(err instanceof ApiError ? err.message : "Could not confirm your recovery code. Please try again.");
    } finally {
      if (mountedRef.current) {
        setConfirming(false);
      }
    }
  }

  async function handleCheckStatus() {
    setCheckingStatus(true);
    setError(null);
    try {
      await refreshSession();
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof ApiError ? err.message : "Could not check account status. Please try again.");
      }
    } finally {
      if (mountedRef.current) {
        setCheckingStatus(false);
      }
    }
  }

  const busy = issuing || confirming || checkingStatus || loggingOut;

  return (
    <main className="auth-page">
      <div className="auth-card auth-card--wide">
        <div className="brand brand--dark">
          <span className="brand__name">Hydrop Deepo</span>
          <span className="brand__tag">Water refilling station</span>
        </div>
        <h1>Save your recovery code</h1>
        <p className="muted">
          Signed in as <strong>{user.username}</strong>. Save this one-time code privately away from the shared
          tablet—for example, written in a notebook you keep or in your personal phone. It is shown only once and lets
          you reset your Owner password if you forget it.
        </p>
        <LogoutErrorBanner />
        {error && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        {issuing && !setup ? (
          <div className="recovery-code-box" role="status">
            <span className="muted">Generating your recovery code…</span>
          </div>
        ) : setup ? (
          <div className="recovery-code-box">
            <span className="recovery-code-box__label">Owner recovery code (shown once)</span>
            <code className="recovery-code-box__value" data-testid="owner-recovery-code">
              {setup.code}
            </code>
          </div>
        ) : null}

        {setup && (
          <button
            className="button button--primary button--block"
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {confirming ? "Confirming…" : "I saved my recovery code"}
          </button>
        )}

        {(!setup || staleSetup) && !issuing && (
          <button
            className="button button--primary button--block"
            type="button"
            disabled={busy}
            onClick={() => void loadCode()}
          >
            Generate a fresh recovery code
          </button>
        )}

        {canCheckStatus && (
          <button
            className="button button--ghost button--block"
            type="button"
            disabled={busy}
            onClick={() => void handleCheckStatus()}
          >
            {checkingStatus ? "Checking…" : "Check status"}
          </button>
        )}

        <button
          className="button button--ghost button--block"
          type="button"
          disabled={busy}
          onClick={() => void logout()}
        >
          {loggingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </main>
  );
}
