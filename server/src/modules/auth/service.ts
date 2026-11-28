import { createHash, randomBytes } from "node:crypto";
import type { Database, Queryable } from "../../db/database.js";
import { hashPassword, passwordProblem, verifyAgainstDummy, verifyPassword } from "./password.js";
import { generateRecoveryCode, generateTemporaryPassword, normalizeRecoveryCode } from "./recoveryCode.js";
import {
  ABSOLUTE_SESSION_MS,
  ACCOUNT_FAILURE_LIMIT,
  ADDRESS_FAILURE_LIMIT,
  FAILURE_WINDOW_MS,
  IDLE_TIMEOUT_MS,
  LOCK_DURATION_MS,
  type Role,
} from "./policy.js";
import { authRepository as repo, type SessionRecord, type UserRecord } from "./repository.js";

/** Identity attached to an authenticated request. Role always comes from the database. */
export interface AuthenticatedUser {
  id: string;
  username: string;
  role: Role;
  mustChangePassword: boolean;
  needsRecoveryCodeSetup: boolean;
}

export interface SessionTiming {
  serverNow: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
}

export interface ActiveSession {
  sessionId: string;
  csrfToken: string;
  user: AuthenticatedUser;
  timing: SessionTiming;
}

export interface IssuedSession extends ActiveSession {
  /** Opaque value for the session cookie. Only its SHA-256 hash is stored. */
  token: string;
}

export type LoginResult =
  | { ok: true; session: IssuedSession }
  | { ok: false; reason: "INVALID_CREDENTIALS" }
  | { ok: false; reason: "LOCKED"; retryAfterSeconds: number };

export type AuthenticateResult =
  | { ok: true; session: ActiveSession }
  | { ok: false; reason: "UNAUTHENTICATED" | "SESSION_EXPIRED" | "SESSION_REPLACED" };

export type ChangePasswordResult =
  | { ok: true; session: IssuedSession }
  | { ok: false; reason: "INVALID_CURRENT_PASSWORD" }
  | { ok: false; reason: "SAME_PASSWORD" }
  | { ok: false; reason: "WEAK_PASSWORD"; message: string };

export type SessionAuthFailureReason = "UNAUTHENTICATED" | "SESSION_EXPIRED" | "SESSION_REPLACED";

export type IssueRecoveryCodeResult =
  | { ok: true; code: string; setupId: string }
  | {
      ok: false;
      reason:
        | SessionAuthFailureReason
        | "FORBIDDEN"
        | "PASSWORD_CHANGE_REQUIRED"
        | "ALREADY_ACTIVE";
    };

export type ConfirmRecoveryCodeResult =
  | { ok: true; session: ActiveSession }
  | {
      ok: false;
      reason:
        | SessionAuthFailureReason
        | "FORBIDDEN"
        | "PASSWORD_CHANGE_REQUIRED"
        | "ALREADY_ACTIVE"
        | "STALE_SETUP";
    };

export type ResetEmployeePasswordResult =
  | { ok: true; employeeUsername: string; temporaryPassword: string }
  | {
      ok: false;
      reason:
        | SessionAuthFailureReason
        | "FORBIDDEN"
        | "PASSWORD_CHANGE_REQUIRED"
        | "RECOVERY_CODE_SETUP_REQUIRED"
        | "INVALID_OWNER_PASSWORD"
        | "EMPLOYEE_UNAVAILABLE";
    }
  | { ok: false; reason: "LOCKED"; retryAfterSeconds: number };

export type OwnerRecoveryResult =
  | { ok: true }
  | { ok: false; reason: "INVALID_RECOVERY" }
  | { ok: false; reason: "WEAK_PASSWORD"; message: string }
  | { ok: false; reason: "LOCKED"; retryAfterSeconds: number };

export type AssistedRecoveryResult =
  | { ok: true; userId: string; username: string; temporaryPassword: string }
  | { ok: false; reason: "NOT_FOUND" | "INELIGIBLE" };

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

