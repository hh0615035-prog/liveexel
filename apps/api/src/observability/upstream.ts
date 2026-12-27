// Upstream error rate (P48): calls to the AI provider are counted in
// upstream_requests_total{upstream="ai"}; the REST GET proxy is counted by server-core's
// instrumentProxy (upstream="http").
import { METRICS, type Metrics } from '@livetables/server-core';
import type { AiGateway } from '../ai/gateway.js';

/**
 * The gateway with every provider call counted: ok (an answer, or a refusal by the model),
 * error (the call failed). A call refused by the daily cap never reached the provider.
 */
export const instrumentAiGateway = (gateway: AiGateway, metrics: Metrics): AiGateway => ({
  available: () => gateway.available(),
  run: async (...args) => {
    const result = await gateway.run(...args);
    if (result.status !== 'cap_reached') {
      metrics.increment(METRICS.upstreamRequests, {
        upstream: 'ai',
        outcome: result.status === 'failed' ? 'error' : 'ok',
      });
    }
    return result;
  },
});
