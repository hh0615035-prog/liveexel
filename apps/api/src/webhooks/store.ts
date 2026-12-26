import {
  createWebhookDeliveryRepository,
  createWebhookRepository,
  type Database,
  type WebhookDeliveryRepository,
  type WebhookRepository,
} from '@livetables/server-core';

/**
 * Everything the webhook routes need from the database (P37): admins create and revoke a cell's
 * tokens, members list them, and requests to /hooks/<token> ask for a run by the token's hash.
 * Only hashes reach the store; tests use an in-memory stand-in with the same rules.
 */
export type WebhookStore = Pick<
  WebhookRepository,
  'createWebhookToken' | 'listWebhookTokens' | 'revokeWebhookToken'
> &
  Pick<WebhookDeliveryRepository, 'deliverWebhook'>;

export const createPostgresWebhookStore = (db: Database): WebhookStore => {
  const webhooks = createWebhookRepository(db);
  const delivery = createWebhookDeliveryRepository(db);
  return {
    createWebhookToken: webhooks.createWebhookToken,
    listWebhookTokens: webhooks.listWebhookTokens,
    revokeWebhookToken: webhooks.revokeWebhookToken,
    deliverWebhook: delivery.deliverWebhook,
  };
};