function toUser(user: UserRecord): AuthenticatedUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    mustChangePassword: user.mustChangePassword,
    needsRecoveryCodeSetup: user.role === "OWNER" && !user.hasActiveRecoveryCode,
  };
}

function timing(session: Pick<SessionRecord, "lastActivityAt" | "absoluteExpiresAt">, now: Date): SessionTiming {
  const idle = new Date(session.lastActivityAt).getTime() + IDLE_TIMEOUT_MS;
  const absolute = new Date(session.absoluteExpiresAt).getTime();
  return {
    serverNow: now.toISOString(),
    idleExpiresAt: new Date(Math.min(idle, absolute)).toISOString(),
    absoluteExpiresAt: new Date(absolute).toISOString(),
  };
}

const accountKey = (username: string) => `account:${username.trim().toLowerCase()}`;
const addressKey = (address: string) => `address:${address}`;
const ownerReauthAccountKey = (userId: string) => `reauth:owner:${userId}`;
const ownerReauthAddressKey = (address: string) => `reauth:address:${address}`;
const recoveryAccountKey = (username: string) => `owner-recovery:account:${username.trim().toLowerCase()}`;
const recoveryAddressKey = (address: string) => `owner-recovery:address:${address}`;

/**
 * Sign-in, session and password use cases. HTTP details stay in routes.ts;
 * SQL stays in repository.ts. Every method receives the single clock reading
 * taken for the current request.
 */
export class AuthService {
  constructor(private readonly db: Database) {}

  async login(
    input: { username: string; password: string; address: string; replacingToken?: string },
    now: Date,
  ): Promise<LoginResult> {
    const keys = [accountKey(input.username), addressKey(input.address)];
    const throttles = await repo.findThrottles(this.db, keys);
    const lockedUntil = throttles
      .map((t) => (t.lockedUntil ? new Date(t.lockedUntil).getTime() : 0))
      .reduce((a, b) => Math.max(a, b), 0);
    if (lockedUntil > now.getTime()) {
      return { ok: false, reason: "LOCKED", retryAfterSeconds: Math.ceil((lockedUntil - now.getTime()) / 1000) };
    }

    const user = await repo.findUserByUsername(this.db, input.username.trim());
    const valid =
      user && !user.disabledAt
        ? await verifyPassword(user.passwordHash, input.password)
        : (await verifyAgainstDummy(input.password), false);

    if (!user || !valid) {
      const windowStartCutoff = new Date(now.getTime() - FAILURE_WINDOW_MS);
      const lockUntil = new Date(now.getTime() + LOCK_DURATION_MS);
      await this.db.transaction(async (tx) => {
        await repo.recordFailure(tx, keys[0]!, { now, windowStartCutoff, limit: ACCOUNT_FAILURE_LIMIT, lockedUntil: lockUntil });
        await repo.recordFailure(tx, keys[1]!, { now, windowStartCutoff, limit: ADDRESS_FAILURE_LIMIT, lockedUntil: lockUntil });
      });
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }

    const session = await this.db.transaction(async (tx) => {
      const currentUser = await repo.lockUserById(tx, user.id);
      if (!currentUser || currentUser.disabledAt || currentUser.passwordHash !== user.passwordHash) {
        return null;
      }
      await repo.clearThrottle(tx, keys[0]!);
      if (input.replacingToken) {
        const previous = await repo.findSessionByTokenHash(tx, hashToken(input.replacingToken));
        if (previous && previous.session.userId !== currentUser.id) {
          await repo.revokeSession(tx, previous.session.id, now, "replaced_by_login");
        }
      }
      await repo.revokeUserSessions(tx, currentUser.id, now, "replaced_by_newer_login");
      return this.issueSession(tx, currentUser, now);
    });
    if (!session) {
      return { ok: false, reason: "INVALID_CREDENTIALS" };
    }
    return { ok: true, session };
  }

