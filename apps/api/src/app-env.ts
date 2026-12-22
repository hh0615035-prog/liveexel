import type { RequestId } from '@livetables/contracts';

/** Hono environment of the API: values middleware puts on the request context. */
export interface AppEnv {
  Variables: {
    /** Set first, by the request-id middleware; echoed in every response and error envelope. */
    requestId: RequestId;
  };
}
