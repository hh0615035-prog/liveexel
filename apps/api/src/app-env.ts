import type { RequestId } from '@livetables/contracts';
import type { Actor } from '@livetables/server-core';

/** Hono environment of the API: values middleware puts on the request context. */
export interface AppEnv {
  Variables: {
    /** Set first, by the request-id middleware; echoed in every response and error envelope. */
    requestId: RequestId;
    /**
     * Who is acting, from the session, with the role the database holds now. Set only by
     * `requireRole`; handlers behind it may read it, no other handler may.
     */
    actor: Actor;
    /** The stored hash of the request's session token (for logout). Set with `actor`. */
    sessionHash: string;
  };
}