  /**
   * Validates the session cookie. `background` requests (automatic refreshes)
   * do not count as active use; all other requests reset the idle timer.
   */
  async authenticate(token: string | undefined, now: Date, background: boolean): Promise<AuthenticateResult> {
    if (!token) return { ok: false, reason: "UNAUTHENTICATED" };
    const found = await repo.findSessionByTokenHash(this.db, hashToken(token));
    if (!found) return { ok: false, reason: "UNAUTHENTICATED" };
    if (found.session.revokedAt) {
      if (found.session.revokeReason === "replaced_by_newer_login") {
        return { ok: false, reason: "SESSION_REPLACED" };
      }
      return { ok: false, reason: "UNAUTHENTICATED" };
    }
    const { session, user } = found;

    if (user.disabledAt) {
      await repo.revokeSession(this.db, session.id, now, "account_disabled");
      return { ok: false, reason: "UNAUTHENTICATED" };
    }
    const nowMs = now.getTime();
    if (nowMs >= new Date(session.absoluteExpiresAt).getTime()) {
      await repo.revokeSession(this.db, session.id, now, "absolute_timeout");
      return { ok: false, reason: "SESSION_EXPIRED" };
    }
    if (nowMs - new Date(session.lastActivityAt).getTime() >= IDLE_TIMEOUT_MS) {
      await repo.revokeSession(this.db, session.id, now, "idle_timeout");
      return { ok: false, reason: "SESSION_EXPIRED" };
    }

    let lastActivityAt = session.lastActivityAt;
    if (!background) {
      await repo.touchSession(this.db, session.id, now);
      if (nowMs > new Date(lastActivityAt).getTime()) lastActivityAt = now;
    }
    return {
      ok: true,
      session: {
        sessionId: session.id,
        csrfToken: session.csrfToken,
        user: toUser(user),
        timing: timing({ lastActivityAt, absoluteExpiresAt: session.absoluteExpiresAt }, now),
      },
    };
  }

  async logout(sessionId: string, now: Date): Promise<void> {
    await repo.revokeSession(this.db, sessionId, now, "logout");
  }

  /**
   * Replaces the signed-in account's password. Ends every session of that
   * account and issues a fresh one for the current device.
   */
  async changePassword(
    input: { userId: string; username: string; currentPassword: string; newPassword: string },
    now: Date,
  ): Promise<ChangePasswordResult> {
    const user = await repo.findUserByUsername(this.db, input.username);
    if (!user || user.id !== input.userId || !(await verifyPassword(user.passwordHash, input.currentPassword))) {
      return { ok: false, reason: "INVALID_CURRENT_PASSWORD" };
    }
    const problem = passwordProblem(input.newPassword, user.username);
    if (problem) return { ok: false, reason: "WEAK_PASSWORD", message: problem };
    if (input.newPassword === input.currentPassword) return { ok: false, reason: "SAME_PASSWORD" };

    const passwordHash = await hashPassword(input.newPassword);
    const session = await this.db.transaction(async (tx) => {
      const currentUser = await repo.lockUserById(tx, user.id);
      if (!currentUser || currentUser.disabledAt || currentUser.passwordHash !== user.passwordHash) {
        return null;
      }
      await repo.setPassword(tx, currentUser.id, passwordHash, false, now);
      await repo.revokeUserSessions(tx, currentUser.id, now, "password_changed");
      return this.issueSession(tx, { ...currentUser, mustChangePassword: false }, now);
    });
    if (!session) {
      return { ok: false, reason: "INVALID_CURRENT_PASSWORD" };
    }
    return { ok: true, session };
  }

  /** Creates an account with a temporary password (local provisioning only). */
  async provisionAccount(input: { username: string; role: Role; temporaryPassword: string }): Promise<AuthenticatedUser> {
    const passwordHash = await hashPassword(input.temporaryPassword);
    const user = await repo.insertUser(this.db, {
      username: input.username.trim(),
      role: input.role,
      passwordHash,
      mustChangePassword: true,
    });
    return toUser(user);
  }

