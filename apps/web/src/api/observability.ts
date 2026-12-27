// The service status (the operator's degradation banner) and error reports of the web app (P48).
// Both work without a session: the client may omit cookies.
import { ClientErrorReceipt, ServiceStatus, type ClientErrorReport } from '@livetables/contracts';
import type { ApiClient, ApiResult } from './client.js';

export interface ObservabilityApi {
  /** GET /status: the banner to show on every page, or null. */
  status(): Promise<ApiResult<ServiceStatus>>;
  /** POST /client-errors: one scrubbed error report. */
  reportError(report: ClientErrorReport): Promise<ApiResult<ClientErrorReceipt>>;
}

export const observabilityApi = (client: ApiClient): ObservabilityApi => ({
  status: () => client.get('/status', ServiceStatus),
  reportError: (report) =>
    client.mutate('POST', '/client-errors', ClientErrorReceipt, { body: report }),
});
