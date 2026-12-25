import { maxRequestLogPathLength } from '@livetables/contracts';
import { z } from 'zod';
import { ADMIN_ROLES, ANY_ROLE, actorIsMember, hasRole, type Actor } from '../actor.js';
import type { Database } from '../db/database.js';
import { sql } from '../db/sql.js';
import { pageSize } from './page.js';

/** An outgoing HTTP request to log. The URL is reduced to its host and path before storing. */
export interface RequestLogInput {
  readonly method: string;
  readonly url: URL | string;
  /** Absent when no response arrived. */
  readonly status?: number;
  readonly durationMs?: number;
  /** Why no usable response arrived, such as BLOCKED_ADDRESS (a ProxyErrorCode). */
  readonly errorCode?: string;
}

export interface RequestLogEntry {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly status: number | null;
  readonly durationMs: number | null;
  readonly errorCode: string | null;
  readonly createdAt: Date;
}

/** Host (with port) and path of an http(s) URL. Never its credentials, query or fragment. */
export interface HostAndPath {
  readonly host: string;
  readonly path: string;
}

/**
 * Reduces a URL to what the request log may keep: the host and the path, cut to
 * maxRequestLogPathLength. User name, password, query string and fragment are dropped.
 * @throws TypeError for anything but an absolute http(s) URL.
 */
export const hostAndPath = (url: URL | string): HostAndPath => {
  const parsed = typeof url === 'string' ? new URL(url) : url;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError('Only http(s) requests are logged');
  }
  return { host: parsed.host, path: parsed.pathname.slice(0, maxRequestLogPathLength) };
};

const METHOD = /^[A-Z]{1,16}$/;
const ERROR_CODE = /^[A-Z][A-Z_]{0,63}$/;

const EntryRow = z.object({
  method: z.string(),
  host: z.string(),
  path: z.string(),
  status: z.int().nullable(),
  duration_ms: z.int().nullable(),
  error_code: z.string().nullable(),
  created_at: z.date(),
});

/** Outgoing HTTP requests made for a workspace (request_log): host and path only. */
export const createRequestLogRepository = (db: Database) => ({
  /** Logs a request made for the actor. Returns false when the actor is not a member. */
  logRequest: async (actor: Actor, input: RequestLogInput): Promise<boolean> => {
    const method = input.method.toUpperCase();
    if (!METHOD.test(method)) throw new TypeError('Invalid HTTP method');
    if (input.errorCode !== undefined && !ERROR_CODE.test(input.errorCode)) {
      throw new TypeError('Invalid error code');
    }
    const { host, path } = hostAndPath(input.url);
    const inserted = await db.query(sql`
      INSERT INTO request_log (workspace_id, user_id, method, host, path, status, duration_ms, error_code)
      SELECT ${actor.workspaceId}, ${actor.userId}, ${method}, ${host}, ${path},
        ${input.status ?? null}, ${input.durationMs === undefined ? null : Math.round(input.durationMs)},
        ${input.errorCode ?? null}
      WHERE ${actorIsMember(actor, ANY_ROLE)}
      RETURNING id`);
    return inserted.length > 0;
  },

  /** The newest requests of the actor's workspace. Admins only (empty for everyone else). */
  listRequests: async (actor: Actor, limit?: number): Promise<RequestLogEntry[]> => {
    if (!hasRole(actor, ADMIN_ROLES)) return [];
    const rows = await db.query(sql`
      SELECT r.method, r.host, r.path, r.status, r.duration_ms, r.error_code, r.created_at
      FROM request_log r
      WHERE r.workspace_id = ${actor.workspaceId} AND ${actorIsMember(actor, ADMIN_ROLES)}
      ORDER BY r.id DESC
      LIMIT ${pageSize(limit)}`);
    return rows.map((raw) => {
      const row = EntryRow.parse(raw);
      return {
        method: row.method,
        host: row.host,
        path: row.path,
        status: row.status,
        durationMs: row.duration_ms,
        errorCode: row.error_code,
        createdAt: row.created_at,
      };
    });
  },
});

export type RequestLogRepository = ReturnType<typeof createRequestLogRepository>;