  /**
   * Issues a pending single-use recovery code for an Owner whose account does
   * not yet have an active recovery code. Any prior unconfirmed code is replaced.
   */
  async issueOwnerRecoveryCode(
    input: { userId: string; sessionId: string },
    now: Date,
  ): Promise<IssueRecoveryCodeResult> {
    const code = generateRecoveryCode();
    const codeHash = await hashPassword(normalizeRecoveryCode(code));

    return this.db.transaction(async (tx) => {
      const checked = await this.verifyOwnerSetupAccess(tx, input.userId, input.sessionId, now);
      if (!checked.ok) return checked;
      if (checked.user.hasActiveRecoveryCode) {
        return { ok: false, reason: "ALREADY_ACTIVE" };
      }

      await repo.replacePendingRecoveryCodes(tx, checked.user.id, now, "superseded_before_confirm");
      const setupId = await repo.insertPendingRecoveryCode(tx, {
        userId: checked.user.id,
        codeHash,
        now,
      });
      return { ok: true, code, setupId };
    });
  }

  /**
   * Confirms the current pending recovery code for an Owner and activates
   * module access. Repeating confirmation for the same already-active setupId
   * is safe and returns the refreshed session without rotating the code.
   */
  async confirmOwnerRecoveryCode(
    input: { userId: string; sessionId: string; setupId: string },
    now: Date,
  ): Promise<ConfirmRecoveryCodeResult> {
    return this.db.transaction(async (tx) => {
      const checked = await this.verifyOwnerSetupAccess(tx, input.userId, input.sessionId, now);
      if (!checked.ok) return checked;

      const target = await repo.findRecoveryCodeById(tx, checked.user.id, input.setupId);
      if (!target) {
        return { ok: false, reason: "STALE_SETUP" };
      }
      if (target.status === "ACTIVE") {
        return {
          ok: true,
          session: this.toActiveSession(
            checked.session,
            { ...checked.user, hasActiveRecoveryCode: true },
            now,
          ),
        };
      }
      if (target.status !== "PENDING") {
        return { ok: false, reason: "STALE_SETUP" };
      }
      if (checked.user.hasActiveRecoveryCode) {
        return { ok: false, reason: "ALREADY_ACTIVE" };
      }

      const activated = await repo.activatePendingRecoveryCode(tx, checked.user.id, input.setupId, now);
      if (!activated) {
        return { ok: false, reason: "STALE_SETUP" };
      }
      return {
        ok: true,
        session: this.toActiveSession(
          checked.session,
          { ...checked.user, hasActiveRecoveryCode: true },
          now,
        ),
      };
    });
  }

