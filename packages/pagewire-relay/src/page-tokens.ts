/**
 * PageWire page token helpers.
 *
 * pageToken is a private capability issued by the server.
 * pageId is a public routing handle derived from the token hash prefix.
 * Only token hashes are retained in memory; raw tokens are never logged.
 */
import { createHash, randomBytes } from "node:crypto";

export const PAGEWIRE_PAGE_TOKEN_BYTES = 32;
export const PAGEWIRE_PAGE_ID_PREFIX = "page_";

const TOKEN_HASH_PREFIX = "pagewire-page-token:";
const PAGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generatePageToken(): string {
  return randomBytes(PAGEWIRE_PAGE_TOKEN_BYTES).toString("base64url");
}

export function hashPageToken(pageToken: string): string {
  return createHash("sha256").update(`${TOKEN_HASH_PREFIX}${pageToken}`, "utf-8").digest("hex");
}

/** Public page id derived from token hash. Knowing pageId does not reveal pageToken. */
export function pageIdFromTokenHash(tokenHash: string): string {
  return `${PAGEWIRE_PAGE_ID_PREFIX}${tokenHash.slice(0, 24)}`;
}

export function derivePageIdFromToken(pageToken: string): string {
  return pageIdFromTokenHash(hashPageToken(pageToken));
}

export function isValidPageToken(token: unknown): token is string {
  return typeof token === "string" && PAGE_TOKEN_PATTERN.test(token);
}

/** Log-safe page identifier: never log raw tokens. */
export function shortPageId(pageId: string): string {
  return pageId.slice(0, 16);
}
