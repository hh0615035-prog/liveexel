// The development login form's input, checked before anything is sent.
import { DevLoginRequest, EmailAddress, maxNameLength } from '@livetables/contracts';
import type { MessageKey } from '../i18n/translate.js';

export type DevLoginInput =
  | { readonly ok: true; readonly request: DevLoginRequest }
  | {
      readonly ok: false;
      readonly field: 'email' | 'displayName';
      readonly message: MessageKey;
      readonly params?: Readonly<Record<string, number>>;
    };

/**
 * The request for what the person typed: the email address (required) and the display name
 * (optional), both trimmed. An empty name is left out.
 */
export const devLoginInput = (email: string, displayName: string): DevLoginInput => {
  const address = email.trim();
  if (!EmailAddress.safeParse(address).success) {
    return { ok: false, field: 'email', message: 'login.dev.emailInvalid' };
  }
  const name = displayName.trim();
  if (name.length > maxNameLength) {
    return {
      ok: false,
      field: 'displayName',
      message: 'login.dev.nameTooLong',
      params: { max: maxNameLength },
    };
  }
  const request = DevLoginRequest.parse(
    name === '' ? { email: address } : { email: address, displayName: name },
  );
  return { ok: true, request };
};