  /**
   * Re-authenticates the activated Owner, resolves the single active station
   * Employee server-side, replaces the Employee password with a temporary one
   * (`must_change_password = true`), revokes all Employee sessions, and writes
   * an audit row in a single transaction. Preserves the Owner's session.
   */
  async resetEmployeePassword(
    input: { ownerUserId: string; sessionId: string; ownerPassword: string; address: string },
    now: Date,
  ): Promise<ResetEmployeePasswordResult> {
    const keys = [ownerReauthAccountKey(input.ownerUserId), ownerReauthAddressKey(input.address)];
    const throttles = await repo.findThrottles(this.db, keys);
    const lockedUntil = throttles
      .map((t) => (t.lockedUntil ? new Date(t.lockedUntil).getTime() : 0))
      .reduce((a, b) => Math.max(a, b), 0);
    if (lockedUntil > now.getTime()) {
      return { ok: false, reason: "LOCKED", retryAfterSeconds: Math.ceil((lockedUntil - now.getTime()) / 1000) };
    }

    const owner = await repo.findUserById(this.db, input.ownerUserId);
    if (!owner || owner.disabledAt) return { ok: false, reason: "UNAUTHENTICATED" };
    if (owner.role !== "OWNER") return { ok: false, reason: "FORBIDDEN" };
    if (owner.mustChangePassword) return { ok: false, reason: "PASSWORD_CHANGE_REQUIRED" };
    if (!owner.hasActiveRecoveryCode) return { ok: false, reason: "RECOVERY_CODE_SETUP_REQUIRED" };

    const valid = await verifyPassword(owner.passwordHash, input.ownerPassword);
    if (!valid) {
      const windowStartCutoff = new Date(now.getTime() - FAILURE_WINDOW_MS);
      const lockUntil = new Date(now.getTime() + LOCK_DURATION_MS);
      await this.db.transaction(async (tx) => {
        await repo.recordFailure(tx, keys[0]!, {
          now,
          windowStartCutoff,
          limit: ACCOUNT_FAILURE_LIMIT,
          lockedUntil: lockUntil,
        });
        await repo.recordFailure(tx, keys[1]!, {
          now,
          windowStartCutoff,
          limit: ADDRESS_FAILURE_LIMIT,
          lockedUntil: lockUntil,
        });
      });
      return { ok: false, reason: "INVALID_OWNER_PASSWORD" };
    }

    let temporaryPassword = generateTemporaryPassword();
    let temporaryPasswordHash = await hashPassword(temporaryPassword);

    return this.db.transaction(async (tx) => {
      const lockedUsers = await repo.lockOwnerAndActiveEmployees(tx, input.ownerUserId);
      const currentOwner = lockedUsers.find((u) => u.id === input.ownerUserId);
      const session = await repo.findSessionById(tx, input.sessionId);
      const sessionCheck = this.verifyActiveSessionAndUser(currentOwner, session, now);
      if (!sessionCheck.ok) return sessionCheck;

      if (sessionCheck.user.role !== "OWNER") return { ok: false, reason: "FORBIDDEN" };
      if (sessionCheck.user.mustChangePassword) return { ok: false, reason: "PASSWORD_CHANGE_REQUIRED" };
      if (!sessionCheck.user.hasActiveRecoveryCode) return { ok: false, reason: "RECOVERY_CODE_SETUP_REQUIRED" };
      if (sessionCheck.user.passwordHash !== owner.passwordHash) {
        return { ok: false, reason: "INVALID_OWNER_PASSWORD" };
      }

      const eligibleEmployees = lockedUsers.filter(
        (u) => u.role === "EMPLOYEE" && !u.disabledAt && u.id !== sessionCheck.user.id,
      );
      if (eligibleEmployees.length !== 1) {
        return { ok: false, reason: "EMPLOYEE_UNAVAILABLE" };
      }
      const employee = eligibleEmployees[0]!;
      while (passwordProblem(temporaryPassword, employee.username) !== null) {
        temporaryPassword = generateTemporaryPassword();
        temporaryPasswordHash = await hashPassword(temporaryPassword);
      }

      await repo.clearThrottle(tx, keys[0]!);
      await repo.setPassword(tx, employee.id, temporaryPasswordHash, true, now);
      await repo.revokeUserSessions(tx, employee.id, now, "password_reset_by_owner");
      await repo.insertPasswordResetAudit(tx, {
        targetUserId: employee.id,
        method: "OWNER_RESET_EMPLOYEE",
        actorUserId: sessionCheck.user.id,
        actorIdentifier: sessionCheck.user.username,
        now,
      });

      return {
        ok: true,
        employeeUsername: employee.username,
        temporaryPassword,
      };
    });
  }

