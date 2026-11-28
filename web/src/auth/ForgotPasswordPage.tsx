import { type FormEvent, useState } from "react";
import { api, ApiError } from "../api";
import { LoginBrandPanel } from "./LoginPage";

/** Must match the server's PASSWORD_MIN_LENGTH; the server enforces it. */
const MIN_LENGTH = 10;

export function ForgotPasswordPage({ onBackToLogin }: { onBackToLogin: () => void }) {
  const [username, setUsername] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [succeeded, setSucceeded] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (newPassword.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api<{ ok: true }>("/api/auth/owner-recovery", {
        method: "POST",
        body: { username: username.trim(), code: code.trim(), newPassword },
      });
      setCode("");
      setNewPassword("");
      setConfirmPassword("");
      setSucceeded(true);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        setError(
          `${err.message} If your reset already went through, try signing in with your new password first before trying recovery again.`,
        );
      } else {
        setError(
          err instanceof ApiError
            ? err.message
            : "Recovery failed. Please check your details and try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <LoginBrandPanel />

      <section className="login-form-panel">
        <div className="login-form">
          <div className="login-header">
            <h1>Reset Owner password</h1>
            <p className="login-subtitle">Use your privately saved recovery code to set a new Owner password.</p>
          </div>

          <div className="alert alert--info forgot-guidance" role="note">
            <p>
              <strong>Employee?</strong> Ask the Owner to reset your password from Choose Module.
            </p>
            <p>
              <strong>Owner without your recovery code?</strong> Contact Dima using the phone or contact details agreed
              at handover for assisted recovery.
            </p>
          </div>

          {succeeded ? (
            <div className="forgot-success" role="status">
              <p className="alert alert--info">
                Your Owner password has been reset and previous Owner sessions were signed out. Sign in with your new
                password and save a replacement recovery code before opening any module.
              </p>
              <button
                type="button"
                className="button button--primary button--block login-submit"
                onClick={onBackToLogin}
              >
                Back to sign in
              </button>
            </div>
          ) : (
            <form className="forgot-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
              {error && (
                <p className="alert alert--error" role="alert">
                  {error}
                </p>
              )}

              <label className="field login-field" htmlFor="recovery-username">
                <span>Owner username</span>
                <input
                  id="recovery-username"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="Enter the Owner username"
                  value={username}
                  disabled={busy}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </label>

              <label className="field login-field" htmlFor="recovery-code">
                <span>Recovery code</span>
                <input
                  id="recovery-code"
                  name="recoveryCode"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                  value={code}
                  disabled={busy}
                  onChange={(e) => setCode(e.target.value)}
                  required
                />
              </label>

              <label className="field login-field" htmlFor="recovery-new-password">
                <span>New password</span>
                <input
                  id="recovery-new-password"
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Enter a new password"
                  value={newPassword}
                  disabled={busy}
                  onChange={(e) => setNewPassword(e.target.value)}
                  aria-describedby="recovery-password-rule"
                  required
                />
                <small id="recovery-password-rule">At least {MIN_LENGTH} characters, not your username.</small>
              </label>

              <label className="field login-field" htmlFor="recovery-confirm-password">
                <span>Confirm new password</span>
                <input
                  id="recovery-confirm-password"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Re-enter your new password"
                  value={confirmPassword}
                  disabled={busy}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                />
              </label>

              <button
                className="button button--primary button--block login-submit"
                type="submit"
                disabled={busy || !username.trim() || !code.trim() || !newPassword || !confirmPassword}
                data-busy={busy ? "true" : undefined}
              >
                {busy ? "Resetting password…" : "Reset Owner password"}
              </button>

              <button
                type="button"
                className="button button--ghost button--block login-forgot-back"
                disabled={busy}
                onClick={onBackToLogin}
              >
                Back to sign in
              </button>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}
