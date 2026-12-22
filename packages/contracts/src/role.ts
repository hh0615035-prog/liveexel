import { z } from 'zod';

/** Admins edit main directly; members edit through drafts; viewers cannot write. */
export const Role = z.enum(['admin', 'member', 'viewer']);
export type Role = z.infer<typeof Role>;