  /**
   * Self-service Owner password reset using a single-use active recovery code.
   * Consumes the code, sets the new password, revokes prior Owner sessions, and
   * writes the audit record in one transaction without creating a new session.
   */
  async recoverOwnerWithCode(
    input: { username: string; code: string; newPassword: string; address: string },
    now: Date,
  ): Promise<OwnerRecoveryResult> {
    const keys = [recoveryAccountKey(input.username), recoveryAddressKey(input.address)];
    const retryAfterSeconds = await this.checkThrottleLock(keys, now);
    if (retryAfterSeconds !== null) {
      return { ok: false, reason: "LOCKED", retryAfterSeconds };
    }

    const trimmedUsername = input.username.trim();
    const user = await repo.findUserByUsername(this.db, trimmedUsername);
    const activeCode =
      user && user.role === "OWNER" && !user.disabledAt
        ? await repo.findActiveRecoveryCodeWithHash(this.db, user.id)
        : undefined;
    const normalizedCode = normalizeRecoveryCode(input.code);
    const codeValid =
      user && activeCode && normalizedCode.length > 0
        ? await verifyPassword(activeCode.codeHash, normalizedCode)
        : (await verifyAgainstDummy(normalizedCode || "invalid-recovery-code"), false);

    if (!user || !activeCode || !codeValid) {
      await this.recordThrottleFailures(keys[0]!, keys[1]!, now);
      return { ok: false, reason: "INVALID_RECOVERY" };
    }

    const problem = passwordProblem(input.newPassword, user.username);
    if (problem) {
      return { ok: false, reason: "WEAK_PASSWORD", message: problem };
    }

    const newPasswordHash = await hashPassword(input.newPassword);
    const outcome = await this.db.transaction(async (tx) => {
      const currentUser = await repo.lockUserById(tx, user.id);
      if (!currentUser || currentUser.disabledAt || currentUser.role !== "OWNER") {
        return { ok: false as const };
      }
      const consumed = await repo.consumeActiveRecoveryCode(tx, currentUser.id, activeCode.id, now);
      if (!consumed) {
        return { ok: false as const };
      }

      await repo.setPassword(tx, currentUser.id, newPasswordHash, false, now);
      await repo.revokeUserSessions(tx, currentUser.id, now, "password_recovered");
      await repo.clearThrottle(tx, keys[0]!);
      await repo.clearThrottle(tx, accountKey(currentUser.username));
      await repo.insertPasswordResetAudit(tx, {
        targetUserId: currentUser.id,
        method: "OWNER_RECOVERY_CODE",
        actorUserId: currentUser.id,
        actorIdentifier: currentUser.username,
        now,
      });
      return { ok: true as const };
    });

    if (!outcome.ok) {
      await this.recordThrottleFailures(keys[0]!, keys[1]!, now);
      return { ok: false, reason: "INVALID_RECOVERY" };
    }
    return { ok: true };
  }

  /**
   * Maintainer-assisted recovery when the Owner has lost both their password
   * and recovery code (DEC-116, DEC-118). Retires active and pending codes,
   * sets a temporary password, revokes Owner sessions, and records the audit.
   */
  async assistedRecoverOwner(
    input: { username: string; maintainerIdentifier?: string },
    now: Date,
  ): Promise<AssistedRecoveryResult> {
    const maintainerIdentifier = input.maintainerIdentifier?.trim() || "MAINTAINER:DIMA";
    const trimmedUsername = input.username.trim();
    const found = await repo.findUserByUsername(this.db, trimmedUsername);
    if (!found) {
      return { ok: false, reason: "NOT_FOUND" };
    }
    if (found.disabledAt || found.role !== "OWNER") {
      return { ok: false, reason: "INELIGIBLE" };
    }

    let temporaryPassword = generateTemporaryPassword();
    while (passwordProblem(temporaryPassword, found.username) !== null) {
      temporaryPassword = generateTemporaryPassword();
    }
    const temporaryPasswordHash = await hashPassword(temporaryPassword);

    return this.db.transaction(async (tx) => {
      const currentUser = await repo.lockUserById(tx, found.id);
      if (!currentUser) return { ok: false, reason: "NOT_FOUND" };
      if (currentUser.disabledAt || currentUser.role !== "OWNER") {
        return { ok: false, reason: "INELIGIBLE" };
      }

      await repo.setPassword(tx, currentUser.id, temporaryPasswordHash, true, now);
      await repo.revokeAllRecoveryCodes(tx, currentUser.id, now, "assisted_owner_recovery");
      await repo.revokeUserSessions(tx, currentUser.id, now, "assisted_owner_recovery");
      await repo.clearThrottle(tx, accountKey(currentUser.username));
      await repo.clearThrottle(tx, recoveryAccountKey(currentUser.username));
      await repo.clearThrottle(tx, ownerReauthAccountKey(currentUser.id));
      await repo.insertPasswordResetAudit(tx, {
        targetUserId: currentUser.id,
        method: "ASSISTED_OWNER_RECOVERY",
        actorUserId: null,
        actorIdentifier: maintainerIdentifier,
        now,
      });

      return {
        ok: true,
        userId: currentUser.id,
        username: currentUser.username,
        temporaryPassword,
      };
    });
  }

