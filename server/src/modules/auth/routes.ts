import { Router } from "express";
import { z } from "zod";
import { sendError } from "../../shared/http.js";
import {
  authenticate,
  clearSessionCookie,
  type CookieSettings,
  requireActivatedAccount,
  requireCsrf,
  requireRole,
  requireSameOrigin,
  setSessionCookie,
} from "./guards.js";
import { PASSWORD_MAX_LENGTH } from "./policy.js";
import type { ActiveSession, AuthService, SessionAuthFailureReason } from "./service.js";

const loginBody = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

const passwordBody = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH * 2),
});

const confirmRecoveryBody = z.object({
  setupId: z.string().uuid(),
});

const resetEmployeePasswordBody = z.object({
  ownerPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

const ownerRecoveryBody = z.object({
  username: z.string().trim().min(1).max(64),
  code: z.string().trim().min(1).max(128),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH * 2),
});

/** Public view of a session: never includes the cookie token. */
function sessionView(session: ActiveSession) {
  return {
    user: {
      username: session.user.username,
      role: session.user.role,
      mustChangePassword: session.user.mustChangePassword,
      needsRecoveryCodeSetup: session.user.needsRecoveryCodeSetup,
    },
    csrfToken: session.csrfToken,
    session: session.timing,
  };
}

function sendSessionFailure(
  res: Parameters<typeof sendError>[0],
  cookies: CookieSettings,
  reason: SessionAuthFailureReason,
) {
  clearSessionCookie(res, cookies);
  if (reason === "SESSION_EXPIRED") {
    sendError(res, 401, "SESSION_EXPIRED", "Your session has ended. Please sign in again.");
  } else if (reason === "SESSION_REPLACED") {
    sendError(res, 401, "SESSION_REPLACED", "Your account was signed in on another device.");
  } else {
    sendError(res, 401, "UNAUTHENTICATED", "Please sign in.");
  }
}

export function authRoutes(service: AuthService, cookies: CookieSettings): Router {
  const router = Router();

  router.post("/login", requireSameOrigin, async (req, res) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "VALIDATION_FAILED", "Enter your username and password.");
      return;
    }
    const replacingToken = (req.cookies as Record<string, string> | undefined)?.[cookies.name];
    const result = await service.login(
      { ...parsed.data, address: req.ip ?? "unknown", replacingToken },
      req.now,
    );
    if (!result.ok) {
      if (result.reason === "LOCKED") {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        sendError(res, 429, "LOGIN_LOCKED", "Too many failed sign-in attempts. Please wait and try again.");
      } else {
        sendError(res, 401, "INVALID_CREDENTIALS", "Incorrect username or password.");
      }
      return;
    }
    setSessionCookie(res, cookies, result.session);
    res.json(sessionView(result.session));
  });

  // Reading the session is never counted as active use.
  router.get("/session", authenticate(service, cookies, { forceBackground: true }), (req, res) => {
    res.json(sessionView(req.auth!));
  });

  // Heartbeat for active use on screen, and the Continue Working action.
  router.post("/activity", authenticate(service, cookies), requireCsrf, (req, res) => {
    res.json({ session: req.auth!.timing });
  });

  router.post("/logout", authenticate(service, cookies, { forceBackground: true }), requireCsrf, async (req, res) => {
    await service.logout(req.auth!.sessionId, req.now);
    clearSessionCookie(res, cookies);
    res.status(204).end();
  });

  // Allowed while a temporary password is still active.
  router.post("/password", authenticate(service, cookies), requireCsrf, async (req, res) => {
    const parsed = passwordBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "VALIDATION_FAILED", "Enter your current and new passwords.");
      return;
    }
    const auth = req.auth!;
    const result = await service.changePassword(
      { userId: auth.user.id, username: auth.user.username, ...parsed.data },
      req.now,
    );
    if (!result.ok) {
      if (result.reason === "INVALID_CURRENT_PASSWORD") {
        sendError(res, 400, "INVALID_CURRENT_PASSWORD", "Your current password is incorrect.");
      } else if (result.reason === "SAME_PASSWORD") {
        sendError(res, 400, "SAME_PASSWORD", "Choose a password different from your current one.");
      } else {
        sendError(res, 400, "WEAK_PASSWORD", result.message);
      }
      return;
    }
    setSessionCookie(res, cookies, result.session);
    res.json(sessionView(result.session));
  });

  router.post(
    "/recovery-code",
    authenticate(service, cookies),
    requireCsrf,
    requireRole("OWNER"),
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const auth = req.auth!;
      const result = await service.issueOwnerRecoveryCode(
        { userId: auth.user.id, sessionId: auth.sessionId },
        req.now,
      );
      if (!result.ok) {
        if (result.reason === "PASSWORD_CHANGE_REQUIRED") {
          sendError(res, 403, "PASSWORD_CHANGE_REQUIRED", "Set a new password before continuing.");
        } else if (result.reason === "ALREADY_ACTIVE") {
          sendError(
            res,
            409,
            "RECOVERY_CODE_ALREADY_ACTIVE",
            "A recovery code is already active for this account.",
          );
        } else if (result.reason === "FORBIDDEN") {
          sendError(res, 403, "FORBIDDEN", "Your account does not have permission for this action.");
        } else {
          sendSessionFailure(res, cookies, result.reason);
        }
        return;
      }
      res.json({ code: result.code, setupId: result.setupId });
    },
  );

  router.post(
    "/recovery-code/confirm",
    authenticate(service, cookies),
    requireCsrf,
    requireRole("OWNER"),
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const parsed = confirmRecoveryBody.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, "VALIDATION_FAILED", "Invalid recovery code setup confirmation.");
        return;
      }
      const auth = req.auth!;
      const result = await service.confirmOwnerRecoveryCode(
        { userId: auth.user.id, sessionId: auth.sessionId, setupId: parsed.data.setupId },
        req.now,
      );
      if (!result.ok) {
        if (result.reason === "PASSWORD_CHANGE_REQUIRED") {
          sendError(res, 403, "PASSWORD_CHANGE_REQUIRED", "Set a new password before continuing.");
        } else if (result.reason === "ALREADY_ACTIVE") {
          sendError(
            res,
            409,
            "RECOVERY_CODE_ALREADY_ACTIVE",
            "A recovery code is already active for this account.",
          );
        } else if (result.reason === "STALE_SETUP") {
          sendError(
            res,
            409,
            "STALE_RECOVERY_SETUP",
            "That recovery code is no longer current. Generate a fresh code and confirm it.",
          );
        } else if (result.reason === "FORBIDDEN") {
          sendError(res, 403, "FORBIDDEN", "Your account does not have permission for this action.");
        } else {
          sendSessionFailure(res, cookies, result.reason);
        }
        return;
      }
      res.json(sessionView(result.session));
    },
  );

  router.post(
    "/employee-password-reset",
    authenticate(service, cookies),
    requireCsrf,
    requireActivatedAccount,
    requireRole("OWNER"),
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const parsed = resetEmployeePasswordBody.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, "VALIDATION_FAILED", "Enter your Owner password.");
        return;
      }
      const auth = req.auth!;
      const result = await service.resetEmployeePassword(
        {
          ownerUserId: auth.user.id,
          sessionId: auth.sessionId,
          ownerPassword: parsed.data.ownerPassword,
          address: req.ip ?? "unknown",
        },
        req.now,
      );
      if (!result.ok) {
        if (result.reason === "LOCKED") {
          res.setHeader("Retry-After", String(result.retryAfterSeconds));
          sendError(
            res,
            429,
            "REAUTH_LOCKED",
            "Too many incorrect Owner password attempts. Please wait and try again.",
          );
        } else if (result.reason === "INVALID_OWNER_PASSWORD") {
          sendError(res, 400, "INVALID_CURRENT_PASSWORD", "Your Owner password is incorrect.");
        } else if (result.reason === "EMPLOYEE_UNAVAILABLE") {
          sendError(
            res,
            409,
            "EMPLOYEE_UNAVAILABLE",
            "No single active Employee account is available to reset.",
          );
        } else if (result.reason === "PASSWORD_CHANGE_REQUIRED") {
          sendError(res, 403, "PASSWORD_CHANGE_REQUIRED", "Set a new password before continuing.");
        } else if (result.reason === "RECOVERY_CODE_SETUP_REQUIRED") {
          sendError(
            res,
            403,
            "RECOVERY_CODE_SETUP_REQUIRED",
            "Save and confirm your recovery code before continuing.",
          );
        } else if (result.reason === "FORBIDDEN") {
          sendError(res, 403, "FORBIDDEN", "Your account does not have permission for this action.");
        } else {
          sendSessionFailure(res, cookies, result.reason);
        }
        return;
      }
      res.json({
        employeeUsername: result.employeeUsername,
        temporaryPassword: result.temporaryPassword,
      });
    },
  );

  router.post("/owner-recovery", requireSameOrigin, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = ownerRecoveryBody.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "VALIDATION_FAILED", "Enter your username, recovery code, and new password.");
      return;
    }
    const result = await service.recoverOwnerWithCode(
      { ...parsed.data, address: req.ip ?? "unknown" },
      req.now,
    );
    if (!result.ok) {
      if (result.reason === "LOCKED") {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        sendError(
          res,
          429,
          "RECOVERY_LOCKED",
          "Too many failed recovery attempts. Please wait and try again.",
        );
      } else if (result.reason === "WEAK_PASSWORD") {
        sendError(res, 400, "WEAK_PASSWORD", result.message);
      } else {
        sendError(
          res,
          401,
          "INVALID_RECOVERY",
          "Recovery failed. Check your username and recovery code, or contact Dima for assisted recovery.",
        );
      }
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
