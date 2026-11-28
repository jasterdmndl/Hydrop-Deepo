import { randomBytes } from "node:crypto";

/**
 * Unambiguous 32-character Crockford-like alphabet (no 0/O, 1/I/L) for
 * human transcription away from the shared tablet.
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 32; // 32 * 5 bits = 160 bits of entropy (>= 128 bits)
const TEMP_PASSWORD_LENGTH = 16; // 16 * 5 bits = 80 bits of entropy, formatted as 19 chars

function randomGroupedCode(length: number): string {
  // Alphabet length 32 divides 256 evenly so `byte & 31` introduces zero modulo bias.
  const bytes = randomBytes(length);
  let raw = "";
  for (let i = 0; i < length; i += 1) {
    raw += ALPHABET[bytes[i]! & 31];
  }
  return raw.match(/.{1,4}/g)!.join("-");
}

/**
 * Generates a 160-bit cryptographically random recovery code formatted as
 * 8 groups of 4 characters (`XXXX-XXXX-...`).
 */
export function generateRecoveryCode(): string {
  return randomGroupedCode(CODE_LENGTH);
}

/**
 * Generates a single-use temporary password formatted as 4 groups of 4
 * unambiguous characters (`XXXX-XXXX-XXXX-XXXX`, 19 characters >= PASSWORD_MIN_LENGTH).
 */
export function generateTemporaryPassword(): string {
  return randomGroupedCode(TEMP_PASSWORD_LENGTH);
}

/** Strips hyphens and whitespace and normalizes to uppercase before hashing/verification. */
export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toUpperCase();
}
