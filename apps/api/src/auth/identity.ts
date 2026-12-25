import { UserId } from '@livetables/contracts';
import { sha256Hex } from './crypto.js';

/** Hex digits of SHA-256 kept in derived user IDs (160 bits). */
const ID_HASH_LENGTH = 40;

/**
 * The user ID of a single sign-on identity: derived from issuer and subject, the stable
 * identifier OIDC guarantees (an email address may change or be reassigned).
 */
export const oidcUserId = (issuer: string, subject: string): UserId =>
  // JSON keeps the two apart unambiguously, whatever characters they contain.
  UserId.parse(`oidc_${sha256Hex(JSON.stringify([issuer, subject])).slice(0, ID_HASH_LENGTH)}`);

/** The user ID of a development login, derived from the (lowercase) email address. */
export const devUserId = (email: string): UserId =>
  UserId.parse(`dev_${sha256Hex(email.toLowerCase()).slice(0, ID_HASH_LENGTH)}`);
