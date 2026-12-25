// How the signed-in user is shown: their name and their role in the workspace.
import type { Role } from '@livetables/contracts';
import type { MessageKey } from '../i18n/translate.js';
import type { CurrentUser } from './session-store.js';

export const ROLE_LABELS: Readonly<Record<Role, MessageKey>> = {
  admin: 'role.admin',
  member: 'role.member',
  viewer: 'role.viewer',
};

/** The user's display name, or their email address when they have none. */
export const userLabel = ({ user }: CurrentUser): string =>
  user.displayName.trim() === '' ? user.email : user.displayName;
