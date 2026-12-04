import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createPgliteDatabase } from "../src/db/database.js";
import { MIGRATIONS_DIR, runMigrations } from "../src/db/migrate.js";
import { runRecoverOwnerCli } from "../src/cli/recover-owner.js";
import { AuthService } from "../src/modules/auth/service.js";
import { requireRole } from "../src/modules/auth/guards.js";
import { normalizeRecoveryCode } from "../src/modules/auth/recoveryCode.js";
import { ManualClock } from "../src/shared/clock.js";
import {
  activatedAccount,
  completeOwnerRecoverySetup,
  createTestContext,
  provision,
  randomPassword,
  seedPreUpgradeAccount,
  sessionCookie,
  signIn,
  START,
  type TestContext,
} from "./helpers.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("shared sign-in and module entry", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await ctx.close();
  });

  describe("accounts and passwords", () => {
    it("stores only an Argon2id hash of the temporary password", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const { rows } = await ctx.db.query<{ password_hash: string; must_change_password: boolean }>(
        "SELECT password_hash, must_change_password FROM app_users WHERE username_key = 'owner1'",
      );
      expect(rows[0]!.password_hash.startsWith("$argon2id$")).toBe(true);
      expect(rows[0]!.password_hash).not.toContain(temporaryPassword);
      expect(rows[0]!.must_change_password).toBe(true);
    });

    it("gives the same answer for a wrong password and an unknown account", async () => {
      await provision(ctx.db, "owner1", "OWNER");
      const wrong = await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: "not-it-at-all" });
      const unknown = await request(ctx.app).post("/api/auth/login").send({ username: "nobody", password: "not-it-at-all" });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.headers["set-cookie"]).toBeUndefined();
    });

    it("requires a password change before any module access", async () => {
      const { temporaryPassword } = await provision(ctx.db, "cashier1", "EMPLOYEE");
      const first = await signIn(ctx.app, "cashier1", temporaryPassword);
      expect(first.body.user).toEqual({
        username: "cashier1",
        role: "EMPLOYEE",
        mustChangePassword: true,
        needsRecoveryCodeSetup: false,
      });

      for (const url of ["/api/modules", "/api/calendar/access"]) {
        const res = await request(ctx.app).get(url).set("Cookie", first.cookie);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
      }

      const newPassword = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword });
      expect(changed.status).toBe(200);
      expect(changed.body.user.mustChangePassword).toBe(false);
      const cookie = sessionCookie(changed);

      expect((await request(ctx.app).get("/api/modules").set("Cookie", cookie)).status).toBe(200);
      // The session that used the temporary password is replaced.
      expect((await request(ctx.app).get("/api/auth/session").set("Cookie", first.cookie)).status).toBe(401);
      // The temporary password no longer works; the new one does.
      expect((await request(ctx.app).post("/api/auth/login").send({ username: "cashier1", password: temporaryPassword })).status).toBe(401);
      const again = await signIn(ctx.app, "cashier1", newPassword);
      expect(again.body.user.mustChangePassword).toBe(false);
    });

    it("rejects an incorrect current password, a weak password, and reuse", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const s = await signIn(ctx.app, "owner1", temporaryPassword);
      const change = (body: object) =>
        request(ctx.app).post("/api/auth/password").set("Cookie", s.cookie).set("X-CSRF-Token", s.csrfToken).send(body);

      expect((await change({ currentPassword: "wrong-password", newPassword: randomPassword() })).body.error.code).toBe("INVALID_CURRENT_PASSWORD");
      expect((await change({ currentPassword: temporaryPassword, newPassword: "short" })).body.error.code).toBe("WEAK_PASSWORD");
      expect((await change({ currentPassword: temporaryPassword, newPassword: temporaryPassword })).body.error.code).toBe("SAME_PASSWORD");
      const still = await request(ctx.app).get("/api/modules").set("Cookie", s.cookie);
      expect(still.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
    });
  });

  describe("module entry", () => {
    it("lets both activated roles open Calendar, with role-based access from the server", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const cashier = await activatedAccount(ctx, "cashier1", "EMPLOYEE");

      const ownerModules = await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie);
      const cashierModules = await request(ctx.app).get("/api/modules").set("Cookie", cashier.cookie);
      const byKey = (body: any) => Object.fromEntries(body.modules.map((m: any) => [m.key, m]));

      expect(byKey(ownerModules.body).calendar).toMatchObject({ state: "open", path: "/calendar" });
      expect(byKey(cashierModules.body).calendar).toMatchObject({ state: "read-only", path: "/calendar" });
      expect(byKey(ownerModules.body).inventory).toMatchObject({ state: "open", path: "/inventory" });
      expect(byKey(cashierModules.body).inventory).toMatchObject({ state: "read-only", path: "/inventory" });
      expect(byKey(ownerModules.body).dashboard).toMatchObject({ state: "open", path: "/dashboard" });
      expect(byKey(cashierModules.body).dashboard.state).toBe("locked");
      expect(byKey(cashierModules.body).dashboard.path).toBeUndefined();
      expect(Object.keys(byKey(ownerModules.body))).toEqual(["pos", "dashboard", "calendar", "inventory"]);
      // Station status appears only once the business-day feature exists.
      expect(ownerModules.body.stationStatus).toBeNull();

      const ownerAccess = await request(ctx.app).get("/api/calendar/access").set("Cookie", owner.cookie);
      const cashierAccess = await request(ctx.app).get("/api/calendar/access").set("Cookie", cashier.cookie);
      expect(ownerAccess.body).toEqual({ canView: true, canManage: true });
      expect(cashierAccess.body).toEqual({ canView: true, canManage: false });

      const ownerInvAccess = await request(ctx.app).get("/api/inventory/access").set("Cookie", owner.cookie);
      const cashierInvAccess = await request(ctx.app).get("/api/inventory/access").set("Cookie", cashier.cookie);
      expect(ownerInvAccess.body).toEqual({
        canView: true,
        canInitializeOpeningStock: true,
        canCreateProduct: true,
        canRecordReceiving: true,
        canRecordUsage: true,
        canReconcile: true,
        canViewFullHistory: true,
        canViewOwnUsageHistory: true,
        canReviewPendingEntries: true,
        canCorrectMovements: true,
      });
      expect(cashierInvAccess.body).toEqual({
        canView: true,
        canInitializeOpeningStock: false,
        canCreateProduct: false,
        canRecordReceiving: false,
        canRecordUsage: true,
        canReconcile: false,
        canViewFullHistory: false,
        canViewOwnUsageHistory: true,
        canReviewPendingEntries: false,
        canCorrectMovements: false,
      });
    });

    it("rejects module requests without a session", async () => {
      for (const url of [
        "/api/modules",
        "/api/dashboard/sales",
        "/api/calendar/access",
        "/api/inventory/items",
        "/api/auth/session",
      ]) {
        const res = await request(ctx.app).get(url);
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("UNAUTHENTICATED");
      }
    });

    it("takes the role from the server account, not from the request", async () => {
      const cashier = await activatedAccount(ctx, "cashier1", "EMPLOYEE");
      const res = await request(ctx.app)
        .get("/api/calendar/access")
        .set("Cookie", cashier.cookie)
        .set("X-Role", "OWNER")
        .query({ role: "OWNER" });
      expect(res.body.canManage).toBe(false);
    });
  });

  describe("sessions", () => {
    it("sets an HttpOnly, SameSite=Strict session cookie and never returns the token in the body", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const res = await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: temporaryPassword });
      const raw = (res.headers["set-cookie"] as unknown as string[])[0]!;
      expect(raw).toMatch(/HttpOnly/);
      expect(raw).toMatch(/SameSite=Strict/);
      expect(raw).toMatch(/Path=\//);
      const token = sessionCookie(res).split("=")[1]!;
      expect(JSON.stringify(res.body)).not.toContain(token);
      const { rows } = await ctx.db.query<{ token_hash: string }>("SELECT token_hash FROM auth_sessions");
      expect(rows[0]!.token_hash).not.toBe(token);
    });

    it("uses Secure __Host- cookies when HTTPS cookies are enabled", async () => {
      const secure = await createTestContext({ secureCookies: true });
      try {
        const { temporaryPassword } = await provision(secure.db, "owner1", "OWNER");
        const res = await request(secure.app).post("/api/auth/login").send({ username: "owner1", password: temporaryPassword });
        const raw = (res.headers["set-cookie"] as unknown as string[])[0]!;
        expect(raw.startsWith("__Host-hd_session=")).toBe(true);
        expect(raw).toMatch(/Secure/);
      } finally {
        await secure.close();
      }
    });

    it("invalidates the session on logout", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const out = await request(ctx.app).post("/api/auth/logout").set("Cookie", owner.cookie).set("X-CSRF-Token", owner.csrfToken);
      expect(out.status).toBe(204);
      const after = await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie);
      expect(after.status).toBe(401);
      expect(after.body.error.code).toBe("UNAUTHENTICATED");
    });

    it("keeps a session across an application restart", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "hydrop-restart-"));
      const clock = new ManualClock(START);
      try {
        const first = await createTestContext({ dataDir: dir, clock });
        const owner = await activatedAccount(first, "owner1", "OWNER");
        await first.close();

        clock.advance(2 * MINUTE);
        const second = await createTestContext({ dataDir: dir, clock });
        try {
          const res = await request(second.app).get("/api/modules").set("Cookie", owner.cookie);
          expect(res.status).toBe(200);
        } finally {
          await second.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("ends the session at 15 minutes idle; automatic refreshes do not count as use", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const background = () =>
        request(ctx.app).get("/api/modules").set("Cookie", owner.cookie).set("X-Hydrop-Background", "1");

      ctx.clock.advance(10 * MINUTE);
      expect((await background()).status).toBe(200);
      ctx.clock.advance(5 * MINUTE - 1000); // 14:59 since last active use
      const before = await request(ctx.app).get("/api/auth/session").set("Cookie", owner.cookie);
      expect(before.status).toBe(200);
      expect(before.body.session.idleExpiresAt).toBe(new Date(Date.parse(START) + 15 * MINUTE).toISOString());

      ctx.clock.advance(1000); // exactly 15:00
      const expired = await background();
      expect(expired.status).toBe(401);
      expect(expired.body.error.code).toBe("SESSION_EXPIRED");
      // Expiry is final: the session does not come back.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(401);
    });

    it("resets the idle timer on active use and Continue Working", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      ctx.clock.advance(14 * MINUTE);
      const cont = await request(ctx.app).post("/api/auth/activity").set("Cookie", owner.cookie).set("X-CSRF-Token", owner.csrfToken);
      expect(cont.status).toBe(200);
      expect(cont.body.session.idleExpiresAt).toBe(new Date(Date.parse(START) + 29 * MINUTE).toISOString());

      ctx.clock.advance(14 * MINUTE);
      const used = await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie);
      expect(used.status).toBe(200);
      expect(used.headers["x-session-idle-expires-at"]).toBe(new Date(Date.parse(START) + 43 * MINUTE).toISOString());

      ctx.clock.advance(15 * MINUTE);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(401);
    });

    it("ends the session at eight hours even with continuous use", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      for (let elapsed = 10; elapsed < 8 * 60; elapsed += 10) {
        ctx.clock.set(new Date(Date.parse(START) + elapsed * MINUTE));
        const res = await request(ctx.app).post("/api/auth/activity").set("Cookie", owner.cookie).set("X-CSRF-Token", owner.csrfToken);
        expect(res.status).toBe(200);
      }
      ctx.clock.set(new Date(Date.parse(START) + 8 * HOUR - 1000));
      const last = await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie);
      expect(last.status).toBe(200);
      expect(last.headers["x-session-idle-expires-at"]).toBe(new Date(Date.parse(START) + 8 * HOUR).toISOString());

      ctx.clock.set(new Date(Date.parse(START) + 8 * HOUR));
      const ended = await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie);
      expect(ended.status).toBe(401);
      expect(ended.body.error.code).toBe("SESSION_EXPIRED");
    });

    it("a successful sign-in replaces only earlier sessions for that account", async () => {
      const ownerA = await activatedAccount(ctx, "owner1", "OWNER");
      const cashier = await activatedAccount(ctx, "cashier1", "EMPLOYEE");

      // Failed password preserves the active session on Device A.
      const failed = await request(ctx.app)
        .post("/api/auth/login")
        .send({ username: "owner1", password: "wrong-password" });
      expect(failed.status).toBe(401);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerA.cookie)).status).toBe(200);

      // Separate cookie jar for Device B signs in as owner1.
      const ownerB = await signIn(ctx.app, "owner1", ownerA.password);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerB.cookie)).status).toBe(200);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", cashier.cookie)).status).toBe(200);

      // Device A's first protected GET and representative write are rejected with SESSION_REPLACED.
      const getReplaced = await request(ctx.app).get("/api/modules").set("Cookie", ownerA.cookie);
      expect(getReplaced.status).toBe(401);
      expect(getReplaced.body.error.code).toBe("SESSION_REPLACED");
      expect(getReplaced.body.error.message).toBe("Your account was signed in on another device.");

      const writeReplaced = await request(ctx.app)
        .post("/api/auth/activity")
        .set("Cookie", ownerA.cookie)
        .set("X-CSRF-Token", ownerA.csrfToken);
      expect(writeReplaced.status).toBe(401);
      expect(writeReplaced.body.error.code).toBe("SESSION_REPLACED");

      // Delayed logout from Device A fails cleanly and never ends Device B's session.
      const delayedLogout = await request(ctx.app)
        .post("/api/auth/logout")
        .set("Cookie", ownerA.cookie)
        .set("X-CSRF-Token", ownerA.csrfToken);
      expect(delayedLogout.status).toBe(401);
      expect(delayedLogout.body.error.code).toBe("SESSION_REPLACED");
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerB.cookie)).status).toBe(200);

      // Password rotation on Device B revokes Device B's old session and issues a new one; Device A remains revoked.
      const rotatedPassword = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", ownerB.cookie)
        .set("X-CSRF-Token", ownerB.csrfToken)
        .send({ currentPassword: ownerA.password, newPassword: rotatedPassword });
      expect(changed.status).toBe(200);
      const ownerBNextCookie = sessionCookie(changed);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerBNextCookie)).status).toBe(200);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerB.cookie)).status).toBe(401);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", ownerA.cookie)).status).toBe(401);
      expect((await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: ownerA.password })).status).toBe(401);
    });

    it("simultaneous logins leave exactly one usable session", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const results = await Promise.all([
        signIn(ctx.app, "owner1", owner.password),
        signIn(ctx.app, "owner1", owner.password),
        signIn(ctx.app, "owner1", owner.password),
      ]);

      const { rows } = await ctx.db.query<{ active_count: string }>(
        `SELECT count(*)::text AS active_count
           FROM auth_sessions s
           JOIN app_users u ON u.id = s.user_id
          WHERE u.username_key = 'owner1' AND s.revoked_at IS NULL`,
      );
      expect(Number(rows[0]!.active_count)).toBe(1);

      const checks = await Promise.all(
        results.map((s) => request(ctx.app).get("/api/auth/session").set("Cookie", s.cookie)),
      );
      const okCount = checks.filter((res) => res.status === 200).length;
      const replaced = checks.filter((res) => res.status === 401);
      expect(okCount).toBe(1);
      expect(replaced).toHaveLength(2);
      for (const res of replaced) {
        expect(res.body.error.code).toBe("SESSION_REPLACED");
      }
    });
  });

  describe("request protection", () => {
    it("rejects cookie-authenticated writes without the session's CSRF token", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const missing = await request(ctx.app).post("/api/auth/logout").set("Cookie", owner.cookie);
      const wrong = await request(ctx.app).post("/api/auth/logout").set("Cookie", owner.cookie).set("X-CSRF-Token", "forged");
      expect(missing.status).toBe(403);
      expect(missing.body.error.code).toBe("CSRF_INVALID");
      expect(wrong.status).toBe(403);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(200);
    });

    it("rejects sign-in from another site", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const res = await request(ctx.app)
        .post("/api/auth/login")
        .set("Origin", "https://attacker.example")
        .send({ username: "owner1", password: temporaryPassword });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("ORIGIN_REJECTED");
    });

    it("locks an account name for 15 minutes after five failed attempts", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      for (let i = 0; i < 5; i++) {
        const res = await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: `wrong-${i}` });
        expect(res.status).toBe(401);
      }
      const locked = await request(ctx.app).post("/api/auth/login").send({ username: "OWNER1", password: temporaryPassword });
      expect(locked.status).toBe(429);
      expect(locked.body.error.code).toBe("LOGIN_LOCKED");
      expect(Number(locked.headers["retry-after"])).toBe(15 * 60);

      ctx.clock.advance(15 * MINUTE);
      expect((await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: temporaryPassword })).status).toBe(200);
    });

    it("clears the account counter after a successful sign-in", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const fail = () => request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: "wrong-pass" });
      for (let i = 0; i < 4; i++) expect((await fail()).status).toBe(401);
      await signIn(ctx.app, "owner1", temporaryPassword);
      for (let i = 0; i < 4; i++) expect((await fail()).status).toBe(401);
      expect((await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: temporaryPassword })).status).toBe(200);
    });

    it("shared role guard denies a role outside the allowed list", async () => {
      const app = express();
      app.use((req, _res, next) => {
        const role = req.get("x-test-role") as "OWNER" | "EMPLOYEE";
        req.auth = {
          sessionId: "s",
          csrfToken: "c",
          user: { id: "u", username: "u", role, mustChangePassword: false, needsRecoveryCodeSetup: false },
          timing: {} as any,
        };
        next();
      });
      app.post("/owner-only", requireRole("OWNER"), (_req, res) => res.json({ ok: true }));
      expect((await request(app).post("/owner-only").set("x-test-role", "EMPLOYEE")).status).toBe(403);
      expect((await request(app).post("/owner-only").set("x-test-role", "OWNER")).status).toBe(200);
    });
  });

  describe("Owner recovery code setup (Task 1)", () => {
    const PROTECTED_ENDPOINTS = [
      "/api/modules",
      "/api/pos/day",
      "/api/dashboard/sales",
      "/api/calendar/access",
      "/api/inventory/access",
    ];

    it("gates a provisioned Owner behind password change first, then recovery code setup across Choose Module and all four modules", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const first = await signIn(ctx.app, "owner1", temporaryPassword);
      expect(first.body.user).toEqual({
        username: "owner1",
        role: "OWNER",
        mustChangePassword: true,
        needsRecoveryCodeSetup: true,
      });

      // Forced password change precedes recovery setup everywhere.
      for (const url of PROTECTED_ENDPOINTS) {
        const res = await request(ctx.app).get(url).set("Cookie", first.cookie);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
      }
      const earlyIssue = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken);
      expect(earlyIssue.status).toBe(403);
      expect(earlyIssue.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

      const earlyConfirm = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ setupId: "00000000-0000-4000-8000-000000000001" });
      expect(earlyConfirm.status).toBe(403);
      expect(earlyConfirm.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

      // After setting a personal password, Owner needs recovery code setup before any module access.
      const password = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: password });
      expect(changed.status).toBe(200);
      expect(changed.body.user).toEqual({
        username: "owner1",
        role: "OWNER",
        mustChangePassword: false,
        needsRecoveryCodeSetup: true,
      });
      const setupCookie = sessionCookie(changed);
      const setupCsrf = changed.body.csrfToken as string;

      for (const url of PROTECTED_ENDPOINTS) {
        const res = await request(ctx.app).get(url).set("Cookie", setupCookie);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("RECOVERY_CODE_SETUP_REQUIRED");
      }

      // CSRF is required for issuing and confirming.
      const noCsrfIssue = await request(ctx.app).post("/api/auth/recovery-code").set("Cookie", setupCookie);
      expect(noCsrfIssue.status).toBe(403);
      expect(noCsrfIssue.body.error.code).toBe("CSRF_INVALID");

      // Issue a pending code: verify entropy (>= 128 bits), no-store header, and one-way verifier storage.
      const issued = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf);
      expect(issued.status).toBe(200);
      expect(issued.headers["cache-control"]).toBe("no-store");
      const { code, setupId } = issued.body as { code: string; setupId: string };
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}(-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}){7}$/);
      expect(normalizeRecoveryCode(code)).toHaveLength(32); // 32 * 5 = 160 bits >= 128 bits

      const { rows: storedPending } = await ctx.db.query<{ status: string; code_hash: string; confirmed_at: Date | null }>(
        `SELECT status, code_hash, confirmed_at FROM auth_recovery_codes WHERE id = $1`,
        [setupId],
      );
      expect(storedPending).toHaveLength(1);
      expect(storedPending[0]!.status).toBe("PENDING");
      expect(storedPending[0]!.confirmed_at).toBeNull();
      expect(storedPending[0]!.code_hash.startsWith("$argon2id$")).toBe(true);
      expect(storedPending[0]!.code_hash).not.toContain(code);
      expect(storedPending[0]!.code_hash).not.toContain(normalizeRecoveryCode(code));

      // Pending code does not unlock modules yet.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", setupCookie)).body.error.code).toBe(
        "RECOVERY_CODE_SETUP_REQUIRED",
      );

      // Confirmation unlocks modules and updates session view.
      const confirmed = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf)
        .send({ setupId });
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers["cache-control"]).toBe("no-store");
      expect(confirmed.body.user.needsRecoveryCodeSetup).toBe(false);

      for (const url of PROTECTED_ENDPOINTS) {
        const res = await request(ctx.app).get(url).set("Cookie", setupCookie);
        expect(res.status).toBe(200);
      }

      // Repeat confirmation for the same setupId is idempotent and does not rotate the active code.
      const repeatConfirm = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf)
        .send({ setupId });
      expect(repeatConfirm.status).toBe(200);
      expect(repeatConfirm.body.user.needsRecoveryCodeSetup).toBe(false);

      // Issuing over an active code is rejected without creating a new row.
      const reIssue = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf);
      expect(reIssue.status).toBe(409);
      expect(reIssue.body.error.code).toBe("RECOVERY_CODE_ALREADY_ACTIVE");
    });

    it("supports interrupted setup by superseding the unconfirmed code and rejecting stale setupIds", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const first = await signIn(ctx.app, "owner1", temporaryPassword);
      const password = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: password });
      const s1Cookie = sessionCookie(changed);
      const s1Csrf = changed.body.csrfToken as string;

      const issue1 = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", s1Cookie)
        .set("X-CSRF-Token", s1Csrf);
      expect(issue1.status).toBe(200);
      const setupId1 = issue1.body.setupId as string;

      // Owner signs out before confirming, signs back in, and generates a fresh code.
      await request(ctx.app).post("/api/auth/logout").set("Cookie", s1Cookie).set("X-CSRF-Token", s1Csrf);
      const s2 = await signIn(ctx.app, "owner1", password);
      expect(s2.body.user.needsRecoveryCodeSetup).toBe(true);

      const issue2 = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", s2.cookie)
        .set("X-CSRF-Token", s2.csrfToken);
      expect(issue2.status).toBe(200);
      const setupId2 = issue2.body.setupId as string;
      expect(setupId2).not.toBe(setupId1);

      // Previous pending code is marked REPLACED and confirming the stale setupId fails.
      const { rows: oldRows } = await ctx.db.query<{ status: string; retired_reason: string }>(
        `SELECT status, retired_reason FROM auth_recovery_codes WHERE id = $1`,
        [setupId1],
      );
      expect(oldRows[0]).toEqual({ status: "REPLACED", retired_reason: "superseded_before_confirm" });

      const staleConfirm = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", s2.cookie)
        .set("X-CSRF-Token", s2.csrfToken)
        .send({ setupId: setupId1 });
      expect(staleConfirm.status).toBe(409);
      expect(staleConfirm.body.error.code).toBe("STALE_RECOVERY_SETUP");
      expect((await request(ctx.app).get("/api/modules").set("Cookie", s2.cookie)).status).toBe(403);

      // Confirming the latest setupId unlocks module access.
      const validConfirm = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", s2.cookie)
        .set("X-CSRF-Token", s2.csrfToken)
        .send({ setupId: setupId2 });
      expect(validConfirm.status).toBe(200);
      expect(validConfirm.body.user.needsRecoveryCodeSetup).toBe(false);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", s2.cookie)).status).toBe(200);
    });

    it("keeps Employee activation on password change only and denies Owner recovery endpoints to Employees", async () => {
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");
      expect(emp.body.user).toEqual({
        username: "emp1",
        role: "EMPLOYEE",
        mustChangePassword: false,
        needsRecoveryCodeSetup: false,
      });
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp.cookie)).status).toBe(200);
      expect((await request(ctx.app).get("/api/pos/day").set("Cookie", emp.cookie)).status).toBe(200);

      const empIssue = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", emp.cookie)
        .set("X-CSRF-Token", emp.csrfToken);
      expect(empIssue.status).toBe(403);
      expect(empIssue.body.error.code).toBe("FORBIDDEN");

      const empConfirm = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", emp.cookie)
        .set("X-CSRF-Token", emp.csrfToken)
        .send({ setupId: "00000000-0000-4000-8000-000000000001" });
      expect(empConfirm.status).toBe(403);
      expect(empConfirm.body.error.code).toBe("FORBIDDEN");
    });

    it("rejects recovery confirmation from an earlier device replaced by a newer Owner sign-in", async () => {
      const { temporaryPassword } = await provision(ctx.db, "owner1", "OWNER");
      const first = await signIn(ctx.app, "owner1", temporaryPassword);
      const password = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: password });
      const deviceA = { cookie: sessionCookie(changed), csrfToken: changed.body.csrfToken as string };

      const issueA = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", deviceA.cookie)
        .set("X-CSRF-Token", deviceA.csrfToken);
      expect(issueA.status).toBe(200);
      const setupIdA = issueA.body.setupId as string;

      // Device B takes over the Owner session.
      const deviceB = await signIn(ctx.app, "owner1", password);
      expect(deviceB.body.user.needsRecoveryCodeSetup).toBe(true);

      // Device A's confirmation fails with SESSION_REPLACED and does not activate setupIdA.
      const confirmA = await request(ctx.app)
        .post("/api/auth/recovery-code/confirm")
        .set("Cookie", deviceA.cookie)
        .set("X-CSRF-Token", deviceA.csrfToken)
        .send({ setupId: setupIdA });
      expect(confirmA.status).toBe(401);
      expect(confirmA.body.error.code).toBe("SESSION_REPLACED");

      const { rows } = await ctx.db.query<{ status: string }>(
        `SELECT status FROM auth_recovery_codes WHERE id = $1`,
        [setupIdA],
      );
      expect(rows[0]!.status).toBe("PENDING");

      // Device B completes setup cleanly.
      const completedB = await completeOwnerRecoverySetup(ctx.app, deviceB);
      expect(completedB.body.user.needsRecoveryCodeSetup).toBe(false);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", completedB.cookie)).status).toBe(200);
    });

    it("gates an already-active pre-0025 Owner after migration 0025 without altering Employee access or existing records", async () => {
      const upgradeDb = await createPgliteDatabase();
      try {
        await upgradeDb.exec(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            name text PRIMARY KEY,
            applied_at timestamptz NOT NULL DEFAULT now()
          );
        `);
        const pre0025Files = (await readdir(MIGRATIONS_DIR))
          .filter((f) => /^\d{4}_.+\.sql$/.test(f) && Number(f.slice(0, 4)) < 25)
          .sort();
        for (const file of pre0025Files) {
          const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
          await upgradeDb.exec(sql);
          await upgradeDb.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        }

        const ownerSeed = await seedPreUpgradeAccount(upgradeDb, "legacy_owner", "OWNER");
        const empSeed = await seedPreUpgradeAccount(upgradeDb, "legacy_emp", "EMPLOYEE");
        await upgradeDb.query(
          `INSERT INTO pos_business_days (business_date, started_by_user_id, started_at)
           VALUES ('2026-11-27', $1, '2026-11-27T08:00:00+08:00')`,
          [ownerSeed.id],
        );

        const newlyApplied = await runMigrations(upgradeDb);
        expect(newlyApplied).toEqual([
          "0025_auth_password_recovery.sql",
          "0026_calendar_undo_completion.sql",
        ]);

        const app = createApp({ db: upgradeDb, clock: new ManualClock(START) });

        // Employee remains immediately activated.
        const empSession = await signIn(app, "legacy_emp", empSeed.password);
        expect(empSession.body.user).toEqual({
          username: "legacy_emp",
          role: "EMPLOYEE",
          mustChangePassword: false,
          needsRecoveryCodeSetup: false,
        });
        expect((await request(app).get("/api/modules").set("Cookie", empSession.cookie)).status).toBe(200);

        // Pre-0025 Owner must complete recovery code setup before module access.
        const ownerSession = await signIn(app, "legacy_owner", ownerSeed.password);
        expect(ownerSession.body.user).toEqual({
          username: "legacy_owner",
          role: "OWNER",
          mustChangePassword: false,
          needsRecoveryCodeSetup: true,
        });
        for (const url of PROTECTED_ENDPOINTS) {
          const res = await request(app).get(url).set("Cookie", ownerSession.cookie);
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("RECOVERY_CODE_SETUP_REQUIRED");
        }

        const completedOwner = await completeOwnerRecoverySetup(app, ownerSession);
        expect(completedOwner.body.user.needsRecoveryCodeSetup).toBe(false);
        for (const url of PROTECTED_ENDPOINTS) {
          expect((await request(app).get(url).set("Cookie", completedOwner.cookie)).status).toBe(200);
        }

        // Original Owner ID and existing business records remain intact.
        const { rows: dayRows } = await upgradeDb.query<{ started_by_user_id: string }>(
          `SELECT started_by_user_id FROM pos_business_days WHERE business_date = '2026-11-27'`,
        );
        expect(dayRows[0]!.started_by_user_id).toBe(ownerSeed.id);
      } finally {
        await upgradeDb.close();
      }
    });

    it("enables row-level security on the new recovery tables", async () => {
      const { rows } = await ctx.db.query<{ relname: string; relrowsecurity: boolean }>(
        `SELECT relname, relrowsecurity
           FROM pg_class
          WHERE relname IN ('auth_recovery_codes', 'auth_password_reset_audit')
          ORDER BY relname`,
      );
      expect(rows).toEqual([
        { relname: "auth_password_reset_audit", relrowsecurity: true },
        { relname: "auth_recovery_codes", relrowsecurity: true },
      ]);
    });
  });

  describe("Owner resets Employee password (Task 2)", () => {
    it("enforces CSRF, completed Owner setup, Owner-only role, and bounded Owner reauthentication", async () => {
      const { temporaryPassword: ownerTemp } = await provision(ctx.db, "owner1", "OWNER");
      const ownerFirst = await signIn(ctx.app, "owner1", ownerTemp);
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");

      // Incomplete setup: mustChangePassword first, then needsRecoveryCodeSetup.
      const beforePwd = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", ownerFirst.cookie)
        .set("X-CSRF-Token", ownerFirst.csrfToken)
        .send({ ownerPassword: ownerTemp });
      expect(beforePwd.status).toBe(403);
      expect(beforePwd.body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");

      const ownerPwd = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", ownerFirst.cookie)
        .set("X-CSRF-Token", ownerFirst.csrfToken)
        .send({ currentPassword: ownerTemp, newPassword: ownerPwd });
      const setupCookie = sessionCookie(changed);
      const setupCsrf = changed.body.csrfToken as string;

      const beforeCode = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf)
        .send({ ownerPassword: ownerPwd });
      expect(beforeCode.status).toBe(403);
      expect(beforeCode.body.error.code).toBe("RECOVERY_CODE_SETUP_REQUIRED");

      // Complete Owner setup.
      const owner = await completeOwnerRecoverySetup(ctx.app, {
        cookie: setupCookie,
        csrfToken: setupCsrf,
        body: changed.body,
      });

      // Employee caller is forbidden.
      const empCall = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", emp.cookie)
        .set("X-CSRF-Token", emp.csrfToken)
        .send({ ownerPassword: emp.password });
      expect(empCall.status).toBe(403);
      expect(empCall.body.error.code).toBe("FORBIDDEN");

      // Missing CSRF is rejected.
      const noCsrf = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .send({ ownerPassword: ownerPwd });
      expect(noCsrf.status).toBe(403);
      expect(noCsrf.body.error.code).toBe("CSRF_INVALID");

      // Five incorrect Owner passwords leave Employee intact and trigger bounded lock.
      for (let i = 0; i < 5; i += 1) {
        const wrong = await request(ctx.app)
          .post("/api/auth/employee-password-reset")
          .set("Cookie", owner.cookie)
          .set("X-CSRF-Token", owner.csrfToken)
          .send({ ownerPassword: `wrong-${i}` });
        expect(wrong.status).toBe(400);
        expect(wrong.body.error.code).toBe("INVALID_CURRENT_PASSWORD");
      }

      // Employee session and old password still work after failed Owner attempts.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp.cookie)).status).toBe(200);

      const locked = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ ownerPassword: ownerPwd });
      expect(locked.status).toBe(429);
      expect(locked.body.error.code).toBe("REAUTH_LOCKED");
      expect(Number(locked.headers["retry-after"])).toBe(15 * 60);

      // Lock lifts after 15 minutes (sign in again since the 15-minute idle timeout also elapsed).
      ctx.clock.advance(15 * MINUTE);
      const freshOwner = await signIn(ctx.app, "owner1", ownerPwd);
      const afterLock = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", freshOwner.cookie)
        .set("X-CSRF-Token", freshOwner.csrfToken)
        .send({ ownerPassword: ownerPwd });
      expect(afterLock.status).toBe(200);
      expect(afterLock.body.employeeUsername).toBe("emp1");
    });

    it("rejects reset when no single active Employee account is available", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");

      // 0 Employees.
      const none = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ ownerPassword: owner.password });
      expect(none.status).toBe(409);
      expect(none.body.error.code).toBe("EMPLOYEE_UNAVAILABLE");

      // 1 disabled Employee -> still unavailable.
      const emp1 = await activatedAccount(ctx, "emp1", "EMPLOYEE");
      await ctx.db.query(`UPDATE app_users SET disabled_at = $1 WHERE username_key = 'emp1'`, [
        new Date(START),
      ]);
      const disabledOnly = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ ownerPassword: owner.password });
      expect(disabledOnly.status).toBe(409);
      expect(disabledOnly.body.error.code).toBe("EMPLOYEE_UNAVAILABLE");

      // Re-enable emp1 and add emp2 -> 2 active Employees is ambiguous and rejected without touching either.
      await ctx.db.query(`UPDATE app_users SET disabled_at = NULL WHERE username_key = 'emp1'`);
      const emp2 = await activatedAccount(ctx, "emp2", "EMPLOYEE");
      const twoActive = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ ownerPassword: owner.password });
      expect(twoActive.status).toBe(409);
      expect(twoActive.body.error.code).toBe("EMPLOYEE_UNAVAILABLE");
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp1.cookie)).status).toBe(200);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp2.cookie)).status).toBe(200);
    });

    it("resets Employee password, preserves ID and Owner session, revokes Employee sessions, forces password change, and logs audit", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");

      const { rows: beforeRows } = await ctx.db.query<{ id: string }>(
        `SELECT id FROM app_users WHERE username_key IN ('owner1', 'emp1') ORDER BY username_key`,
      );
      const empIdBefore = beforeRows[0]!.id;
      const ownerId = beforeRows[1]!.id;

      const resetRes = await request(ctx.app)
        .post("/api/auth/employee-password-reset")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ ownerPassword: owner.password });
      expect(resetRes.status).toBe(200);
      expect(resetRes.headers["cache-control"]).toBe("no-store");
      const { employeeUsername, temporaryPassword } = resetRes.body as {
        employeeUsername: string;
        temporaryPassword: string;
      };
      expect(employeeUsername).toBe("emp1");
      expect(temporaryPassword).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}(-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}){3}$/);

      // Same Employee account ID, Argon2id hash (no plaintext), must_change_password = true.
      const { rows: empRows } = await ctx.db.query<{
        id: string;
        password_hash: string;
        must_change_password: boolean;
      }>(`SELECT id, password_hash, must_change_password FROM app_users WHERE username_key = 'emp1'`);
      expect(empRows[0]!.id).toBe(empIdBefore);
      expect(empRows[0]!.must_change_password).toBe(true);
      expect(empRows[0]!.password_hash.startsWith("$argon2id$")).toBe(true);
      expect(empRows[0]!.password_hash).not.toContain(temporaryPassword);

      // Owner session remains active.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(200);

      // Employee's old session and old password are rejected.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp.cookie)).status).toBe(401);
      expect(
        (await request(ctx.app).post("/api/auth/login").send({ username: "emp1", password: emp.password })).status,
      ).toBe(401);

      // Audit record written with actor, target, method, and timestamp only.
      const { rows: auditRows } = await ctx.db.query<{
        target_user_id: string;
        method: string;
        actor_user_id: string;
        actor_identifier: string;
      }>(
        `SELECT target_user_id, method, actor_user_id, actor_identifier
           FROM auth_password_reset_audit
          WHERE target_user_id = $1`,
        [empIdBefore],
      );
      expect(auditRows).toEqual([
        {
          target_user_id: empIdBefore,
          method: "OWNER_RESET_EMPLOYEE",
          actor_user_id: ownerId,
          actor_identifier: "owner1",
        },
      ]);

      // Employee signs in with temporary password, must replace it, then regains module access.
      const tempSession = await signIn(ctx.app, "emp1", temporaryPassword);
      expect(tempSession.body.user).toEqual({
        username: "emp1",
        role: "EMPLOYEE",
        mustChangePassword: true,
        needsRecoveryCodeSetup: false,
      });
      expect((await request(ctx.app).get("/api/modules").set("Cookie", tempSession.cookie)).status).toBe(403);

      const newEmpPassword = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", tempSession.cookie)
        .set("X-CSRF-Token", tempSession.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: newEmpPassword });
      expect(changed.status).toBe(200);
      expect(changed.body.user.mustChangePassword).toBe(false);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", sessionCookie(changed))).status).toBe(200);
    });

    it("prevents a reset racing an Employee sign-in from leaving an active session on the previous password", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      let currentEmp = await activatedAccount(ctx, "emp1", "EMPLOYEE");

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const [loginRes, resetRes] = await Promise.all([
          request(ctx.app).post("/api/auth/login").send({ username: "emp1", password: currentEmp.password }),
          request(ctx.app)
            .post("/api/auth/employee-password-reset")
            .set("Cookie", owner.cookie)
            .set("X-CSRF-Token", owner.csrfToken)
            .send({ ownerPassword: owner.password }),
        ]);

        expect(resetRes.status).toBe(200);

        if (loginRes.status === 200) {
          const racingCookie = sessionCookie(loginRes);
          expect((await request(ctx.app).get("/api/auth/session").set("Cookie", racingCookie)).status).toBe(401);
          expect((await request(ctx.app).get("/api/modules").set("Cookie", racingCookie)).status).toBe(401);
        } else {
          expect(loginRes.status).toBe(401);
        }

        // Old password cannot sign in after the race settles.
        expect(
          (await request(ctx.app).post("/api/auth/login").send({ username: "emp1", password: currentEmp.password }))
            .status,
        ).toBe(401);

        // Employee signs in with new temporary password and sets a fresh password for the next round.
        const tempSession = await signIn(ctx.app, "emp1", resetRes.body.temporaryPassword);
        const nextPassword = randomPassword();
        const changed = await request(ctx.app)
          .post("/api/auth/password")
          .set("Cookie", tempSession.cookie)
          .set("X-CSRF-Token", tempSession.csrfToken)
          .send({ currentPassword: resetRes.body.temporaryPassword, newPassword: nextPassword });
        expect(changed.status).toBe(200);
        currentEmp = {
          cookie: sessionCookie(changed),
          csrfToken: changed.body.csrfToken,
          body: changed.body,
          password: nextPassword,
        };
      }
    });
  });

  describe("Owner self-service and assisted recovery (Task 3)", () => {
    it("recovers Owner access once with an active code while preserving Employee session, account ID, and open POS records", async () => {
      const owner = await activatedAccount(ctx, "owner1", "OWNER");
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");

      const { rows: userRows } = await ctx.db.query<{ id: string }>(
        `SELECT id FROM app_users WHERE username_key = 'owner1'`,
      );
      const ownerIdBefore = userRows[0]!.id;

      // Seed an open POS business day and a pending checkout before Owner recovery.
      const dayStart = await request(ctx.app)
        .post("/api/pos/day/start")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ requestKey: "t3-start-day" });
      expect(dayStart.status).toBe(201);

      const prep = await request(ctx.app)
        .post("/api/pos/checkouts")
        .set("Cookie", emp.cookie)
        .set("X-CSRF-Token", emp.csrfToken)
        .send({
          prepareKey: "t3-pending-1",
          items: [{ kind: "STANDARD", waterType: "PURIFIED", quantity: 2 }],
        });
      expect(prep.status).toBe(201);
      const pendingRef = prep.body.checkout.reference as string;

      // Weak new password with valid code is rejected without consuming the code.
      const weak = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .send({ username: "owner1", code: owner.recoveryCode!, newPassword: "short" });
      expect(weak.status).toBe(400);
      expect(weak.body.error.code).toBe("WEAK_PASSWORD");

      // Valid recovery code (normalized lowercase/no hyphens) succeeds without issuing a session cookie.
      const recoveredPassword = randomPassword();
      const normalizedInput = owner.recoveryCode!.toLowerCase().replace(/-/g, " ");
      const res = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .send({ username: "OWNER1", code: normalizedInput, newPassword: recoveredPassword });
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.body).toEqual({ ok: true });

      // Code is marked USED, old Owner password & session fail, Employee session stays active.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(401);
      expect(
        (await request(ctx.app).post("/api/auth/login").send({ username: "owner1", password: owner.password })).status,
      ).toBe(401);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp.cookie)).status).toBe(200);

      // Reusing the consumed recovery code fails with generic INVALID_RECOVERY.
      const reuse = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .send({ username: "owner1", code: owner.recoveryCode!, newPassword: randomPassword() });
      expect(reuse.status).toBe(401);
      expect(reuse.body.error.code).toBe("INVALID_RECOVERY");

      // Audit record and original account ID + POS day/checkout remain intact.
      const { rows: auditRows } = await ctx.db.query<{
        target_user_id: string;
        method: string;
        actor_user_id: string;
        actor_identifier: string;
      }>(
        `SELECT target_user_id, method, actor_user_id, actor_identifier
           FROM auth_password_reset_audit
          WHERE target_user_id = $1`,
        [ownerIdBefore],
      );
      expect(auditRows).toEqual([
        {
          target_user_id: ownerIdBefore,
          method: "OWNER_RECOVERY_CODE",
          actor_user_id: ownerIdBefore,
          actor_identifier: "owner1",
        },
      ]);

      // Owner signs in with the new password -> needs replacement code setup -> unlocks intact POS day & checkout.
      const nextSession = await signIn(ctx.app, "owner1", recoveredPassword);
      expect(nextSession.body.user).toEqual({
        username: "owner1",
        role: "OWNER",
        mustChangePassword: false,
        needsRecoveryCodeSetup: true,
      });
      expect((await request(ctx.app).get("/api/pos/day").set("Cookie", nextSession.cookie)).status).toBe(403);

      const completed = await completeOwnerRecoverySetup(ctx.app, nextSession);
      expect(completed.body.user.needsRecoveryCodeSetup).toBe(false);
      const dayAfter = await request(ctx.app).get("/api/pos/day").set("Cookie", completed.cookie);
      expect(dayAfter.status).toBe(200);
      expect(dayAfter.body.state).toBe("OPEN");
      expect(dayAfter.body.day.startedBy).toBe("owner1");

      const pendingAfter = await request(ctx.app)
        .get(`/api/pos/checkouts/${pendingRef}`)
        .set("Cookie", emp.cookie);
      expect(pendingAfter.status).toBe(200);
      expect(pendingAfter.body.checkout.status).toBe("DRAFT");
    });

    it("rejects pending, superseded, incorrect, disabled, Employee, unknown, and cross-origin recovery requests generically", async () => {
      // Cross-origin request is rejected.
      const crossOrigin = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .set("Origin", "https://evil.example")
        .set("Host", "127.0.0.1")
        .send({ username: "owner1", code: "AAAA-BBBB", newPassword: randomPassword() });
      expect(crossOrigin.status).toBe(403);
      expect(crossOrigin.body.error.code).toBe("ORIGIN_REJECTED");

      // Provision Owner and set password, then issue pending code 1 (superseded) and pending code 2 (unconfirmed).
      const { temporaryPassword } = await provision(ctx.db, "owner_pending", "OWNER");
      const first = await signIn(ctx.app, "owner_pending", temporaryPassword);
      const ownerPwd = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", first.cookie)
        .set("X-CSRF-Token", first.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: ownerPwd });
      const setupCookie = sessionCookie(changed);
      const setupCsrf = changed.body.csrfToken as string;

      const issue1 = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf);
      const supersededCode = issue1.body.code as string;

      const issue2 = await request(ctx.app)
        .post("/api/auth/recovery-code")
        .set("Cookie", setupCookie)
        .set("X-CSRF-Token", setupCsrf);
      const pendingCode = issue2.body.code as string;

      // Active Owner (with confirmed code) and Employee accounts, plus a disabled Owner.
      const activeOwner = await activatedAccount(ctx, "owner_active", "OWNER");
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");
      const disabledOwner = await activatedAccount(ctx, "owner_disabled", "OWNER");
      await ctx.db.query(`UPDATE app_users SET disabled_at = $1 WHERE username_key = 'owner_disabled'`, [
        new Date(START),
      ]);

      const attempts = [
        { username: "owner_pending", code: supersededCode },
        { username: "owner_pending", code: pendingCode },
        { username: "owner_active", code: "ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ" },
        { username: "owner_disabled", code: disabledOwner.recoveryCode! },
        { username: "emp1", code: activeOwner.recoveryCode! },
        { username: "nobody", code: activeOwner.recoveryCode! },
      ];

      let expectedBody: unknown;
      for (const attempt of attempts) {
        const r = await request(ctx.app)
          .post("/api/auth/owner-recovery")
          .send({ ...attempt, newPassword: randomPassword() });
        expect(r.status).toBe(401);
        expect(r.body.error.code).toBe("INVALID_RECOVERY");
        if (expectedBody === undefined) {
          expectedBody = r.body;
        } else {
          expect(r.body).toEqual(expectedBody);
        }
      }
      expect(emp.password.length).toBeGreaterThan(0);
    });

    it("bounds recovery failures separately by username and by network address", async () => {
      const owner = await activatedAccount(ctx, "owner_lock", "OWNER");

      // 5 failed recovery attempts for owner_lock lock recovery for 15 minutes without locking normal sign-in.
      for (let i = 0; i < 5; i += 1) {
        const fail = await request(ctx.app)
          .post("/api/auth/owner-recovery")
          .send({ username: "owner_lock", code: `WRONG-${i}`, newPassword: randomPassword() });
        expect(fail.status).toBe(401);
      }
      const lockedAccount = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .send({ username: "OWNER_LOCK", code: owner.recoveryCode!, newPassword: randomPassword() });
      expect(lockedAccount.status).toBe(429);
      expect(lockedAccount.body.error.code).toBe("RECOVERY_LOCKED");
      expect(Number(lockedAccount.headers["retry-after"])).toBe(15 * 60);

      // Normal sign-in still works even while owner-recovery throttle is locked.
      expect((await signIn(ctx.app, "owner_lock", owner.password)).body.user.username).toBe("owner_lock");

      // Advance 15 minutes -> account recovery throttle clears.
      ctx.clock.advance(15 * MINUTE);

      // 20 failed recovery attempts across distinct usernames lock the client address.
      for (let i = 0; i < 20; i += 1) {
        const r = await request(ctx.app)
          .post("/api/auth/owner-recovery")
          .send({ username: `unknown_user_${i}`, code: "WRONG-CODE", newPassword: randomPassword() });
        expect(r.status).toBe(401);
      }
      const lockedAddress = await request(ctx.app)
        .post("/api/auth/owner-recovery")
        .send({ username: "owner_lock", code: owner.recoveryCode!, newPassword: randomPassword() });
      expect(lockedAddress.status).toBe(429);
      expect(lockedAddress.body.error.code).toBe("RECOVERY_LOCKED");
    });

    it("allows only one of two simultaneous recovery requests using the same active code", async () => {
      const owner = await activatedAccount(ctx, "owner_race", "OWNER");
      const pwdA = randomPassword();
      const pwdB = randomPassword();

      const [resA, resB] = await Promise.all([
        request(ctx.app)
          .post("/api/auth/owner-recovery")
          .send({ username: "owner_race", code: owner.recoveryCode!, newPassword: pwdA }),
        request(ctx.app)
          .post("/api/auth/owner-recovery")
          .send({ username: "owner_race", code: owner.recoveryCode!, newPassword: pwdB }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 401]);
      const winnerPassword = resA.status === 200 ? pwdA : pwdB;
      const loserPassword = resA.status === 200 ? pwdB : pwdA;

      expect((await signIn(ctx.app, "owner_race", winnerPassword)).body.user.needsRecoveryCodeSetup).toBe(true);
      expect(
        (await request(ctx.app).post("/api/auth/login").send({ username: "owner_race", password: loserPassword }))
          .status,
      ).toBe(401);

      const { rows: auditRows } = await ctx.db.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM auth_password_reset_audit WHERE method = 'OWNER_RECOVERY_CODE'`,
      );
      expect(auditRows[0]!.count).toBe("1");
    });

    it("performs assisted Owner recovery while retiring active and pending codes and preserving business records", async () => {
      const owner = await activatedAccount(ctx, "owner_assist", "OWNER");
      const emp = await activatedAccount(ctx, "emp1", "EMPLOYEE");

      const { rows: ownerRows } = await ctx.db.query<{ id: string }>(
        `SELECT id FROM app_users WHERE username_key = 'owner_assist'`,
      );
      const ownerId = ownerRows[0]!.id;

      await request(ctx.app)
        .post("/api/pos/day/start")
        .set("Cookie", owner.cookie)
        .set("X-CSRF-Token", owner.csrfToken)
        .send({ requestKey: "assist-day-start" });
      const prep = await request(ctx.app)
        .post("/api/pos/checkouts")
        .set("Cookie", emp.cookie)
        .set("X-CSRF-Token", emp.csrfToken)
        .send({
          prepareKey: "assist-pending-1",
          items: [{ kind: "STANDARD", waterType: "ALKALINE", quantity: 1 }],
        });
      const pendingRef = prep.body.checkout.reference as string;

      // Also insert a PENDING code row alongside the ACTIVE code to confirm both retire.
      await ctx.db.query(
        `INSERT INTO auth_recovery_codes (user_id, code_hash, status, created_at)
         VALUES ($1, '$argon2id$dummy', 'PENDING', $2)`,
        [ownerId, new Date(START)],
      );

      const authService = new AuthService(ctx.db);
      expect(await authService.assistedRecoverOwner({ username: "nobody" }, new Date(START))).toEqual({
        ok: false,
        reason: "NOT_FOUND",
      });
      expect(await authService.assistedRecoverOwner({ username: "emp1" }, new Date(START))).toEqual({
        ok: false,
        reason: "INELIGIBLE",
      });

      const assisted = await authService.assistedRecoverOwner({ username: "OWNER_ASSIST" }, new Date(START));
      expect(assisted.ok).toBe(true);
      if (!assisted.ok) throw new Error("Expected assisted recovery to succeed");
      expect(assisted.userId).toBe(ownerId);
      expect(assisted.username).toBe("owner_assist");

      // Active and pending recovery codes are both REVOKED.
      const { rows: codeRows } = await ctx.db.query<{ status: string; retired_reason: string | null }>(
        `SELECT status, retired_reason FROM auth_recovery_codes WHERE user_id = $1 ORDER BY created_at`,
        [ownerId],
      );
      expect(codeRows.every((r) => r.status === "REVOKED" && r.retired_reason === "assisted_owner_recovery")).toBe(
        true,
      );

      // Prior Owner session and recovery code are rejected; Employee session stays active.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(401);
      expect(
        (
          await request(ctx.app)
            .post("/api/auth/owner-recovery")
            .send({ username: "owner_assist", code: owner.recoveryCode!, newPassword: randomPassword() })
        ).status,
      ).toBe(401);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", emp.cookie)).status).toBe(200);

      // Restricted audit entry uses stable maintainer identifier with actor_user_id = NULL.
      const { rows: auditRows } = await ctx.db.query<{
        target_user_id: string;
        method: string;
        actor_user_id: string | null;
        actor_identifier: string;
      }>(
        `SELECT target_user_id, method, actor_user_id, actor_identifier
           FROM auth_password_reset_audit
          WHERE target_user_id = $1`,
        [ownerId],
      );
      expect(auditRows).toEqual([
        {
          target_user_id: ownerId,
          method: "ASSISTED_OWNER_RECOVERY",
          actor_user_id: null,
          actor_identifier: "MAINTAINER:DIMA",
        },
      ]);

      // Owner signs in with temporary password -> forced password change -> replacement code setup -> intact records.
      const tempSession = await signIn(ctx.app, "owner_assist", assisted.temporaryPassword);
      expect(tempSession.body.user).toEqual({
        username: "owner_assist",
        role: "OWNER",
        mustChangePassword: true,
        needsRecoveryCodeSetup: true,
      });
      const freshPassword = randomPassword();
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", tempSession.cookie)
        .set("X-CSRF-Token", tempSession.csrfToken)
        .send({ currentPassword: assisted.temporaryPassword, newPassword: freshPassword });
      expect(changed.status).toBe(200);
      expect(changed.body.user.needsRecoveryCodeSetup).toBe(true);

      const completed = await completeOwnerRecoverySetup(ctx.app, {
        cookie: sessionCookie(changed),
        csrfToken: changed.body.csrfToken,
        body: changed.body,
      });
      const dayAfter = await request(ctx.app).get("/api/pos/day").set("Cookie", completed.cookie);
      expect(dayAfter.status).toBe(200);
      expect(dayAfter.body.state).toBe("OPEN");
      expect((await request(ctx.app).get(`/api/pos/checkouts/${pendingRef}`).set("Cookie", emp.cookie)).status).toBe(
        200,
      );
    });

    it("refuses assisted recovery CLI on a pre-0025 schema without running migrations or writing anything", async () => {
      const preDb = await createPgliteDatabase();
      try {
        await preDb.exec(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            name text PRIMARY KEY,
            applied_at timestamptz NOT NULL DEFAULT now()
          );
        `);
        const pre0025Files = (await readdir(MIGRATIONS_DIR))
          .filter((f) => /^\d{4}_.+\.sql$/.test(f) && Number(f.slice(0, 4)) < 25)
          .sort();
        for (const file of pre0025Files) {
          const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
          await preDb.exec(sql);
          await preDb.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        }

        const seeded = await seedPreUpgradeAccount(preDb, "pre_owner", "OWNER");
        const logs: string[] = [];
        const errors: string[] = [];
        let prompted = false;

        const code = await runRecoverOwnerCli({
          db: preDb,
          description: "disposable pre-0025 db",
          username: "pre_owner",
          ask: async () => {
            prompted = true;
            return "YES";
          },
          log: (line) => logs.push(line),
          error: (line) => errors.push(line),
        });

        expect(code).toBe(1);
        expect(prompted).toBe(false);
        expect(logs).toEqual([]);
        expect(errors.join("\n")).toContain("auth_recovery_codes");
        expect(errors.join("\n")).toContain("npm.cmd run migrate");

        const { rows: migRows } = await preDb.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM schema_migrations WHERE name LIKE '0025_%'`,
        );
        expect(migRows[0]!.count).toBe(0);

        const { rows: tableRows } = await preDb.query<{ rec: string | null; audit: string | null }>(
          `SELECT to_regclass('auth_recovery_codes')::text AS rec, to_regclass('auth_password_reset_audit')::text AS audit`,
        );
        expect(tableRows[0]).toEqual({ rec: null, audit: null });

        const { rows: userRows } = await preDb.query<{ must_change_password: boolean }>(
          `SELECT must_change_password FROM app_users WHERE id = $1`,
          [seeded.id],
        );
        expect(userRows[0]!.must_change_password).toBe(false);
      } finally {
        await preDb.close();
      }
    });

    it("cancels assisted recovery CLI cleanly without writing, and completes a confirmed reset on a current schema", async () => {
      const owner = await activatedAccount(ctx, "cli_owner", "OWNER");

      // 1. Cancellation at verification prompt ("NO") leaves account, recovery code, session, and audit untouched.
      const cancelLogs: string[] = [];
      const cancelErrors: string[] = [];
      const cancelCode = await runRecoverOwnerCli({
        db: ctx.db,
        description: "disposable current db",
        username: "cli_owner",
        ask: async () => "NO",
        log: (line) => cancelLogs.push(line),
        error: (line) => cancelErrors.push(line),
        now: new Date(START),
      });
      expect(cancelCode).toBe(1);
      expect(cancelErrors).toEqual([]);
      expect(cancelLogs.join("\n")).toContain("Cancelled. No changes were made.");
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(200);

      // 2. Cancellation on mismatched username confirmation also leaves everything untouched.
      const answersMismatch = ["YES", "wrong_owner"];
      const mismatchCode = await runRecoverOwnerCli({
        db: ctx.db,
        description: "disposable current db",
        username: "cli_owner",
        ask: async () => answersMismatch.shift() ?? "",
        log: () => undefined,
        error: () => undefined,
        now: new Date(START),
      });
      expect(mismatchCode).toBe(1);
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(200);

      // 3. Confirmed reset ("YES" + exact username) issues temporary password once, revokes sessions/codes, and logs audit.
      const answersConfirm = ["YES", "cli_owner"];
      const confirmLogs: string[] = [];
      const confirmErrors: string[] = [];
      const confirmCode = await runRecoverOwnerCli({
        db: ctx.db,
        description: "disposable current db",
        username: "cli_owner",
        ask: async () => answersConfirm.shift() ?? "",
        log: (line) => confirmLogs.push(line),
        error: (line) => confirmErrors.push(line),
        now: new Date(START),
      });
      expect(confirmCode).toBe(0);
      expect(confirmErrors).toEqual([]);

      const tempLine = confirmLogs.find((l) => l.includes("Temporary password"));
      expect(tempLine).toBeDefined();
      const temporaryPassword = tempLine!.split(": ").pop()!.trim();

      // Prior session and recovery code are retired.
      expect((await request(ctx.app).get("/api/modules").set("Cookie", owner.cookie)).status).toBe(401);
      expect(
        (
          await request(ctx.app)
            .post("/api/auth/owner-recovery")
            .send({ username: "cli_owner", code: owner.recoveryCode!, newPassword: randomPassword() })
        ).status,
      ).toBe(401);

      // Owner signs in with temporary password, sets a new personal password, and completes replacement code setup.
      const tempSession = await signIn(ctx.app, "cli_owner", temporaryPassword);
      expect(tempSession.body.user.mustChangePassword).toBe(true);
      const changed = await request(ctx.app)
        .post("/api/auth/password")
        .set("Cookie", tempSession.cookie)
        .set("X-CSRF-Token", tempSession.csrfToken)
        .send({ currentPassword: temporaryPassword, newPassword: randomPassword() });
      expect(changed.status).toBe(200);
      const completed = await completeOwnerRecoverySetup(ctx.app, {
        cookie: sessionCookie(changed),
        csrfToken: changed.body.csrfToken,
        body: changed.body,
      });
      expect((await request(ctx.app).get("/api/modules").set("Cookie", completed.cookie)).status).toBe(200);
    });
  });

  it("applies migrations once", async () => {
    expect(await runMigrations(ctx.db)).toEqual([]);
  });
});
