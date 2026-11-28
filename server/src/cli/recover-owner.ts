/**
 * Restricted maintainer-assisted Owner password recovery (DEC-116, DEC-118).
 *
 *   npm.cmd run recover:owner -- --username <owner-username>
 *
 * Use ONLY after Dima verifies the Owner directly in person or by phone using
 * the contact details agreed at station handover. Requires an interactive
 * terminal and an already-migrated schema (read-only readiness check; never runs
 * migrations automatically), retires any active/pending recovery codes, revokes
 * Owner sessions, records the restricted audit entry, and prints a one-time
 * temporary password to stdout without writing secrets to logs or project files.
 */
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig, openDatabase } from "../config.js";
import type { Database, Queryable } from "../db/database.js";
import { authRepository } from "../modules/auth/repository.js";
import { AuthService } from "../modules/auth/service.js";

const REQUIRED_TABLES = [
  "app_users",
  "auth_sessions",
  "login_throttle",
  "auth_recovery_codes",
  "auth_password_reset_audit",
] as const;

export interface SchemaReadinessResult {
  ready: boolean;
  missingTables: string[];
}

/** Read-only schema readiness check; never creates tables or runs migrations. */
export async function checkPasswordRecoverySchemaReady(db: Queryable): Promise<SchemaReadinessResult> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_name = ANY($1::text[])`,
    [[...REQUIRED_TABLES]],
  );
  const present = new Set(rows.map((row) => row.table_name));
  const missingTables = REQUIRED_TABLES.filter((name) => !present.has(name));
  return { ready: missingTables.length === 0, missingTables };
}

export interface RecoverOwnerCliOptions {
  db: Database;
  description: string;
  username: string;
  ask: (prompt: string) => Promise<string>;
  log?: (line: string) => void;
  error?: (line: string) => void;
  now?: Date;
}

/** Executes the read-only readiness check, interactive verification, and assisted reset. */
export async function runRecoverOwnerCli(options: RecoverOwnerCliOptions): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const username = options.username.trim();

  const readiness = await checkPasswordRecoverySchemaReady(options.db);
  if (!readiness.ready) {
    error(
      `Database schema is not ready for assisted Owner recovery (missing tables: ${readiness.missingTables.join(", ")}).`,
    );
    error("No changes were made. Run the separately authorized migration first: npm.cmd run migrate");
    return 1;
  }

  const target = await authRepository.findUserByUsername(options.db, username);
  if (!target) {
    error(`No account named "${username}" was found. No changes were made.`);
    return 1;
  }
  if (target.disabledAt || target.role !== "OWNER") {
    error(`Account "${target.username}" is not an active Owner account. No changes were made.`);
    return 1;
  }

  log(`Database: ${options.description}`);
  log(`Target Owner account: ${target.username} (id: ${target.id})`);
  log("Verification required (DEC-118): Dima must verify the Owner in person or by phone before continuing.");

  const verified = (
    await options.ask("Have you directly verified the Owner in person or by phone? Type YES to continue: ")
  ).trim();
  if (verified !== "YES") {
    log("Cancelled. No changes were made.");
    return 1;
  }

  const confirmedUsername = (
    await options.ask(`Re-enter the Owner username (${target.username}) to issue a temporary password: `)
  ).trim();
  if (confirmedUsername.toLowerCase() !== target.username.toLowerCase()) {
    log("Username confirmation did not match. No changes were made.");
    return 1;
  }

  const result = await new AuthService(options.db).assistedRecoverOwner(
    { username: target.username, maintainerIdentifier: "MAINTAINER:DIMA" },
    options.now ?? new Date(),
  );
  if (!result.ok) {
    error(`Assisted recovery could not be completed (${result.reason}). No changes were made.`);
    return 1;
  }

  log(`Assisted recovery completed for "${result.username}".`);
  log("All prior Owner sessions and recovery codes have been retired.");
  log(`Temporary password (share privately, shown once, do not save in project files): ${result.temporaryPassword}`);
  log("Next: Owner signs in with this temporary password, sets a personal password, and saves a new recovery code.");
  return 0;
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const { values } = parseArgs({
    options: {
      username: { type: "string" },
    },
  });

  const username = values.username?.trim();
  if (!username) {
    console.error("Usage: npm.cmd run recover:owner -- --username <owner-username>");
    process.exit(1);
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("Refusing to run assisted Owner recovery outside a private interactive terminal.");
    process.exit(1);
  }

  const { db, description } = await openDatabase(loadConfig());
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await runRecoverOwnerCli({
      db,
      description,
      username,
      ask: (prompt) => rl.question(prompt),
    });
  } finally {
    rl.close();
    await db.close();
  }
}