  private async checkThrottleLock(keys: string[], now: Date): Promise<number | null> {
    const throttles = await repo.findThrottles(this.db, keys);
    const lockedUntil = throttles
      .map((t) => (t.lockedUntil ? new Date(t.lockedUntil).getTime() : 0))
      .reduce((a, b) => Math.max(a, b), 0);
    if (lockedUntil > now.getTime()) {
      return Math.ceil((lockedUntil - now.getTime()) / 1000);
    }
    return null;
  }

  private async recordThrottleFailures(accountThrottleKey: string, addressThrottleKey: string, now: Date): Promise<void> {
    const windowStartCutoff = new Date(now.getTime() - FAILURE_WINDOW_MS);
    const lockUntil = new Date(now.getTime() + LOCK_DURATION_MS);
    await this.db.transaction(async (tx) => {
      await repo.recordFailure(tx, accountThrottleKey, {
        now,
        windowStartCutoff,
        limit: ACCOUNT_FAILURE_LIMIT,
        lockedUntil: lockUntil,
      });
      await repo.recordFailure(tx, addressThrottleKey, {
        now,
        windowStartCutoff,
        limit: ADDRESS_FAILURE_LIMIT,
        lockedUntil: lockUntil,
      });
    });
  }

  private async verifyOwnerSetupAccess(
    tx: Queryable,
    userId: string,
    sessionId: string,
    now: Date,
  ): Promise<
    | { ok: true; user: UserRecord; session: SessionRecord }
    | {
        ok: false;
        reason: SessionAuthFailureReason | "FORBIDDEN" | "PASSWORD_CHANGE_REQUIRED";
      }
  > {
    const currentUser = await repo.lockUserById(tx, userId);
    const session = await repo.findSessionById(tx, sessionId);
    const checked = this.verifyActiveSessionAndUser(currentUser, session, now);
    if (!checked.ok) return checked;
    if (checked.user.role !== "OWNER") {
      return { ok: false, reason: "FORBIDDEN" };
    }
    if (checked.user.mustChangePassword) {
      return { ok: false, reason: "PASSWORD_CHANGE_REQUIRED" };
    }
    return checked;
  }

  private verifyActiveSessionAndUser(
    currentUser: UserRecord | undefined,
    session: SessionRecord | undefined,
    now: Date,
  ): { ok: true; user: UserRecord; session: SessionRecord } | { ok: false; reason: SessionAuthFailureReason } {
    if (!currentUser || currentUser.disabledAt || !session || session.userId !== currentUser.id) {
      return { ok: false, reason: "UNAUTHENTICATED" };
    }
    if (session.revokedAt) {
      return {
        ok: false,
        reason: session.revokeReason === "replaced_by_newer_login" ? "SESSION_REPLACED" : "UNAUTHENTICATED",
      };
    }
    const nowMs = now.getTime();
    if (
      nowMs >= new Date(session.absoluteExpiresAt).getTime() ||
      nowMs - new Date(session.lastActivityAt).getTime() >= IDLE_TIMEOUT_MS
    ) {
      return { ok: false, reason: "SESSION_EXPIRED" };
    }
    return { ok: true, user: currentUser, session };
  }

  private toActiveSession(session: SessionRecord, user: UserRecord, now: Date): ActiveSession {
    return {
      sessionId: session.id,
      csrfToken: session.csrfToken,
      user: toUser(user),
      timing: timing(session, now),
    };
  }

  private async issueSession(tx: Queryable, user: UserRecord, now: Date): Promise<IssuedSession> {
    const token = newSecret();
    const record = await repo.insertSession(tx, {
      userId: user.id,
      tokenHash: hashToken(token),
      csrfToken: newSecret(),
      now,
      absoluteExpiresAt: new Date(now.getTime() + ABSOLUTE_SESSION_MS),
    });
    return {
      token,
      sessionId: record.id,
      csrfToken: record.csrfToken,
      user: toUser(user),
      timing: timing(record, now),
    };
  }
}
